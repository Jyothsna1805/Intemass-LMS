const express = require('express');
const router = express.Router();
const { authenticate, authorize } = require('../middleware/auth');
const { query, execute } = require('../db/database');
const crypto = require('crypto');
const PDFDocument = require('pdfkit');

const generateId = () => crypto.randomUUID();

// Generate PDF Feedback
router.get('/print-feedback/:submissionId', authenticate, authorize(['student', 'teacher', 'master']), async (req, res) => {
    const { submissionId } = req.params;

    try {
        let submissionRows;
        if (process.env.DB_TYPE === 'postgres') {
            submissionRows = await query(`
                SELECT s.*, q.question_text, a.title as assignment_title, p.full_name as student_name
                FROM submissions s
                JOIN questions q ON s.question_id = q.id
                JOIN assignments a ON s.assignment_id = a.id
                JOIN profiles p ON s.student_id = p.user_id
                WHERE s.id = $1
            `, [submissionId]);
        } else {
            submissionRows = await query(`
                SELECT s.*, q.question_text, a.title as assignment_title, p.full_name as student_name
                FROM submissions s
                JOIN questions q ON s.question_id = q.id
                JOIN assignments a ON s.assignment_id = a.id
                JOIN profiles p ON s.student_id = p.user_id
                WHERE s.id = ?
            `, [submissionId]);
        }

        if (submissionRows.length === 0) {
            return res.status(404).json({ error: 'Submission not found' });
        }

        const submission = submissionRows[0];

        // Ensure students can only print their own
        if (req.user.role === 'student' && submission.student_id !== req.user.id) {
            return res.status(403).json({ error: 'Forbidden' });
        }

        // Generate PDF
        const doc = new PDFDocument();
        let filename = encodeURIComponent(`Feedback_${submission.assignment_title}.pdf`);

        res.setHeader('Content-disposition', `attachment; filename="${filename}"`);
        res.setHeader('Content-type', 'application/pdf');

        doc.pipe(res);

        doc.fontSize(20).text(`Feedback for: ${submission.assignment_title}`, { align: 'center' });
        doc.moveDown();
        doc.fontSize(14).text(`Student: ${submission.student_name}`);
        doc.text(`Submitted On: ${new Date(submission.submitted_at).toLocaleString()}`);
        doc.moveDown();

        doc.fontSize(16).text('Question:', { underline: true });
        doc.fontSize(12).text(submission.question_text);
        doc.moveDown();

        doc.fontSize(16).text('Your Answer:', { underline: true });
        doc.fontSize(12).text(submission.answer_text);
        doc.moveDown();

        doc.fontSize(16).text('Evaluation:', { underline: true });
        doc.fontSize(12).text(`Marks Awarded: ${submission.marks_awarded !== null ? submission.marks_awarded : 'Pending'}`);
        doc.text(`Feedback: ${submission.feedback || 'None provided yet'}`);

        doc.end();

    } catch (error) {
        console.error("Error generating PDF:", error);
        res.status(500).json({ error: 'Internal server error while generating PDF' });
    }
});

const multer = require('multer');
const path = require('path');
const fs = require('fs');

const storage = multer.diskStorage({
    destination: function (req, file, cb) {
        const dir = path.join(__dirname, '..', 'uploads');
        if (!fs.existsSync(dir)) fs.mkdirSync(dir);
        cb(null, dir);
    },
    filename: function (req, file, cb) {
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
        cb(null, uniqueSuffix + path.extname(file.originalname));
    }
});
const upload = multer({ storage });

const util = require('util');
const execProc = util.promisify(require('child_process').exec);
const storageService = require('../services/storageService');

