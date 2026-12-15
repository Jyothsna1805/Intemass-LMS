const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const bcrypt = require('bcryptjs');
const util = require('util');
const execProc = util.promisify(require('child_process').exec);
const stringSimilarity = require('string-similarity');

const { query, execute } = require('../db/database');
const { authenticateApiKey } = require('../middleware/apiKeyAuth');
const storageService = require('../services/storageService');

const generateId = () => crypto.randomUUID();

// Multer temporary disk staging before Cloud S3/MinIO upload
const uploadDir = path.join(__dirname, '..', 'uploads');
if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });

const upload = multer({
    storage: multer.diskStorage({
        destination: (req, file, cb) => cb(null, uploadDir),
        filename: (req, file, cb) => {
            const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
            cb(null, 'api_' + uniqueSuffix + path.extname(file.originalname || '.png'));
        }
    }),
    limits: { fileSize: 25 * 1024 * 1024 }
});

const computeGrade = (pct) => {
    if (pct >= 90) return 'A+';
    if (pct >= 80) return 'A';
    if (pct >= 70) return 'B';
    if (pct >= 60) return 'C';
    if (pct >= 50) return 'D';
    return 'F';
};

/**
 * Deterministic Cloud NLP Evaluator (reusable across /evaluate and /submissions)
 */
