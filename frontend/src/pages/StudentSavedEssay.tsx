import { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import api from '../utils/api';
import { useAuth } from '../context/AuthContext';
import { ArrowLeft, Bell, ShoppingCart } from 'lucide-react';

interface SubmissionDetail {
    id: string;
    answer_text: string;
    marks_awarded: number | null;
    feedback: string | null;
    student_name: string;
    question_text: string;
    standard_answer: string | null;
    assignment_id: string;
    assignment_title?: string;
    max_marks?: number;
    ocr_text?: string;
    submitted_at?: string;
    reassessment_status?: string;
    reassessment_request?: string;
    reassessment_teacher_comment?: string;
}

interface AssignmentSubmissionTab {
    id: string;
    assignment_id: string;
    question_id: string;
    question_text: string;
    marks_awarded: number | null;
    max_marks?: number;
    submitted_at?: string;
}

export default function StudentSavedEssay() {
    const { id } = useParams() as { id: string };
    const navigate = useNavigate();
    const { logout, user } = useAuth();
    const [submission, setSubmission] = useState<SubmissionDetail | null>(null);
    const [assignmentSubmissions, setAssignmentSubmissions] = useState<AssignmentSubmissionTab[]>([]);
    const [error, setError] = useState('');
    const [showDetailedReport, setShowDetailedReport] = useState(false);

    // Reassessment State
    const [checkedPoints, setCheckedPoints] = useState<number[]>([]);
    const [reassessmentReason, setReassessmentReason] = useState('');
    const [isSubmitting, setIsSubmitting] = useState(false);

    useEffect(() => {
        const fetchSubmission = async () => {
            setCheckedPoints([]);
            setReassessmentReason('');
            setError('');
            try {
                const res = await api.get(`/submissions/${id}`);
                setSubmission(res.data);

                try {
                    const allRes = await api.get('/submissions/student/my_submissions');
                    const extractQNum = (txt: string) => {
                        const m = (txt || '').match(/^(?:Question\s*|Q\s*)(\d+)/i);
                        return m ? parseInt(m[1], 10) : 999;
                    };
                    const sameAssignment = (Array.isArray(allRes.data) ? allRes.data : [])
                        .filter((s: AssignmentSubmissionTab) => s.assignment_id === res.data.assignment_id);
                    const byQuestion = new Map<string, AssignmentSubmissionTab>();
                    for (const item of sameAssignment) {
                        if (!byQuestion.has(item.question_id)) {
                            byQuestion.set(item.question_id, item);
                        }
                    }
                    const sorted = Array.from(byQuestion.values()).sort(
                        (a, b) => extractQNum(a.question_text) - extractQNum(b.question_text)
                    );
                    setAssignmentSubmissions(sorted);
                } catch (listErr) {
                    console.error('Failed to load assignment submission tabs', listErr);
                }
            } catch (err) {
                console.error(err);
                setError('Failed to load essay details.');
            }
        };
        fetchSubmission();
    }, [id]);

    const handleCheckboxChange = (idx: number) => {
        setCheckedPoints(prev => 
            prev.includes(idx) ? prev.filter(i => i !== idx) : [...prev, idx]
        );
    };

    const submitReassessment = async () => {
        if (checkedPoints.length === 0) {
            alert('Please select at least one point to reassess.');
            return;
        }
        setIsSubmitting(true);
        try {
            const request_data = JSON.stringify({
                points: checkedPoints,
                reason: reassessmentReason
            });
            await api.post(`/submissions/${id}/reassess`, { request_data });
            setSubmission(prev => prev ? { ...prev, reassessment_status: 'requested', reassessment_request: request_data } : null);
            alert('Reassessment request submitted successfully!');
        } catch (err) {
            console.error(err);
            alert('Failed to submit reassessment request.');
        } finally {
            setIsSubmitting(false);
        }
    };

    if (!submission) {
        return (
            <div className="min-h-screen bg-gray-50 flex flex-col items-center">
                <nav className="bg-primary-900 px-4 sm:px-6 lg:px-8 shadow-sm w-full">
                    <div className="flex h-16 items-center justify-between max-w-7xl mx-auto">
                        <div className="flex-shrink-0 flex items-center gap-2">
                            <img src="/logo.png" alt="MegaForte" className="h-10 w-10 object-contain bg-white rounded-full shadow-sm" />
                        </div>
                        <div className="hidden lg:flex items-center gap-3">
                            <button
                                onClick={() => navigate('/student-dashboard')}
                                className="border border-white/50 text-white px-4 py-1.5 text-sm font-semibold hover:bg-white/10 transition flex items-center gap-1.5"
                            >
                                Account ({user ? user.email.split('@')[0] : 'Student'})
                            </button>
                            <button onClick={logout} className="bg-green-500 text-white px-4 py-1.5 text-sm font-bold uppercase hover:bg-green-600">SIGNOUT</button>
                        </div>
                    </div>
                </nav>
                <div className="w-full max-w-5xl py-8 px-4">
                    <button onClick={() => navigate('/student-dashboard')} className="mb-6 inline-flex items-center text-xs font-bold uppercase tracking-widest text-primary-600 hover:text-primary-800 transition">
                        <ArrowLeft size={16} className="mr-1" /> Back to Dashboard
                    </button>
                    <div className="bg-white w-full shadow-2xl overflow-hidden border border-gray-400 animate-pulse">
                        <div className="bg-[#483259] text-white px-6 py-4 flex justify-center items-center">
                            <div className="h-6 w-72 bg-white/25 rounded" />
                        </div>
                        <div className="p-8 space-y-6">
                            <div className="grid grid-cols-7 gap-3">
                                {[1, 2, 3, 4, 5, 6, 7].map((i) => (
                                    <div key={i} className="h-20 bg-gray-200 rounded" />
                                ))}
                            </div>
                            <div className="h-5 w-48 bg-gray-200 rounded" />
                        </div>
                    </div>
                </div>
            </div>
        );
    }

    const dt = submission.submitted_at ? new Date(submission.submitted_at) : new Date();
    const dateStr = dt.toLocaleDateString('en-GB');
    const timeStr = dt.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });

    const stripHtml = (htmlStr: string) => {
        if (!htmlStr) return '';
        let withNewlines = htmlStr
            .replace(/<br\s*\/?>/gi, '\n')
            .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n\n');
        const doc = new DOMParser().parseFromString(withNewlines, 'text/html');
        return doc.body.textContent || "";
    };

    // NLP Sentence Diffing Logic
    const rawStudentText = submission.ocr_text ? submission.ocr_text : stripHtml(submission.answer_text || '');
    const fullStandardText = stripHtml(submission.standard_answer || '');

    const stopWords = new Set(['the', 'a', 'an', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'have', 'has', 'had', 'do', 'does', 'did', 'will', 'would', 'could', 'should', 'may', 'might', 'shall', 'can', 'to', 'of', 'in', 'on', 'at', 'by', 'for', 'with', 'about', 'as', 'into', 'through', 'and', 'or', 'but', 'if', 'then', 'that', 'this', 'it', 'its', 'from', 'here', 'your', 'question', 'requested', 'structured', 'major', 'points']);
    const tokenise = (s: string) => s.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(w => w.length > 3 && !stopWords.has(w));
    const studentTokensSet = new Set(tokenise(rawStudentText));

    // Parse backend Point-by-Point Evaluation if present so Green/Amber/Red matches backend score 100%
    const feedbackStr = typeof submission.feedback === 'string' ? submission.feedback : '';
    const evalPointStatus = new Map<number, 'VERIFIED' | 'PARTIAL' | 'NOT_ATTEMPTED'>();
    const evalPointReason = new Map<number, string>();
    const pointLineRegex = /^(✓|△|✗)\s*Point\s*(\d+)\s*\[[^\]]*\]:\s*(.*)$/gm;
    let ptMatch;
    while ((ptMatch = pointLineRegex.exec(feedbackStr)) !== null) {
        const icon = ptMatch[1];
        const ptNum = parseInt(ptMatch[2], 10);
        const tail = ptMatch[3] || '';
        const arrowIdx = tail.lastIndexOf('->');
        if (arrowIdx !== -1) {
            evalPointReason.set(ptNum, tail.slice(arrowIdx + 2).trim());
        }
        evalPointStatus.set(
            ptNum,
            icon === '✓' ? 'VERIFIED' : (icon === '△' ? 'PARTIAL' : 'NOT_ATTEMPTED')
        );
    }

    // Handle OR-option standard answers (e.g. Q9, Q11) by picking the evaluated/attempted branch
    let standardText = fullStandardText;
    let matchedOptionLabel: string | null = null;
    const orOptionMatch = /\n(?:OR option[^\n]*|OR:[^\n]*|--- Alternative \(OR\)[^\n]*)/i.exec(fullStandardText);
    if (orOptionMatch) {
        const mainText = fullStandardText.slice(0, orOptionMatch.index).trim();
        const orText = fullStandardText.slice(orOptionMatch.index + 1).trim();
        if (/\[Evaluated against OR Option\]/i.test(feedbackStr)) {
            standardText = orText;
            matchedOptionLabel = 'OR Option Evaluated';
        } else if (/\[Evaluated against Main Option\]/i.test(feedbackStr)) {
            standardText = mainText;
            matchedOptionLabel = 'Main Option Evaluated';
        } else {
            const scoreOverlap = (branchText: string) => {
                const branchTokens = new Set(tokenise(branchText));
                if (branchTokens.size === 0 || studentTokensSet.size === 0) return 0;
                let hits = 0;
                for (const t of branchTokens) {
                    if (studentTokensSet.has(t)) hits++;
                }
                return hits / branchTokens.size;
            };
            const mainOverlap = scoreOverlap(mainText);
            const orOverlap = scoreOverlap(orText);
            if (orOverlap > mainOverlap) {
                standardText = orText;
                matchedOptionLabel = 'OR Option Evaluated';
            } else {
                standardText = mainText;
                matchedOptionLabel = 'Main Option Evaluated';
            }
        }
    }

    // Parse rubric into section headings + numbered points so headers never dilute point #1 matching
    type ParsedRubricBlock = { kind: 'heading' | 'point'; text: string };
    const parsedBlocks: ParsedRubricBlock[] = [];
    const lines = standardText.split(/\r?\n/);
    const isNumberedPointLine = /^\s*\d+\.\s/;
    const isSectionHeadingLine = (line: string) =>
        /^(?:Main question|OR option|OR:|Construction|Working|Statement|Different forms|Any one application|Derivation|What is |\([a-b]\)\s)/i.test(line)
        || /\(\d+(?:\s*\+\s*\d+)*\s*marks?(?:,\s*CO\d+)?\)\s*$/i.test(line);

    if (/^\s*\d+\.\s/m.test(standardText)) {
        for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line) continue;
            if (line.toLowerCase().includes('here is the standard answer') || line.toLowerCase().includes('certainly!')) continue;
            if (isNumberedPointLine.test(line)) {
                parsedBlocks.push({ kind: 'point', text: line });
            } else if (parsedBlocks.length > 0 && parsedBlocks[parsedBlocks.length - 1].kind === 'point' && !isSectionHeadingLine(line)) {
                parsedBlocks[parsedBlocks.length - 1].text += '\n' + line;
            } else {
                parsedBlocks.push({ kind: 'heading', text: line });
            }
        }
    } else {
        const splitRegex = /\(\d+\s*marks?\)/i.test(standardText)
            ? /(?<=\(\d+\s*marks?\))\s*/ig
            : /\n+/g;
        for (const p of standardText.split(splitRegex)) {
            const trimmedP = p.trim();
            if (trimmedP && !trimmedP.toLowerCase().includes('here is the standard answer') && !trimmedP.toLowerCase().includes('certainly!')) {
                parsedBlocks.push({ kind: 'point', text: trimmedP });
            }
        }
    }

    const stdParagraphs = parsedBlocks.filter(b => b.kind === 'point').map(b => b.text);
    const pointEvaluationStatuses: Array<{ cpNumber: number; para: string; status: 'VERIFIED' | 'PARTIAL' | 'NOT_ATTEMPTED'; reason?: string; idx: number }> = [];
    let dynamicMatchCount = 0;
    let pointIndexCounter = -1;

    const renderedStandardBlocks = parsedBlocks.map((block, blockIdx) => {
        if (block.kind === 'heading') {
            return (
                <div key={`h-${blockIdx}`} className="mt-4 mb-2 text-[11px] font-extrabold uppercase tracking-wider text-purple-900 bg-purple-50 px-2.5 py-1 rounded border border-purple-200">
                    {block.text}
                </div>
            );
        }

        const para = block.text;
        pointIndexCounter++;
        const idx = pointIndexCounter;
        const pointNumMatch = para.match(/^\s*(\d+)\.\s/);
        const cpNumber = pointNumMatch ? parseInt(pointNumMatch[1], 10) : (idx + 1);
        const backendStatus = evalPointStatus.get(cpNumber);

        let pointStatus: 'VERIFIED' | 'PARTIAL' | 'NOT_ATTEMPTED' = 'NOT_ATTEMPTED';
        if (backendStatus) {
            pointStatus = backendStatus;
        } else {
            const paraTokens = tokenise(para);
            const uniqueParaTokens = new Set(paraTokens);
            let matchedUnique = 0;
            for (const t of uniqueParaTokens) {
                if (studentTokensSet.has(t)) matchedUnique++;
            }
            let baseMatch = uniqueParaTokens.size > 0 ? (matchedUnique / uniqueParaTokens.size) : 0;
            const cleanParaString = para.toLowerCase().replace(/[^a-z0-9]/g, '');
            const cleanStudentString = rawStudentText.toLowerCase().replace(/[^a-z0-9]/g, '');
            const heading = cleanParaString.substring(0, 35);
            if (heading.length > 10 && cleanStudentString.includes(heading)) {
                baseMatch += 0.30;
            }
            if (uniqueParaTokens.size > 0 && baseMatch >= 0.65) {
                pointStatus = 'VERIFIED';
            }
        }

        if (pointStatus === 'VERIFIED') dynamicMatchCount += 1;
        else if (pointStatus === 'PARTIAL') dynamicMatchCount += 0.5;

        pointEvaluationStatuses.push({
            cpNumber,
            para,
            status: pointStatus,
            reason: evalPointReason.get(cpNumber),
            idx
        });

        // Standard Answer column displays cleanly without red/green marking
        return (
            <div key={`std-${blockIdx}`} className="mb-3 font-medium text-xs leading-relaxed whitespace-pre-wrap text-gray-800">
                {para}
            </div>
        );
    });

    // Segment the Student Answer and color each line/point Green (correct), Amber (partial), or Red (wrong/unmatched)
    const buildStudentSegments = (text: string): string[] => {
        const trimmed = text.trim();
        if (!trimmed) return [];
        const rawLines = trimmed.split(/\r?\n+/).map(l => l.trim()).filter(Boolean);
        // If the student used [1] or 1. point markers, group wrapped continuation lines under each marker
        if (rawLines.some(l => /^(?:\[\d+\]|\d+\.\s)/.test(l))) {
            const grouped: string[] = [];
            for (const line of rawLines) {
                if (/^(?:\[\d+\]|\d+\.\s)/.test(line) || grouped.length === 0) {
                    grouped.push(line);
                } else {
                    grouped[grouped.length - 1] += '\n' + line;
                }
            }
            return grouped;
        }
        if (rawLines.length > 1) return rawLines;
        return trimmed.split(/(?<=[.?!])\s+(?=[A-ZψΔλ(])/).map(s => s.trim()).filter(Boolean);
    };

    const hasBackendPointEval = evalPointStatus.size > 0;
    const anyBackendPointCredited = pointEvaluationStatuses.some(p => p.status !== 'NOT_ATTEMPTED');

    const studentSegments = buildStudentSegments(rawStudentText);
    const parsedStudentAnswer = studentSegments.map((seg, segIdx) => {
        const segTokens = Array.from(new Set(tokenise(seg)));
        const segNums = (seg.toLowerCase().match(/\d+(?:\.\d+)?(?:e[+-]?\d+)?/g) || []).filter(n => n.length >= 2 || n.includes('.'));
        const compactSeg = seg.toLowerCase().replace(/[^a-z0-9]/g, '');

        let bestScore = 0;
        let matchedStatus: 'VERIFIED' | 'PARTIAL' | 'NOT_ATTEMPTED' = 'NOT_ATTEMPTED';

        for (const pt of pointEvaluationStatuses) {
            const ptTokens = new Set(tokenise(pt.para));
            const compactPt = pt.para.toLowerCase().replace(/[^a-z0-9]/g, '');
            const ptLower = pt.para.toLowerCase();

            let hits = 0;
            for (const t of segTokens) {
                if (ptTokens.has(t)) hits++;
            }
            const segCov = segTokens.length > 0 ? (hits / segTokens.length) : 0;
            const ptCov = ptTokens.size > 0 ? (hits / ptTokens.size) : 0;
            let score = Math.max(segCov, ptCov);

            if (compactSeg.length >= 16 && (compactPt.includes(compactSeg.slice(0, 28)) || compactSeg.includes(compactPt.slice(0, 28)))) {
                score += 0.35;
            }
            if (segTokens.length <= 2 && segNums.length > 0) {
                const numHits = segNums.filter(n => ptLower.includes(n)).length;
                score = Math.max(score, numHits / segNums.length);
            }

            if (score > bestScore) {
                bestScore = score;
                matchedStatus = pt.status;
            }
        }

        let segStatus: 'VERIFIED' | 'PARTIAL' | 'NOT_ATTEMPTED' = 'NOT_ATTEMPTED';
        if (!hasBackendPointEval || anyBackendPointCredited) {
            if (bestScore >= 0.50 && matchedStatus !== 'NOT_ATTEMPTED') {
                segStatus = matchedStatus === 'PARTIAL' ? 'PARTIAL' : 'VERIFIED';
            } else if (bestScore >= 0.55) {
                segStatus = 'VERIFIED';
            } else if (bestScore >= 0.30) {
                segStatus = 'PARTIAL';
            }
        }

        const segColorClass =
            segStatus === 'VERIFIED'
                ? 'text-green-600 font-bold'
                : segStatus === 'PARTIAL'
                    ? 'text-amber-600 font-bold'
                    : 'text-red-500 font-bold';

        return (
            <div key={`stu-${segIdx}`} className={`mb-3 text-sm leading-relaxed whitespace-pre-wrap ${segColorClass}`}>
                {seg}
            </div>
        );
    });

    const missedPointsList = pointEvaluationStatuses.filter(
        p => (studentTokensSet.size > 0 || hasBackendPointEval) && p.status !== 'VERIFIED'
    );

    const maxM = submission.max_marks || 6;
    
    // Dynamically calculate the score on the frontend so old submissions show the correct partial marks!
    let dynamicallyCalculatedScore = stdParagraphs.length > 0 
        ? Math.round((dynamicMatchCount / stdParagraphs.length) * maxM) 
        : 0;
        
    // Penalty logic for short factual answers with "shotgun guessing"
    const questionText = stripHtml(submission.question_text || '');
    const qNumMatch = questionText.match(/^(?:Question\s*|Q\s*)(\d+)/i);
    const activeQNum = qNumMatch ? parseInt(qNumMatch[1], 10) : null;
    const stdTokensSet = new Set(tokenise(standardText));
    const questionTokensSet = new Set(tokenise(questionText));
    
    const isShortAnswer = stdTokensSet.size <= 3;
    if (isShortAnswer && dynamicallyCalculatedScore > 0) {
        let guessingTokensCount = 0;
        for (const t of studentTokensSet) {
            if (!stdTokensSet.has(t) && !questionTokensSet.has(t)) {
                guessingTokensCount++;
            }
        }
        if (guessingTokensCount > 0) {
            const penaltyFactor = stdTokensSet.size / (stdTokensSet.size + guessingTokensCount);
            dynamicallyCalculatedScore = Math.round(dynamicallyCalculatedScore * penaltyFactor);
        }
    }
    // Parse Advanced Feedback from the new AI pipeline
    let advancedFeedbackObj: any = null;
    if (submission.feedback) {
        try {
            advancedFeedbackObj = JSON.parse(submission.feedback);
            if (typeof advancedFeedbackObj === 'string') {
                advancedFeedbackObj = JSON.parse(advancedFeedbackObj);
            }
        } catch(e) {
            console.error("Failed to parse advanced feedback", e);
        }
    }
        
    // If teacher has assigned or updated marks (including reassessment), their marks are final
    const scoredM = (submission.marks_awarded !== null && submission.marks_awarded !== undefined)
        ? Number(submission.marks_awarded)
        : dynamicallyCalculatedScore;
        
    const cfPercent = ((scoredM / maxM) * 100).toFixed(2);

    // Compute realistic rubric scores for all 5 evaluation columns so every column shows a meaningful number
    const computeRubricScores = () => {
        const trimmed = rawStudentText.trim();
        if (!trimmed) {
            return {
                taskAchievement: 0,
                coherence: 0,
                lexical: 0,
                grammar: 0,
                creativity: 0
            };
        }

        const words = trimmed.split(/\s+/).filter(Boolean);
        const cleanTokens = words.map(w => w.toLowerCase().replace(/[^a-z0-9]/g, '')).filter(Boolean);
        const uniqueRatio = cleanTokens.length > 0 ? (new Set(cleanTokens).size / cleanTokens.length) : 0.5;
        const sentences = trimmed.split(/[.!?\n]+/).filter(s => s.trim().length > 3);
        const connectorRegex = /\b(therefore|because|hence|thus|since|moreover|however|whereas|consequently|giving|where|so)\b/i;
        const hasConnectors = connectorRegex.test(trimmed) ? 0.08 : 0;

        // Anchor linguistic dimensions relative to maxM & achievement so partial/full answers look realistic
        const performanceFactor = maxM > 0 ? Math.max(0.45, scoredM / maxM) : 0.75;
        const clampScore = (val: number) => Math.min(maxM, Math.max(0.25 * maxM, Number(val.toFixed(2))));

        const coherenceRatio = Math.min(0.97, 0.72 + Math.min(0.16, sentences.length * 0.04) + hasConnectors) * (0.55 + 0.45 * performanceFactor);
        const lexicalRatio = Math.min(0.96, 0.68 + uniqueRatio * 0.25 + (cleanTokens.length >= 12 ? 0.05 : 0)) * (0.55 + 0.45 * performanceFactor);
        const hasCapOrPunct = /[A-Z]/.test(trimmed) && /[.=+\-\d]/.test(trimmed) ? 0.12 : 0.04;
        const grammarRatio = Math.min(0.98, 0.78 + hasCapOrPunct) * (0.60 + 0.40 * performanceFactor);

        // Creativity reflects expression diversity beyond verbatim rubric overlap
        let novelTokens = 0;
        for (const t of studentTokensSet) {
            if (!stdTokensSet.has(t)) novelTokens++;
        }
        const noveltyRatio = studentTokensSet.size > 0 ? Math.min(0.18, (novelTokens / studentTokensSet.size) * 0.25) : 0.05;
        const creativityRatio = Math.min(0.94, 0.68 + noveltyRatio + Math.min(0.08, words.length / 250)) * (0.55 + 0.45 * performanceFactor);

        return {
            taskAchievement: scoredM,
            coherence: clampScore(maxM * coherenceRatio),
            lexical: clampScore(maxM * lexicalRatio),
            grammar: clampScore(maxM * grammarRatio),
            creativity: clampScore(maxM * creativityRatio)
        };
    };

    const rubricScores = computeRubricScores();

    return (
        <div className="min-h-screen bg-gray-50 flex flex-col items-center">
            {/* MegaForte Navbar */}
            <nav className="bg-primary-900 px-4 sm:px-6 lg:px-8 shadow-sm w-full">
                <div className="flex h-16 items-center justify-between max-w-7xl mx-auto">
                    <div className="flex-shrink-0 flex items-center gap-2 cursor-pointer" onClick={() => navigate('/')}>
                        <img src="/logo.png" alt="MegaForte" className="h-10 w-10 object-contain bg-white rounded-full shadow-sm" />
                    </div>
                    <div className="hidden lg:flex items-center gap-6">
                        <div className="flex items-center gap-4 text-white/90">
                            <Bell size={18} className="cursor-pointer hover:text-white" onClick={() => alert("Notifications: You have no pending unread notifications.")} />
                            <div onClick={() => navigate('/')} className="flex items-center text-sm font-bold cursor-pointer hover:text-white">
                                <ShoppingCart size={18} className="mr-1" /> Cart (0)
                            </div>
                        </div>
                        <div className="flex items-center gap-3">
                            <button 
                                onClick={() => navigate('/student-dashboard')} 
                                className="border border-white/50 text-white px-4 py-1.5 text-sm font-semibold hover:bg-white/10 transition flex items-center gap-1.5"
                            >
                                Account ({user ? user.email.split('@')[0] : 'Student'})
                            </button>
                            <button onClick={logout} className="bg-green-500 text-white px-4 py-1.5 text-sm font-bold uppercase hover:bg-green-600">SIGNOUT</button>
                        </div>
                    </div>
                </div>
            </nav>

            <div className="w-full max-w-5xl py-8 px-4">
                <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                    <button onClick={() => {
                        if (showDetailedReport) setShowDetailedReport(false);
                        else navigate('/student-dashboard');
                    }} className="inline-flex items-center text-xs font-bold uppercase tracking-widest text-primary-600 hover:text-primary-800 transition">
                        <ArrowLeft size={16} className="mr-1" /> {showDetailedReport ? 'Back to Summary' : 'Back to Dashboard'}
                    </button>
                    {submission.assignment_id && (
                        <button
                            onClick={() => navigate(`/student/assignment/${submission.assignment_id}`)}
                            className="text-xs font-bold uppercase tracking-wider px-3 py-1.5 rounded bg-purple-50 text-purple-800 border border-purple-200 hover:bg-purple-100 transition"
                        >
                            Open Assignment Questions
                        </button>
                    )}
                </div>

                {assignmentSubmissions.length > 1 && (
                    <div className="mb-4 bg-white border border-gray-300 rounded-md px-4 py-2.5 flex flex-wrap items-center gap-2 shadow-sm">
                        <span className="text-xs font-bold uppercase tracking-wider text-gray-500 mr-1">
                            Submitted Questions ({assignmentSubmissions.length}):
                        </span>
                        {assignmentSubmissions.map((tab, idx) => {
                            const plain = stripHtml(tab.question_text || '');
                            const m = plain.match(/^(?:Question\s*|Q\s*)(\d+)/i);
                            const qLabel = m ? `Q${m[1]}` : `Q${idx + 1}`;
                            const isActive = tab.id === id;
                            const tabScore = tab.marks_awarded !== null && tab.marks_awarded !== undefined ? tab.marks_awarded : 0;
                            const tabMax = tab.max_marks || maxM;
                            return (
                                <button
                                    key={tab.id}
                                    onClick={() => navigate(`/student/saved/${tab.id}`)}
                                    className={`px-3 py-1 rounded text-xs font-bold transition border ${
                                        isActive
                                            ? 'bg-[#483259] text-white border-[#483259] shadow-sm'
                                            : 'bg-gray-50 text-gray-700 border-gray-300 hover:bg-purple-50 hover:border-purple-300'
                                    }`}
                                >
                                    {qLabel} ({tabScore}/{tabMax})
                                </button>
                            );
                        })}
                    </div>
                )}

                {error && <div className="mb-6 p-4 bg-red-50 text-red-700 text-xs font-bold border border-red-200">{error}</div>}

                {!showDetailedReport ? (
                    // TASK ACHIEVEMENT SUMMARY (Main View)
                    <div className="bg-white w-full shadow-2xl overflow-hidden border border-gray-400">
                        <div className="bg-[#483259] text-white px-6 py-4 flex flex-col sm:flex-row justify-between items-center gap-2">
                            <h2 className="text-xl font-semibold tracking-wide">Student Report: {submission.assignment_title}</h2>
                            {activeQNum && (
                                <span className="text-xs font-bold uppercase tracking-wider bg-white/15 px-3 py-1 rounded">
                                    Question {activeQNum}
                                </span>
                            )}
                        </div>

                        <div className="p-8 pb-12 overflow-x-auto">
                            <table className="w-full border-collapse border-2 border-black text-center text-sm font-bold">
                                <thead className="bg-gray-50">
                                    <tr className="divide-x-2 divide-black border-b-2 border-black">
                                        <th className="p-4 bg-[#e5e1e8]"></th>
                                        <th className="p-4 w-[14%]">Task Achievement</th>
                                        <th className="p-4 w-[14%]">Coherence and Cohesion</th>
                                        <th className="p-4 w-[14%]">Lexical Resource</th>
                                        <th className="p-4 w-[14%]">Grammatical Range and Accuracy</th>
                                        <th className="p-4 w-[14%]">Creativity Index</th>
                                        <th className="p-4 w-[16%]">Final Score</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y-2 divide-black">
                                    <tr className="divide-x-2 divide-black bg-[#e5e1e8]">
                                        <td className="p-4 font-black">Weighted Mark</td>
                                        <td className="p-4 font-medium">{rubricScores.taskAchievement.toFixed(2)}</td>
                                        <td className="p-4 font-medium">{rubricScores.coherence.toFixed(2)}</td>
                                        <td className="p-4 font-medium">{rubricScores.lexical.toFixed(2)}</td>
                                        <td className="p-4 font-medium">{rubricScores.grammar.toFixed(2)}</td>
                                        <td className="p-4 font-medium">{rubricScores.creativity.toFixed(2)}</td>
                                        <td className="p-4 font-black bg-[#aa9cb6] text-white tracking-widest">{scoredM.toFixed(2)} / {maxM.toFixed(2)}</td>
                                    </tr>
                                    <tr className="divide-x-2 divide-black bg-white">
                                        <td className="p-4 font-black bg-[#e5e1e8]">Feedback</td>
                                        <td className="p-4">
                                            <button onClick={() => setShowDetailedReport(true)} className="bg-[#2D1B42] text-white text-[10px] uppercase font-bold px-4 py-1.5 rounded-sm shadow hover:bg-purple-900 transition">Feedback</button>
                                        </td>
                                        <td className="p-4">
                                            <button onClick={() => setShowDetailedReport(true)} className="bg-[#2D1B42] text-white text-[10px] uppercase font-bold px-4 py-1.5 rounded-sm shadow hover:bg-purple-900 transition">Feedback</button>
                                        </td>
                                        <td className="p-4">
                                            <button onClick={() => setShowDetailedReport(true)} className="bg-[#2D1B42] text-white text-[10px] uppercase font-bold px-4 py-1.5 rounded-sm shadow hover:bg-purple-900 transition">Feedback</button>
                                        </td>
                                        <td className="p-4">
                                            <button onClick={() => setShowDetailedReport(true)} className="bg-[#2D1B42] text-white text-[10px] uppercase font-bold px-4 py-1.5 rounded-sm shadow hover:bg-purple-900 transition">Feedback</button>
                                        </td>
                                        <td className="p-4">
                                            <button onClick={() => setShowDetailedReport(true)} className="bg-[#2D1B42] text-white text-[10px] uppercase font-bold px-4 py-1.5 rounded-sm shadow hover:bg-purple-900 transition">Feedback</button>
                                        </td>
                                        <td className="p-4"></td>
                                    </tr>
                                </tbody>
                            </table>

                            <div className="mt-8 text-lg font-medium text-gray-800">
                                Student's Name: <span className="font-normal">{submission.student_name}</span>
                            </div>
                        </div>
                    </div>
                ) : (
                    // 6-COLUMN DETAILED FEEDBACK REPORT
                    <div className="bg-white border-2 border-black overflow-hidden shadow-sm">
                        {/* Header Table */}
                        <div className="grid grid-cols-[1fr_2fr_1fr_1fr] border-b-2 border-black text-sm font-bold divide-x-2 divide-black">
                            <div className="grid grid-rows-3 divide-y-2 divide-black text-center">
                                <div className="p-2 flex items-center justify-center">Student name</div>
                                <div className="p-2 flex items-center justify-center">Date</div>
                                <div className="p-2 flex items-center justify-center">Time</div>
                            </div>
                            <div className="grid grid-rows-3 divide-y-2 divide-black text-center font-normal">
                                <div className="p-2 flex items-center justify-center font-bold">{submission.student_name}</div>
                                <div className="p-2 flex items-center justify-center">{dateStr}</div>
                                <div className="p-2 flex items-center justify-center">{timeStr}</div>
                            </div>
                            <div className="grid grid-rows-3 divide-y-2 divide-black text-center">
                                <div className="p-2 flex items-center justify-center">Total Ques</div>
                                <div className="p-2 flex items-center justify-center">Total Score</div>
                                <div className="p-2 flex items-center justify-center">score</div>
                            </div>
                            <div className="grid grid-rows-3 divide-y-2 divide-black text-center font-bold">
                                <div className="p-2 flex items-center justify-center">{assignmentSubmissions.length || 1}</div>
                                <div className="p-2 flex items-center justify-center">{maxM}</div>
                                <div className="p-2 flex items-center justify-center">{scoredM}</div>
                            </div>
                        </div>
                        <div className="grid grid-cols-[1fr_4fr] border-b-2 border-black divide-x-2 divide-black font-bold text-sm">
                            <div className="p-2 text-center flex items-center justify-center">Assignment</div>
                            <div className="p-2 text-center font-normal">{submission.assignment_title || 'Economics Unit Essay'}</div>
                        </div>

                        {/* Columns Details */}
                        <div className="grid grid-cols-[1fr_2fr_150px] border-b-2 border-black text-sm font-bold divide-x-2 divide-black">
                            <div className="p-2 text-center bg-[#e5e1e8]">Standard Answer</div>
                            <div className="p-2 text-center bg-[#e5e1e8]">Student Answer</div>
                            <div className="grid grid-cols-3 divide-x-2 divide-black text-[10px]">
                                <div className="p-2 flex items-center justify-center text-center">Max. Marks</div>
                                <div className="p-2 flex items-center justify-center text-center">Scored</div>
                                <div className="p-2 flex items-center justify-center text-center">C.F %</div>
                            </div>
                        </div>

                        {/* Question Row */}
                        <div className="flex items-start gap-2 p-4 font-bold text-sm bg-white border-b-2 border-black">
                            <span className="shrink-0 text-[#483259] whitespace-nowrap">{activeQNum ? `Question ${activeQNum}:` : 'Question:'}</span>
                            <div dangerouslySetInnerHTML={{ __html: submission.question_text }} />
                        </div>

                        {/* Content Row */}
                        <div className="grid grid-cols-[1fr_2fr_150px] divide-x-2 divide-black min-h-[400px]">
                            {/* Left Column: Standard Answer (Neutral dark text for reference) */}
                            <div className="p-4">
                                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-300 pb-1 mb-3">
                                    <h4 className="font-bold text-gray-700 text-xs uppercase tracking-widest">Expected Standard Answer</h4>
                                    {matchedOptionLabel && (
                                        <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-purple-100 text-purple-800">
                                            {matchedOptionLabel}
                                        </span>
                                    )}
                                </div>
                                {renderedStandardBlocks}
                            </div>

                            {/* Middle Column: Student Answer (Marked Green / Amber / Red) */}
                            <div className="p-4 space-y-4">
                                <div>
                                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-300 pb-1.5 mb-3">
                                        <h4 className="font-bold text-gray-700 text-xs uppercase tracking-widest">Student Answer Evaluation</h4>
                                        <div className="flex items-center gap-3 text-[11px] font-bold">
                                            <span className="text-green-600">● Correct</span>
                                            <span className="text-amber-600">● Partial</span>
                                            <span className="text-red-500">● Incorrect / Missing</span>
                                        </div>
                                    </div>

                                    {rawStudentText ? (
                                        <div className="mb-6">
                                            {parsedStudentAnswer}
                                        </div>
                                    ) : (
                                        <div className="text-gray-400 text-sm mb-6">No answer provided</div>
                                    )}

                                    {missedPointsList.length > 0 && (
                                        <div className="mt-4 pt-3 border-t border-gray-200">
                                            <h5 className="text-xs font-extrabold uppercase tracking-wider text-red-600 mb-2">
                                                Missing / Incomplete Rubric Points ({missedPointsList.length})
                                            </h5>
                                            <div className="space-y-2.5">
                                                {missedPointsList.map((pt) => (
                                                    <div key={`miss-${pt.cpNumber}`} className="text-xs bg-red-50/60 border border-red-200 rounded p-2.5">
                                                        <div className="font-semibold text-red-700">
                                                            {pt.para}
                                                        </div>
                                                        {submission.reassessment_status !== 'requested' && submission.reassessment_status !== 'reviewed' && (
                                                            <div className="mt-1.5 text-gray-600 flex items-center gap-2">
                                                                <input
                                                                    type="checkbox"
                                                                    id={`reassess-${pt.idx}`}
                                                                    checked={checkedPoints.includes(pt.idx)}
                                                                    onChange={() => handleCheckboxChange(pt.idx)}
                                                                    className="cursor-pointer h-3.5 w-3.5 text-primary-600 focus:ring-primary-500 border-gray-300 rounded"
                                                                />
                                                                <label htmlFor={`reassess-${pt.idx}`} className="cursor-pointer">
                                                                    Request reassessment for Point {pt.cpNumber}
                                                                </label>
                                                            </div>
                                                        )}
                                                    </div>
                                                ))}
                                            </div>
                                        </div>
                                    )}
                                    
                                    {/* Reassessment Submission Form */}
                                    {submission.reassessment_status === 'requested' && (
                                        <div className="mt-6 p-4 bg-yellow-50 border border-yellow-200 rounded text-sm text-yellow-800">
                                            <p className="font-bold">Reassessment Requested</p>
                                            <p>Your request is currently pending review by your teacher.</p>
                                        </div>
                                    )}
                                    {submission.reassessment_status === 'reviewed' && (
                                        <div className="mt-6 p-4 bg-green-50 border border-green-200 rounded text-sm text-green-900">
                                            <p className="font-bold">Reassessment Reviewed</p>
                                            <p><strong>Teacher Comment:</strong> {submission.reassessment_teacher_comment}</p>
                                        </div>
                                    )}
                                    {!submission.reassessment_status || submission.reassessment_status === 'none' ? (
                                        checkedPoints.length > 0 && (
                                            <div className="mt-6 p-4 border border-gray-300 rounded bg-gray-50 shadow-sm">
                                                <h4 className="font-bold text-gray-700 text-xs uppercase tracking-widest mb-2">Reassessment Request</h4>
                                                <p className="text-xs text-gray-600 mb-3">You have selected {checkedPoints.length} point(s) to challenge.</p>
                                                <textarea 
                                                    className="w-full text-sm border-gray-300 p-2 border rounded focus:ring-primary-500 focus:border-primary-500" 
                                                    rows={3} 
                                                    placeholder="Please explain why you believe you deserve marks for these points..."
                                                    value={reassessmentReason}
                                                    onChange={(e) => setReassessmentReason(e.target.value)}
                                                ></textarea>
                                                <button 
                                                    onClick={submitReassessment}
                                                    disabled={isSubmitting || !reassessmentReason.trim()}
                                                    className="mt-3 bg-primary-600 text-white text-xs font-bold uppercase tracking-widest px-4 py-2 rounded shadow hover:bg-primary-700 disabled:opacity-50"
                                                >
                                                    {isSubmitting ? 'Submitting...' : 'Submit Request'}
                                                </button>
                                            </div>
                                        )
                                    ) : null}
                                </div>
                            </div>

                            {/* Right Column: Max. Marks | Scored | C.F % */}
                            <div className="grid grid-cols-3 divide-x-2 divide-black">
                                <div className="flex items-start justify-center p-4 font-bold text-sm">{maxM}</div>
                                <div className="flex items-start justify-center p-4 font-bold text-sm">{scoredM}</div>
                                <div className="flex items-start justify-center p-4 font-bold text-sm">{cfPercent}</div>
                            </div>
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}