// Submit answer to a question (Student)
router.post('/', authenticate, authorize('student'), upload.single('file'), async (req, res) => {
    const { assignmentId, questionId, answerText } = req.body;
    const file = req.file;

    if (!assignmentId || !questionId) {
        return res.status(400).json({ error: 'Assignment ID and Question ID are required' });
    }

    // Prevent duplicate/re-editing once a question has already been submitted by this student
    try {
        const existingRows = await query(
            "SELECT id FROM submissions WHERE student_id = $1 AND assignment_id = $2 AND question_id = $3",
            [req.user.id, assignmentId, questionId]
        );
        if (existingRows && existingRows.length > 0) {
            return res.status(409).json({
                error: 'Question already submitted. You cannot edit or submit it again.'
            });
        }
    } catch (dupErr) {
        console.error('Duplicate check error:', dupErr);
    }

    const fileUrl = file ? `/uploads/${file.filename}` : null;
    let extractedUrl = null;
    let ocrText = null;
    let topologyJson = null;

    if (file) {
        const inputPath = path.join(__dirname, '..', 'uploads', file.filename);
        const extractedFilename = 'extracted_' + file.filename;
        const extractedPath = path.join(__dirname, '..', 'uploads', extractedFilename);
        const scriptPath = path.join(__dirname, '..', '..', 'ml_service', 'extract.py');
        const pyCmd = process.platform === 'win32' ? 'python' : 'python3';
        try {
            const { stdout } = await execProc(`${pyCmd} "${scriptPath}" "${inputPath}" "${extractedPath}"`);
            if (stdout.includes('SUCCESS')) {
                extractedUrl = `/uploads/${extractedFilename}`;
            }
            const textPath = path.join(__dirname, '..', 'uploads', extractedFilename.replace('.png', '_text.txt'));
            if (fs.existsSync(textPath)) {
                ocrText = fs.readFileSync(textPath, 'utf8');
            }
            const topoPath = path.join(__dirname, '..', 'uploads', extractedFilename.replace('.png', '_topo.json'));
            if (fs.existsSync(topoPath)) {
                topologyJson = fs.readFileSync(topoPath, 'utf8');
            }

            // Sync student sheet and extracted diagrams to MinIO S3 bucket asynchronously
            storageService.uploadFile(inputPath, file.filename).catch(e => console.warn('[MinIO Sync]', e.message));
            if (fs.existsSync(extractedPath)) {
                storageService.uploadFile(extractedPath, extractedFilename).catch(e => console.warn('[MinIO Sync Diagram]', e.message));
            }
        } catch (err) {
            console.error("Extraction error:", err);
            // Even if extraction failed, preserve uploaded file in MinIO
            storageService.uploadFile(inputPath, file.filename).catch(e => console.warn('[MinIO Sync]', e.message));
        }
    }

    try {
        let submissionId;

        // ------------------ FREE AUTO-GRADING NLP PIPELINE ------------------
        let marksAwarded = null;
        let qMaxMarks = 5; // Default capacity fallback
        let stdAns = "";

        let qType = 'essay';
        let mcqOptionsJson = null;
        let blankAnswersJson = null;

        if (process.env.DB_TYPE === 'postgres') {
            const qResult = await query("SELECT type, standard_answer, max_marks, mcq_options_json, blank_answers_json FROM questions WHERE id = $1", [questionId]);
            if (qResult.length > 0) {
                qType = qResult[0].type || 'essay';
                stdAns = qResult[0].standard_answer || "";
                qMaxMarks = qResult[0].max_marks || 5;
                mcqOptionsJson = qResult[0].mcq_options_json;
                blankAnswersJson = qResult[0].blank_answers_json;
            }
        } else {
            const qResult = await query("SELECT type, standard_answer, max_marks, mcq_options_json, blank_answers_json FROM questions WHERE id = ?", [questionId]);
            if (qResult.length > 0) {
                qType = qResult[0].type || 'essay';
                stdAns = qResult[0].standard_answer || "";
                qMaxMarks = qResult[0].max_marks || 5;
                mcqOptionsJson = qResult[0].mcq_options_json;
                blankAnswersJson = qResult[0].blank_answers_json;
            }
        }

        const studentFinalText = ocrText ? ocrText.trim() : (answerText ? answerText.trim() : "");
        
        const safeStripHtml = (str) => {
            if (!str) return '';
            let text = str
                .replace(/<br\s*\/?>/gi, '\n')
                .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n\n');
            return text.replace(/<\/?(?:p|b|i|u|br|strong|em|ul|li|ol|div|span|h[1-6]|tr|td|th|table|tbody|thead)[^>]*>/gi, ' ').trim();
        };

        let stdAnsClean = safeStripHtml(stdAns);
        let studentTextClean = safeStripHtml(studentFinalText);
        const stringSimilarity = require('string-similarity');

        if (qType === 'mcq') {
            const stdUpper = stdAnsClean.toUpperCase().trim();
            const stuUpper = studentTextClean.toUpperCase().trim();

            let isCorrect = false;
            if (stuUpper === stdUpper) {
                isCorrect = true;
            } else if (stuUpper.length === 1 && stdUpper.startsWith(stuUpper)) {
                isCorrect = true;
            } else if (stdUpper.length === 1 && stuUpper.startsWith(stdUpper)) {
                isCorrect = true;
            } else {
                // Check against mcq_options_json if available
                if (mcqOptionsJson) {
                    try {
                        const opts = typeof mcqOptionsJson === 'string' ? JSON.parse(mcqOptionsJson) : mcqOptionsJson;
                        const correctOpt = opts.find((o) => o.isCorrect || o.key === stdUpper || o.id === stdUpper);
                        if (correctOpt && (correctOpt.text.toUpperCase().trim() === stuUpper || correctOpt.key === stuUpper)) {
                            isCorrect = true;
                        }
                    } catch (e) {}
                }
            }

            marksAwarded = isCorrect ? qMaxMarks : 0;
            var advancedFeedback = JSON.stringify({
                type: 'mcq',
                isCorrect,
                marksAwarded,
                selectedOption: studentTextClean,
                correctAnswer: stdAnsClean
            });
        } else if (qType === 'fill_blank') {
            const stdLower = stdAnsClean.toLowerCase().trim();
            const stuLower = studentTextClean.toLowerCase().trim();

            let validAnswers = [stdLower];
            if (blankAnswersJson) {
                try {
                    const parsed = typeof blankAnswersJson === 'string' ? JSON.parse(blankAnswersJson) : blankAnswersJson;
                    if (Array.isArray(parsed)) validAnswers = parsed.map((a) => a.toLowerCase().trim());
                } catch (e) {}
            }

            let isMatch = false;
            let bestSim = 0;

            for (const target of validAnswers) {
                if (stuLower === target) {
                    isMatch = true;
                    bestSim = 1.0;
                    break;
                }
                const sim = stringSimilarity.compareTwoStrings(stuLower, target);
                if (sim > bestSim) bestSim = sim;
            }

            if (isMatch || bestSim >= 0.85) {
                marksAwarded = qMaxMarks;
            } else if (bestSim >= 0.65) {
                marksAwarded = Math.round(qMaxMarks * 0.6);
            } else {
                marksAwarded = 0;
            }

            var advancedFeedback = JSON.stringify({
                type: 'fill_blank',
                bestSimilarity: bestSim,
                marksAwarded,
                studentAnswer: studentTextClean,
                expectedAnswer: stdAnsClean
            });
        } else if (stdAnsClean && studentTextClean) {
            // Use Antigravity Advanced Mathematical & Technical Sentence Marker Engine
            const mathMarker = require('../utils/mathMarker');
            const evalResult = mathMarker.gradeAnswer(studentTextClean, stdAnsClean, qMaxMarks, { questionId });
            marksAwarded = evalResult.marksAwarded;
            var advancedFeedback = evalResult.feedback || 'Evaluated via Math Marker Engine';
        } else {
            marksAwarded = 0;
            var advancedFeedback = 'No answer text submitted.';
        }
        // ----------------------------------------------------------------------

        const schoolId = req.user.school_id || 'sch-mf-001';

        if (process.env.DB_TYPE === 'postgres') {
            const result = await execute(
                "INSERT INTO submissions(student_id, assignment_id, question_id, school_id, answer_text, file_url, extracted_diagram_url, ocr_text, topology_json, feedback, marks_awarded) VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id",
                [req.user.id, assignmentId, questionId, schoolId, answerText || null, fileUrl, extractedUrl, ocrText, topologyJson, advancedFeedback, marksAwarded]
            );
            submissionId = result.rows[0].id;
            if (marksAwarded !== null) {
                await execute("UPDATE submissions SET marked_at = NOW() WHERE id = $1", [submissionId]);
            }
        } else {
            submissionId = generateId();
            await execute(
                "INSERT INTO submissions(id, student_id, assignment_id, question_id, school_id, answer_text, file_url, extracted_diagram_url, ocr_text, topology_json, feedback, marks_awarded) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                [submissionId, req.user.id, assignmentId, questionId, schoolId, answerText || null, fileUrl, extractedUrl, ocrText, topologyJson, advancedFeedback, marksAwarded]
            );
            if (marksAwarded !== null) {
                await execute("UPDATE submissions SET marked_at = CURRENT_TIMESTAMP WHERE id = ?", [submissionId]);
            }
        }

        res.status(201).json({
            message: 'Submitted successfully',
            submissionId,
            marksAwarded,
            ocrText,
            extractedUrl,
            topologyJson
        });
    } catch (error) {
        console.error("Error creating submission:", error);
        res.status(500).json({ error: 'Internal server error: ' + error.message });
    }
});