function evaluateAnswerText(studentAnswer, modelAnswer, maxMarks = 10, questionType = 'essay') {
    const clean = (s) => (s || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    const stu = clean(studentAnswer);
    const std = clean(modelAnswer);
    const maxM = Math.max(1, Number(maxMarks) || 10);

    if (!stu) {
        return {
            marks_awarded: 0,
            max_marks: maxM,
            percentage: 0,
            grade: 'F',
            similarity_score: 0,
            matched_keywords: [],
            missing_keywords: [],
            feedback: 'No answer content detected.'
        };
    }

    if (questionType === 'mcq') {
        const stuUp = stu.toUpperCase();
        const stdUp = std.toUpperCase();
        const isCorrect = stuUp === stdUp || (stuUp.length === 1 && stdUp.startsWith(stuUp)) || (stdUp.length === 1 && stuUp.startsWith(stdUp));
        const marks = isCorrect ? maxM : 0;
        const pct = isCorrect ? 100 : 0;
        return {
            marks_awarded: marks,
            max_marks: maxM,
            percentage: pct,
            grade: computeGrade(pct),
            similarity_score: isCorrect ? 1 : 0,
            matched_keywords: isCorrect ? [std] : [],
            missing_keywords: isCorrect ? [] : [std],
            feedback: isCorrect ? 'Correct MCQ option selected.' : `Incorrect option. Expected: ${std}`
        };
    }

    if (!std) {
        const marks = Math.round(maxM * 0.75 * 10) / 10;
        const pct = Math.round((marks / maxM) * 1000) / 10;
        return {
            marks_awarded: marks,
            max_marks: maxM,
            percentage: pct,
            grade: computeGrade(pct),
            similarity_score: 0.75,
            matched_keywords: [],
            missing_keywords: [],
            feedback: 'Answer recorded. Provide a model_answer for full rubric comparison.'
        };
    }

    const stopWords = new Set(['the', 'is', 'at', 'which', 'on', 'and', 'a', 'an', 'of', 'to', 'in', 'for', 'with', 'by', 'as', 'that', 'this', 'are', 'be', 'or', 'it', 'from', 'its']);
    const extractKeywords = (txt) => {
        const tokens = txt.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(w => w.length > 2 && !stopWords.has(w));
        return Array.from(new Set(tokens));
    };

    const stdKeywords = extractKeywords(std);
    const stuLower = stu.toLowerCase();
    const matched = stdKeywords.filter(k => stuLower.includes(k));
    const missing = stdKeywords.filter(k => !stuLower.includes(k));

    const keywordRatio = stdKeywords.length > 0 ? matched.length / stdKeywords.length : 0;
    const diceSim = stringSimilarity.compareTwoStrings(stuLower, std.toLowerCase());
    const combinedScore = Math.min(1, (keywordRatio * 0.65) + (diceSim * 0.35));

    const marks = Math.round(combinedScore * maxM * 10) / 10;
    const pct = Math.round((marks / maxM) * 1000) / 10;

    let feedback = '';
    if (pct >= 85) {
        feedback = `Excellent answer! Covered ${matched.length}/${stdKeywords.length} key concepts accurately.`;
    } else if (pct >= 60) {
        feedback = `Good understanding. Covered ${matched.length}/${stdKeywords.length} key concepts. Consider elaborating on: ${missing.slice(0, 5).join(', ')}.`;
    } else if (pct >= 30) {
        feedback = `Partial understanding. Key missing concepts: ${missing.slice(0, 6).join(', ')}.`;
    } else {
        feedback = `Needs improvement. Expected concepts such as: ${missing.slice(0, 6).join(', ')}.`;
    }

    return {
        marks_awarded: marks,
        max_marks: maxM,
        percentage: pct,
        grade: computeGrade(pct),
        similarity_score: Math.round(combinedScore * 1000) / 1000,
        matched_keywords: matched,
        missing_keywords: missing.slice(0, 10),
        feedback
    };
}

// ---------------------------------------------------------------------------
// 1. GET /api/v1/health (Public Cloud Gateway Health Check)
// ---------------------------------------------------------------------------
router.get('/health', async (req, res) => {
    let dbStatus = 'connected';
    try {
        await query('SELECT 1');
    } catch (e) {
        dbStatus = 'error: ' + e.message;
    }

    res.json({
        service: 'Intemass Cloud API Gateway',
        version: 'v1',
        access_policy: 'API_KEY_ONLY_FOR_EXTERNAL_TENANTS',
        api_only_mode: process.env.API_ONLY_MODE === 'true',
        database: {
            engine: process.env.DB_TYPE || 'sqlite',
            status: dbStatus
        },
        storage: storageService.getStorageStatus(),
        docs_url: '/api/docs',
        openapi_url: '/api/openapi.json',
        timestamp: new Date().toISOString()
    });
});

// ---------------------------------------------------------------------------
// 2. GET /api/v1/school (Authenticated School Tenant Profile)
// ---------------------------------------------------------------------------
router.get('/school', authenticateApiKey('read'), async (req, res) => {
    try {
        const { schoolId } = req.apiTenant;
        const rows = await query(`SELECT id, name, code, address, contact_email, created_at FROM schools WHERE id = $1`, [schoolId]);
        if (!rows || rows.length === 0) {
            return res.status(404).json({ error: 'SCHOOL_NOT_FOUND' });
        }

        const stuCount = await query(`SELECT COUNT(*) as cnt FROM users WHERE school_id = $1 AND role = 'student'`, [schoolId]);
        const asgCount = await query(`SELECT COUNT(*) as cnt FROM assignments WHERE school_id = $1`, [schoolId]);
        const subCount = await query(`SELECT COUNT(*) as cnt FROM submissions WHERE school_id = $1`, [schoolId]);

        res.json({
            school: rows[0],
            tenant_isolation: 'ENFORCED',
            api_key_name: req.apiTenant.apiKeyName,
            scopes: req.apiTenant.scopes,
            metrics: {
                students: Number(stuCount[0]?.cnt || 0),
                assignments: Number(asgCount[0]?.cnt || 0),
                submissions: Number(subCount[0]?.cnt || 0)
            }
        });
    } catch (err) {
        res.status(500).json({ error: 'INTERNAL_ERROR', message: err.message });
    }
});

// ---------------------------------------------------------------------------
// 3. GET /api/v1/students & POST /api/v1/students (Tenant-Scoped Roster API)
// ---------------------------------------------------------------------------
router.get('/students', authenticateApiKey('read'), async (req, res) => {
    try {
        const { schoolId } = req.apiTenant;
        const students = await query(`
            SELECT u.id, u.email, u.school_id, p.full_name, p.roll_number, p.class_name, u.created_at
            FROM users u
            LEFT JOIN profiles p ON u.id = p.user_id
            WHERE u.school_id = $1 AND u.role = 'student'
            ORDER BY p.roll_number ASC, p.full_name ASC
        `, [schoolId]);

        res.json({
            school_id: schoolId,
            count: students.length,
            students
        });
    } catch (err) {
        res.status(500).json({ error: 'INTERNAL_ERROR', message: err.message });
    }
});

router.post('/students', authenticateApiKey('write'), async (req, res) => {
    try {
        const { schoolId, schoolName } = req.apiTenant;
        const { email, full_name, roll_number, class_name, password } = req.body || {};

        if (!email || !full_name) {
            return res.status(400).json({ error: 'VALIDATION_ERROR', message: 'email and full_name are required.' });
        }

        const existing = await query(`SELECT id FROM users WHERE email = $1`, [email.trim().toLowerCase()]);
        if (existing.length > 0) {
            return res.status(409).json({ error: 'STUDENT_EXISTS', message: 'A user with this email already exists.' });
        }

        const studentId = generateId();
        const passwordHash = await bcrypt.hash(password || crypto.randomBytes(12).toString('hex'), 10);

        await execute(
            `INSERT INTO users (id, email, password_hash, role, school_id) VALUES ($1, $2, $3, 'student', $4)`,
            [studentId, email.trim().toLowerCase(), passwordHash, schoolId]
        );
        await execute(
            `INSERT INTO profiles (user_id, full_name, institution, school_id, roll_number, class_name) VALUES ($1, $2, $3, $4, $5, $6)`,
            [studentId, full_name.trim(), schoolName, schoolId, roll_number || null, class_name || 'API Cohort']
        );

        res.status(201).json({
            message: 'Student provisioned successfully via Cloud API.',
            student: {
                id: studentId,
                email: email.trim().toLowerCase(),
                full_name: full_name.trim(),
                roll_number: roll_number || null,
                class_name: class_name || 'API Cohort',
                school_id: schoolId
            }
        });
    } catch (err) {
        res.status(500).json({ error: 'INTERNAL_ERROR', message: err.message });
    }
});

// ---------------------------------------------------------------------------
// 4. GET /api/v1/assignments & POST /api/v1/assignments
// ---------------------------------------------------------------------------
router.get('/assignments', authenticateApiKey('read'), async (req, res) => {
    try {
        const { schoolId } = req.apiTenant;
        const assignments = await query(`
            SELECT id, title, instructions, subject, sub_category, due_date, created_at
            FROM assignments
            WHERE school_id = $1
            ORDER BY created_at DESC
        `, [schoolId]);

        res.json({
            school_id: schoolId,
            count: assignments.length,
            assignments
        });
    } catch (err) {
        res.status(500).json({ error: 'INTERNAL_ERROR', message: err.message });
    }
});

// GET /api/v1/assignments/:id - Fetch exam details & questions (excludes standard_answer for exam security)
router.get('/assignments/:id', authenticateApiKey('read'), async (req, res) => {
    try {
        const { schoolId } = req.apiTenant;
        const { id } = req.params;

        const assignmentRows = await query(
            `SELECT id, title, instructions, subject, sub_category, due_date, school_id, created_at
             FROM assignments
             WHERE id = $1 AND school_id = $2`,
            [id, schoolId]
        );

        if (!assignmentRows || assignmentRows.length === 0) {
            return res.status(404).json({ error: 'ASSIGNMENT_NOT_FOUND', message: 'Assignment not found in your school tenant.' });
        }

        const assignment = assignmentRows[0];

        let questionRows = await query(
            `SELECT q.id, q.question_text, q.type, q.subject, q.sub_category,
                    COALESCE(aq.max_points, q.max_marks, 10) as max_marks
             FROM questions q
             JOIN assignment_questions aq ON q.id = aq.question_id
             WHERE aq.assignment_id = $1`,
            [id]
        );

        if ((!questionRows || questionRows.length === 0) && assignment.subject) {
            questionRows = await query(
                `SELECT id, question_text, type, subject, sub_category, COALESCE(max_marks, 10) as max_marks
                 FROM questions
                 WHERE subject = $1
                 LIMIT 25`,
                [assignment.subject]
            );
        }

        res.json({
            school_id: schoolId,
            assignment,
            questions: questionRows || []
        });
    } catch (err) {
        res.status(500).json({ error: 'INTERNAL_ERROR', message: err.message });
    }
});

// POST /api/v1/students/identify - Verify student membership inside the school tenant for Exam Portal
router.post('/students/identify', authenticateApiKey('read'), async (req, res) => {
    try {
        const { schoolId } = req.apiTenant;
        const { email, roll_number } = req.body || {};

        if (!email && !roll_number) {
            return res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Provide student email or roll_number.' });
        }

        let rows;
        if (email) {
            rows = await query(
                `SELECT u.id, u.email, u.school_id, p.full_name, p.roll_number, p.class_name
                 FROM users u
                 LEFT JOIN profiles p ON u.id = p.user_id
                 WHERE LOWER(u.email) = LOWER($1) AND u.school_id = $2 AND u.role = 'student'`,
                [email.trim(), schoolId]
            );
        } else {
            rows = await query(
                `SELECT u.id, u.email, u.school_id, p.full_name, p.roll_number, p.class_name
                 FROM users u
                 LEFT JOIN profiles p ON u.id = p.user_id
                 WHERE LOWER(p.roll_number) = LOWER($1) AND u.school_id = $2 AND u.role = 'student'`,
                [roll_number.trim(), schoolId]
            );
        }

        if (!rows || rows.length === 0) {
            return res.status(404).json({
                error: 'STUDENT_NOT_IN_SCHOOL',
                message: 'No student matching this identifier was found in your school tenant.'
            });
        }

        res.json({
            verified: true,
            student: rows[0]
        });
    } catch (err) {
        res.status(500).json({ error: 'INTERNAL_ERROR', message: err.message });
    }
});

router.post('/assignments', authenticateApiKey('write'), async (req, res) => {
    try {
        const { schoolId } = req.apiTenant;
        const { title, instructions, subject, sub_category, due_date, questions } = req.body || {};

        if (!title) {
            return res.status(400).json({ error: 'VALIDATION_ERROR', message: 'title is required.' });
        }

        // Find a teacher or master user ID for FK constraint
        const teachers = await query(`SELECT id FROM users WHERE school_id = $1 AND role IN ('teacher', 'master') LIMIT 1`, [schoolId]);
        const fallbackUsers = teachers.length > 0 ? teachers : await query(`SELECT id FROM users LIMIT 1`);
        const teacherId = fallbackUsers[0]?.id || '0ee276a7-6a4f-42a8-bb41-fd94bb2b8dab';

        const assignmentId = generateId();
        await execute(
            `INSERT INTO assignments (id, teacher_id, title, instructions, subject, sub_category, due_date, school_id)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
            [
                assignmentId,
                teacherId,
                title.trim(),
                instructions || '',
                subject || 'General',
                sub_category || 'General',
                due_date || null,
                schoolId
            ]
        );

        const createdQuestions = [];
        if (Array.isArray(questions)) {
            for (const q of questions) {
                if (!q.question_text) continue;
                const qId = generateId();
                const maxMarks = Number(q.max_marks || 10);
                await execute(
                    `INSERT INTO questions (id, created_by, question_text, standard_answer, type, subject, sub_category, max_marks)
                     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
                    [qId, teacherId, q.question_text, q.standard_answer || '', q.type || 'essay', subject || 'General', sub_category || 'General', maxMarks]
                );
                await execute(
                    `INSERT INTO assignment_questions (assignment_id, question_id, max_points) VALUES ($1, $2, $3)`,
                    [assignmentId, qId, maxMarks]
                );
                createdQuestions.push({ id: qId, question_text: q.question_text, max_marks: maxMarks, type: q.type || 'essay' });
            }
        }

        res.status(201).json({
            message: 'Assignment created via Cloud API.',
            assignment: {
                id: assignmentId,
                school_id: schoolId,
                title: title.trim(),
                subject: subject || 'General',
                questions: createdQuestions
            }
        });
    } catch (err) {
        res.status(500).json({ error: 'INTERNAL_ERROR', message: err.message });
    }
});

// ---------------------------------------------------------------------------
// 5. POST /api/v1/evaluate (Cloud AI Grading + OCR + Diagram Extraction API)
// Supports both JSON payload and multipart/form-data with handwritten image
// ---------------------------------------------------------------------------
router.post('/evaluate', authenticateApiKey('evaluate'), upload.single('file'), async (req, res) => {
    try {
        const body = req.body || {};
        const studentAnswer = body.student_answer || body.studentAnswer || '';
        const modelAnswer = body.model_answer || body.modelAnswer || '';
        const maxMarks = Number(body.max_marks || body.maxMarks || 10);
        const questionType = body.question_type || body.questionType || 'essay';

        let ocrText = null;
        let cloudFileUrl = null;
        let cloudDiagramUrl = null;
        let topology = null;

        if (req.file) {
            const inputPath = path.join(uploadDir, req.file.filename);
            const extractedFilename = 'extracted_' + req.file.filename;
            const extractedPath = path.join(uploadDir, extractedFilename);
            const scriptPath = path.join(__dirname, '..', '..', 'ml_service', 'extract.py');
            const pyCmd = process.platform === 'win32' ? 'python' : 'python3';

            try {
                const { stdout } = await execProc(`${pyCmd} "${scriptPath}" "${inputPath}" "${extractedPath}"`);
                if (stdout.includes('SUCCESS') && fs.existsSync(extractedPath)) {
                    const diagUpload = await storageService.uploadFile(extractedPath, extractedFilename);
                    cloudDiagramUrl = diagUpload.url;
                }
                const textPath = path.join(uploadDir, extractedFilename.replace(path.extname(extractedFilename), '_text.txt'));
                if (fs.existsSync(textPath)) {
                    ocrText = fs.readFileSync(textPath, 'utf8').trim();
                }
                const topoPath = path.join(uploadDir, extractedFilename.replace(path.extname(extractedFilename), '_topo.json'));
                if (fs.existsSync(topoPath)) {
                    try { topology = JSON.parse(fs.readFileSync(topoPath, 'utf8')); } catch (_) {}
                }
            } catch (ocrErr) {
                console.warn('[v1/evaluate] OCR pipeline notice:', ocrErr.message);
            }

            const origUpload = await storageService.uploadFile(inputPath, req.file.filename);
            cloudFileUrl = origUpload.url;
        }

        const effectiveAnswer = (ocrText && ocrText.length > 0 ? ocrText : studentAnswer).trim();
        if (!effectiveAnswer && !req.file) {
            return res.status(400).json({
                error: 'VALIDATION_ERROR',
                message: 'Provide student_answer (text) or a handwritten answer sheet image in "file".'
            });
        }

        const evaluation = evaluateAnswerText(effectiveAnswer, modelAnswer, maxMarks, questionType);

        res.json({
            tenant: {
                school_id: req.apiTenant.schoolId,
                school_code: req.apiTenant.schoolCode
            },
            evaluation,
            ocr: req.file ? {
                extracted_text: ocrText,
                original_sheet_url: cloudFileUrl,
                extracted_diagram_url: cloudDiagramUrl,
                diagram_topology: topology
            } : null,
            storage_mode: storageService.getStorageStatus().storage_mode,
            evaluated_at: new Date().toISOString()
        });
    } catch (err) {
        res.status(500).json({ error: 'EVALUATION_ERROR', message: err.message });
    }
});