// Update marks and feedback (Teacher)
router.patch('/:id/mark', authenticate, authorize('teacher'), async (req, res) => {
    const { id } = req.params;
    const { marks, feedback } = req.body;

    try {
        if (process.env.DB_TYPE === 'postgres') {
            await execute(
                "UPDATE submissions SET marks_awarded = $1, feedback = $2, marked_by = $3, marked_at = NOW() WHERE id = $4",
                [marks, feedback, req.user.id, id]
            );
        } else {
            const now = new Date().toISOString();
            await execute(
                "UPDATE submissions SET marks_awarded = ?, feedback = ?, marked_by = ?, marked_at = ? WHERE id = ?",
                [marks, feedback, req.user.id, now, id]
            );
        }
        res.json({ message: 'Submission marked successfully' });
    } catch (error) {
        console.error("Error marking submission:", error);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// Batch update marks and feedback for multiple students on a single question
router.post('/batch-mark-question', authenticate, authorize(['teacher', 'master']), async (req, res) => {
    const { marksData } = req.body;

    if (!marksData || !Array.isArray(marksData) || marksData.length === 0) {
        return res.status(400).json({ error: 'marksData array is required' });
    }

    try {
        const now = new Date().toISOString();
        for (const item of marksData) {
            const { submissionId, marks, feedback } = item;
            if (!submissionId) continue;

            const marksValue = (marks !== '' && marks !== null && marks !== undefined) ? Number(marks) : null;
            const feedbackValue = feedback !== undefined ? feedback : null;

            if (process.env.DB_TYPE === 'postgres') {
                await execute(
                    "UPDATE submissions SET marks_awarded = $1, feedback = $2, marked_by = $3, marked_at = NOW() WHERE id = $4",
                    [marksValue, feedbackValue, req.user.id, submissionId]
                );
            } else {
                await execute(
                    "UPDATE submissions SET marks_awarded = ?, feedback = ?, marked_by = ?, marked_at = ? WHERE id = ?",
                    [marksValue, feedbackValue, req.user.id, now, submissionId]
                );
            }
        }

        res.json({ message: 'All student marks saved successfully', updatedCount: marksData.length });
    } catch (error) {
        console.error("Error batch marking submissions:", error);
        res.status(500).json({ error: 'Internal server error: ' + error.message });
    }
});

// Shared HTML stripper & auto-grade reconciler so legacy unreviewed submissions match fixed rubric accuracy
const stripHtmlClean = (str) => {
    if (!str) return '';
    return String(str)
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n\n')
        .replace(/<\/?(?:p|b|i|u|br|strong|em|ul|li|ol|div|span|h[1-6]|tr|td|th|table|tbody|thead)[^>]*>/gi, ' ')
        .trim();
};

async function reconcileAutoGradedRow(row) {
    if (!row || row.marked_by || (row.reassessment_status && row.reassessment_status !== 'none')) {
        return row;
    }
    if (row.question_type && ['mcq', 'fill_blank'].includes(row.question_type)) {
        return row;
    }
    const rawStu = row.ocr_text ? String(row.ocr_text).trim() : String(row.answer_text || '').trim();
    const stuClean = stripHtmlClean(rawStu);
    const stdClean = stripHtmlClean(row.standard_answer || '');
    if (!stuClean || !stdClean) return row;

    try {
        const mathMarker = require('../utils/mathMarker');
        const qMax = row.max_marks || 5;
        const evalResult = mathMarker.gradeAnswer(stuClean, stdClean, qMax, { questionId: row.question_id });
        if (evalResult && typeof evalResult.marksAwarded === 'number' && evalResult.marksAwarded !== Number(row.marks_awarded)) {
            row.marks_awarded = evalResult.marksAwarded;
            row.feedback = evalResult.feedback || row.feedback;
            if (process.env.DB_TYPE === 'postgres') {
                await execute("UPDATE submissions SET marks_awarded = $1, feedback = $2 WHERE id = $3", [row.marks_awarded, row.feedback, row.id]);
            } else {
                await execute("UPDATE submissions SET marks_awarded = ?, feedback = ? WHERE id = ?", [row.marks_awarded, row.feedback, row.id]);
            }
        }
    } catch (e) {
        console.warn('Reconcile warning:', e.message);
    }
    return row;
}

// Get student's own submissions
router.get('/student/my_submissions', authenticate, authorize('student'), async (req, res) => {
    try {
        let submissions;
        if (process.env.DB_TYPE === 'postgres') {
            submissions = await query(`
                SELECT s.id, s.assignment_id, s.question_id, s.answer_text, s.file_url, s.ocr_text, s.marks_awarded, s.marked_by, s.reassessment_status, s.feedback,
                       a.title as assignment_title, q.question_text, q.standard_answer, q.type as question_type, q.max_marks
                FROM submissions s
                JOIN assignments a ON s.assignment_id = a.id
                LEFT JOIN questions q ON s.question_id = q.id
                WHERE s.student_id = $1
                ORDER BY s.submitted_at DESC
            `, [req.user.id]);
        } else {
            submissions = await query(`
                SELECT s.id, s.assignment_id, s.question_id, s.answer_text, s.file_url, s.ocr_text, s.marks_awarded, s.marked_by, s.reassessment_status, s.feedback,
                       a.title as assignment_title, q.question_text, q.standard_answer, q.type as question_type, q.max_marks
                FROM submissions s
                JOIN assignments a ON s.assignment_id = a.id
                LEFT JOIN questions q ON s.question_id = q.id
                WHERE s.student_id = ?
                ORDER BY s.submitted_at DESC
            `, [req.user.id]);
        }
        await Promise.all((submissions || []).map(reconcileAutoGradedRow));
        res.json(submissions);
    } catch (error) {
        console.error("Error fetching student submissions:", error);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// Get pending reassessments (Teacher or Master)
router.get('/reassessments/pending', authenticate, authorize(['teacher', 'master']), async (req, res) => {
    try {
        let pending;
        if (process.env.DB_TYPE === 'postgres') {
            pending = await query(`
                SELECT s.id, s.reassessment_request, s.submitted_at, s.marks_awarded, COALESCE(p.full_name, u.email) as student_name, q.question_text, a.title as assignment_title
                FROM submissions s
                JOIN users u ON s.student_id = u.id
                LEFT JOIN profiles p ON s.student_id = p.user_id
                JOIN questions q ON s.question_id = q.id
                JOIN assignments a ON s.assignment_id = a.id
                WHERE s.reassessment_status = 'requested'
                ORDER BY s.submitted_at DESC
            `, []);
        } else {
            pending = await query(`
                SELECT s.id, s.reassessment_request, s.submitted_at, s.marks_awarded, COALESCE(p.full_name, u.email) as student_name, q.question_text, a.title as assignment_title
                FROM submissions s
                JOIN users u ON s.student_id = u.id
                LEFT JOIN profiles p ON s.student_id = p.user_id
                JOIN questions q ON s.question_id = q.id
                JOIN assignments a ON s.assignment_id = a.id
                WHERE s.reassessment_status = 'requested'
                ORDER BY s.submitted_at DESC
            `, []);
        }
        res.json(pending);
    } catch (error) {
        console.error("Error fetching pending reassessments:", error);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// Request reassessment (Student)
router.post('/:id/reassess', authenticate, authorize('student'), async (req, res) => {
    const { id } = req.params;
    const rawReq = req.body ? req.body.request_data : null;
    const request_data = typeof rawReq === 'string' ? rawReq : JSON.stringify(rawReq || {});

    try {
        // Verify submission exists and belongs to the signed-in student
        const existing = await query(
            process.env.DB_TYPE === 'postgres'
                ? "SELECT id, student_id FROM submissions WHERE id = $1"
                : "SELECT id, student_id FROM submissions WHERE id = ?",
            [id]
        );
        if (!existing || existing.length === 0) {
            return res.status(404).json({ error: 'Submission not found.' });
        }
        if (String(existing[0].student_id) !== String(req.user.id)) {
            return res.status(403).json({ error: 'You can only request reassessment for your own submission.' });
        }

        if (process.env.DB_TYPE === 'postgres') {
            await execute(
                "UPDATE submissions SET reassessment_status = 'requested', reassessment_request = $1 WHERE id = $2",
                [request_data, id]
            );
        } else {
            await execute(
                "UPDATE submissions SET reassessment_status = 'requested', reassessment_request = ? WHERE id = ?",
                [request_data, id]
            );
        }
        res.json({ message: 'Reassessment requested successfully' });
    } catch (error) {
        console.error("Error requesting reassessment:", error);
        res.status(500).json({ error: 'Internal server error: ' + error.message });
    }
});

// Resolve reassessment (Teacher or Master)
router.put('/:id/reassess', authenticate, authorize(['teacher', 'master']), async (req, res) => {
    const { id } = req.params;
    const { marks_awarded, reassessment_teacher_comment } = req.body;
    const marks = marks_awarded !== undefined && marks_awarded !== null && marks_awarded !== '' ? Number(marks_awarded) : null;
    const teacher_comment = reassessment_teacher_comment;

    try {
        if (process.env.DB_TYPE === 'postgres') {
            await execute(
                "UPDATE submissions SET marks_awarded = $1, reassessment_teacher_comment = $2, reassessment_status = 'reviewed', marked_by = $3, marked_at = NOW() WHERE id = $4",
                [marks, teacher_comment, req.user.id, id]
            );
        } else {
            await execute(
                "UPDATE submissions SET marks_awarded = ?, reassessment_teacher_comment = ?, reassessment_status = 'reviewed', marked_by = ?, marked_at = CURRENT_TIMESTAMP WHERE id = ?",
                [marks, teacher_comment, req.user.id, id]
            );
        }
        res.json({ message: 'Reassessment resolved successfully' });
    } catch (error) {
        console.error("Error resolving reassessment:", error);
        res.status(500).json({ error: 'Internal server error: ' + error.message });
    }
});

// Retrieve a submission
router.get('/:id', authenticate, async (req, res) => {
    const { id } = req.params;
    try {
        let submissionRows;
        if (process.env.DB_TYPE === 'postgres') {
            submissionRows = await query(`
                SELECT s.*, COALESCE(p.full_name, 'Student') as student_name, q.question_text, q.standard_answer, q.type as question_type, q.max_marks, s.topology_json, a.title as assignment_title
                FROM submissions s
                LEFT JOIN profiles p ON s.student_id = p.user_id
                JOIN questions q ON s.question_id = q.id 
                JOIN assignments a ON s.assignment_id = a.id
                WHERE s.id = $1
            `, [id]);
        } else {
            submissionRows = await query(`
                SELECT s.*, COALESCE(p.full_name, 'Student') as student_name, q.question_text, q.standard_answer, q.type as question_type, q.max_marks, s.topology_json, a.title as assignment_title
                FROM submissions s
                LEFT JOIN profiles p ON s.student_id = p.user_id
                JOIN questions q ON s.question_id = q.id 
                JOIN assignments a ON s.assignment_id = a.id
                WHERE s.id = ?
            `, [id]);
        }

        if (submissionRows.length === 0) {
            return res.status(404).json({ error: 'Submission not found' });
        }

        // Only owner or teachers can see
        if (req.user.role === 'student' && submissionRows[0].student_id !== req.user.id) {
            return res.status(403).json({ error: 'Forbidden' });
        }

        await reconcileAutoGradedRow(submissionRows[0]);
        res.json(submissionRows[0]);
    } catch (error) {
        console.error("Error retrieving submission:", error);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// Delete / reset a submission (Teacher or Master) so a student can re-attempt
router.delete('/:id', authenticate, authorize(['teacher', 'master']), async (req, res) => {
    const { id } = req.params;
    try {
        const sql = process.env.DB_TYPE === 'postgres'
            ? 'DELETE FROM submissions WHERE id = $1'
            : 'DELETE FROM submissions WHERE id = ?';
        await execute(sql, [id]);
        res.json({ message: 'Submission cleared successfully' });
    } catch (error) {
        console.error('Error clearing submission:', error);
        res.status(500).json({ error: 'Internal server error' });
    }
});

module.exports = router;