// ---------------------------------------------------------------------------
// 6. POST /api/v1/submissions & GET /api/v1/submissions/:id
// ---------------------------------------------------------------------------
router.post('/submissions', authenticateApiKey('write'), upload.single('file'), async (req, res) => {
    try {
        const { schoolId } = req.apiTenant;
        const { student_id, assignment_id, question_id, answer_text } = req.body || {};

        if (!student_id || !assignment_id || !question_id) {
            return res.status(400).json({
                error: 'VALIDATION_ERROR',
                message: 'student_id, assignment_id, and question_id are required.'
            });
        }

        // Strict tenant ownership checks
        const stuRows = await query(`SELECT id FROM users WHERE id = $1 AND school_id = $2`, [student_id, schoolId]);
        if (stuRows.length === 0) {
            return res.status(403).json({ error: 'TENANT_VIOLATION', message: 'Student does not belong to your school.' });
        }

        const qRows = await query(`SELECT standard_answer, max_marks, type FROM questions WHERE id = $1`, [question_id]);
        const q = qRows[0] || { standard_answer: '', max_marks: 10, type: 'essay' };

        let fileUrl = null;
        let extractedDiagramUrl = null;
        let ocrText = null;
        let topologyJson = null;

        if (req.file) {
            const inputPath = path.join(uploadDir, req.file.filename);
            const extractedFilename = 'extracted_' + req.file.filename;
            const extractedPath = path.join(uploadDir, extractedFilename);
            const scriptPath = path.join(__dirname, '..', '..', 'ml_service', 'extract.py');
            const pyCmd = process.platform === 'win32' ? 'python' : 'python3';

            try {
                const { stdout } = await execProc(`${pyCmd} "${scriptPath}" "${inputPath}" "${extractedPath}"`);
                if (stdout.includes('SUCCESS') && fs.existsSync(extractedPath)) {
                    const diagUpload = await storageService.uploadFile(extractedPath, extractedFilename);
                    extractedDiagramUrl = diagUpload.url;
                }
                const textPath = path.join(uploadDir, extractedFilename.replace(path.extname(extractedFilename), '_text.txt'));
                if (fs.existsSync(textPath)) {
                    ocrText = fs.readFileSync(textPath, 'utf8').trim();
                }
                const topoPath = path.join(uploadDir, extractedFilename.replace(path.extname(extractedFilename), '_topo.json'));
                if (fs.existsSync(topoPath)) {
                    topologyJson = fs.readFileSync(topoPath, 'utf8');
                }
            } catch (ocrErr) {
                console.warn('[v1/submissions] OCR extraction notice:', ocrErr.message);
            }

            const uploaded = await storageService.uploadFile(inputPath, req.file.filename);
            fileUrl = uploaded.url;
        }

        const effectiveAnswer = (ocrText && ocrText.length > 0 ? ocrText : (answer_text || '')).trim();
        const evaluation = evaluateAnswerText(effectiveAnswer, q.standard_answer, q.max_marks, q.type);
        const submissionId = generateId();

        await execute(
            `INSERT INTO submissions (id, student_id, assignment_id, question_id, answer_text, file_url, extracted_diagram_url, ocr_text, topology_json, marks_awarded, feedback, school_id)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
            [submissionId, student_id, assignment_id, question_id, effectiveAnswer, fileUrl, extractedDiagramUrl, ocrText, topologyJson, evaluation.marks_awarded, evaluation.feedback, schoolId]
        );

        res.status(201).json({
            submission_id: submissionId,
            school_id: schoolId,
            file_url: fileUrl,
            extracted_diagram_url: extractedDiagramUrl,
            ocr_text: ocrText,
            evaluation
        });
    } catch (err) {
        res.status(500).json({ error: 'INTERNAL_ERROR', message: err.message });
    }
});

router.get('/submissions/:id', authenticateApiKey('read'), async (req, res) => {
    try {
        const { schoolId } = req.apiTenant;
        const rows = await query(
            `SELECT s.*, q.question_text, q.max_marks, a.title as assignment_title
             FROM submissions s
             LEFT JOIN questions q ON s.question_id = q.id
             LEFT JOIN assignments a ON s.assignment_id = a.id
             WHERE s.id = $1 AND s.school_id = $2`,
            [req.params.id, schoolId]
        );

        if (rows.length === 0) {
            return res.status(404).json({ error: 'NOT_FOUND', message: 'Submission not found in your school tenant.' });
        }

        res.json({ submission: rows[0] });
    } catch (err) {
        res.status(500).json({ error: 'INTERNAL_ERROR', message: err.message });
    }
});

// ---------------------------------------------------------------------------
// 7. GET /api/v1/reports/master (Tenant-Scoped Whole-School Master Report)
// ---------------------------------------------------------------------------
router.get('/reports/master', authenticateApiKey('reports'), async (req, res) => {
    try {
        const { schoolId } = req.apiTenant;
        const { subject } = req.query;

        const schoolRows = await query(`SELECT id, name, code, address, contact_email FROM schools WHERE id = $1`, [schoolId]);
        if (schoolRows.length === 0) return res.status(404).json({ error: 'SCHOOL_NOT_FOUND' });

        const students = await query(`
            SELECT u.id, u.email, p.full_name, p.roll_number, p.class_name
            FROM users u
            LEFT JOIN profiles p ON u.id = p.user_id
            WHERE u.school_id = $1 AND u.role = 'student'
            ORDER BY p.roll_number ASC, p.full_name ASC
        `, [schoolId]);

        let subSql = `
            SELECT s.student_id, s.marks_awarded, s.assignment_id, q.max_marks, a.subject
            FROM submissions s
            LEFT JOIN questions q ON s.question_id = q.id
            LEFT JOIN assignments a ON s.assignment_id = a.id
            WHERE s.school_id = $1
        `;
        const params = [schoolId];
        if (subject && subject !== 'All') {
            subSql += ` AND a.subject = $2`;
            params.push(subject);
        }
        const submissions = await query(subSql, params);

        const statsMap = {};
        students.forEach(st => {
            statsMap[st.id] = {
                student_id: st.id,
                student_name: st.full_name || st.email.split('@')[0],
                student_email: st.email,
                roll_number: st.roll_number || 'N/A',
                class_name: st.class_name || 'General',
                total_marks: 0,
                max_total_marks: 0,
                submissions_count: 0
            };
        });

        submissions.forEach(sub => {
            if (!statsMap[sub.student_id]) return;
            statsMap[sub.student_id].total_marks += Number(sub.marks_awarded || 0);
            statsMap[sub.student_id].max_total_marks += Number(sub.max_marks || 10);
            statsMap[sub.student_id].submissions_count += 1;
        });

        const ranked = Object.values(statsMap).map(st => {
            const maxM = st.max_total_marks > 0 ? st.max_total_marks : 100;
            const pct = parseFloat(((st.total_marks / maxM) * 100).toFixed(1));
            return {
                ...st,
                max_total_marks: maxM,
                percentage: pct,
                grade: computeGrade(pct)
            };
        }).sort((a, b) => b.total_marks - a.total_marks).map((st, idx) => ({ ...st, rank: idx + 1 }));

        const evaluated = ranked.filter(s => s.submissions_count > 0);
        const avgPct = evaluated.length > 0
            ? parseFloat((evaluated.reduce((sum, s) => sum + s.percentage, 0) / evaluated.length).toFixed(1))
            : 0;
        const passRate = evaluated.length > 0
            ? parseFloat(((evaluated.filter(s => s.percentage >= 50).length / evaluated.length) * 100).toFixed(1))
            : 0;

        res.json({
            school: schoolRows[0],
            summary: {
                total_enrolled_students: ranked.length,
                total_evaluated_students: evaluated.length,
                total_submissions: submissions.length,
                school_average_percentage: avgPct,
                pass_rate: passRate
            },
            students: ranked,
            generated_at: new Date().toISOString()
        });
    } catch (err) {
        res.status(500).json({ error: 'INTERNAL_ERROR', message: err.message });
    }
});

// ---------------------------------------------------------------------------
// 8. GET /api/v1/reports/students/:studentId (Tenant-Scoped Individual Report)
// ---------------------------------------------------------------------------
router.get('/reports/students/:studentId', authenticateApiKey('reports'), async (req, res) => {
    try {
        const { schoolId } = req.apiTenant;
        const { studentId } = req.params;

        const stuRows = await query(`
            SELECT u.id, u.email, u.school_id, p.full_name, p.roll_number, p.class_name, s.name as school_name, s.code as school_code
            FROM users u
            LEFT JOIN profiles p ON u.id = p.user_id
            LEFT JOIN schools s ON u.school_id = s.id
            WHERE u.id = $1
        `, [studentId]);

        if (stuRows.length === 0) {
            return res.status(404).json({ error: 'STUDENT_NOT_FOUND' });
        }

        // Strict cross-tenant protection
        if (stuRows[0].school_id !== schoolId) {
            return res.status(403).json({
                error: 'TENANT_ISOLATION_VIOLATION',
                message: 'Access denied. Requested student belongs to a different school tenant.'
            });
        }

        const submissions = await query(`
            SELECT s.id, s.assignment_id, s.question_id, s.marks_awarded, s.feedback, s.submitted_at,
                   q.question_text, q.max_marks, a.title as assignment_title, a.subject
            FROM submissions s
            LEFT JOIN questions q ON s.question_id = q.id
            LEFT JOIN assignments a ON s.assignment_id = a.id
            WHERE s.student_id = $1 AND s.school_id = $2
            ORDER BY s.submitted_at DESC
        `, [studentId, schoolId]);

        const totalMarks = submissions.reduce((sum, s) => sum + Number(s.marks_awarded || 0), 0);
        const maxMarks = submissions.reduce((sum, s) => sum + Number(s.max_marks || 10), 0);
        const pct = maxMarks > 0 ? parseFloat(((totalMarks / maxMarks) * 100).toFixed(1)) : 0;

        res.json({
            student: {
                id: stuRows[0].id,
                email: stuRows[0].email,
                name: stuRows[0].full_name || stuRows[0].email,
                roll_number: stuRows[0].roll_number || 'N/A',
                class_name: stuRows[0].class_name || 'General',
                school_id: stuRows[0].school_id,
                school_name: stuRows[0].school_name,
                school_code: stuRows[0].school_code
            },
            performance: {
                total_marks: totalMarks,
                max_total_marks: maxMarks,
                overall_percentage: pct,
                overall_grade: computeGrade(pct),
                submissions_count: submissions.length
            },
            detailed_submissions: submissions,
            generated_at: new Date().toISOString()
        });
    } catch (err) {
        res.status(500).json({ error: 'INTERNAL_ERROR', message: err.message });
    }
});

module.exports = router;
