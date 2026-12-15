const express = require('express');
const cors = require('cors');
const path = require('path');
const dotenv = require('dotenv');
dotenv.config({ path: path.join(__dirname, '.env') });
dotenv.config({ path: path.join(__dirname, '..', '.env') });
dotenv.config();

if (!process.env.JWT_SECRET) {
    process.env.JWT_SECRET = 'super_secret_jwt_key_for_intemass';
}

const { initDb } = require('./db/database');

const app = express();

app.use(cors());
app.use(express.json());
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// Routes
const authRoutes = require('./routes/auth');
const questionRoutes = require('./routes/questions');
const assignmentRoutes = require('./routes/assignments');
const submissionRoutes = require('./routes/submissions');
const savedEssayRoutes = require('./routes/saved_essays');
const usersRoutes = require('./routes/users');
const massUploaderRoutes = require('./routes/mass_uploader');
const reportsRoutes = require('./routes/reports');
const massFeedbackRoutes = require('./routes/mass_feedback');
const { router: notificationsRoutes } = require('./routes/notifications');
const teacherFeedbackRoutes = require('./routes/teacher_feedback');
const storageRoutes = require('./routes/storage');
const v1ApiRoutes = require('./routes/v1_api');
const apiAdminRoutes = require('./routes/api_admin');
const apiDocsRoutes = require('./routes/api_docs');
const { initStorage } = require('./services/storageService');
const { ensureApiTables } = require('./middleware/apiKeyAuth');

// External Cloud API v1 (API-Key Authenticated, Strictly Tenant-Isolated) & OpenAPI Docs
app.use('/api/v1', v1ApiRoutes);
app.use('/api', apiDocsRoutes);
app.use('/api/admin', apiAdminRoutes);

// Strict API-Only Gateway Enforcement Mode (when API_ONLY_MODE=true in Cloud deployment)
// Blocks direct customer/school access to internal web routes; allows only /api/v1, /api/docs, /api/health, and internal admin auth
if (process.env.API_ONLY_MODE === 'true') {
    app.use((req, res, next) => {
        const p = req.path || '';
        const allowed =
            p.startsWith('/api/v1') ||
            p === '/api/docs' ||
            p === '/api/openapi.json' ||
            p === '/api/health' ||
            p.startsWith('/api/storage/files') ||
            p.startsWith('/school-portal') ||
            p.startsWith('/api/auth') ||
            p.startsWith('/api/admin');
        if (!allowed) {
            return res.status(403).json({
                error: 'API_ONLY_ACCESS_POLICY',
                message: 'Direct system/UI access is disabled in Cloud API-Only Mode. Schools and customers must integrate exclusively via /api/v1 using an issued X-API-Key.',
                docs_url: '/api/docs'
            });
        }
        next();
    });
}

app.use('/api/auth', authRoutes);
app.use('/api/questions', questionRoutes);
app.use('/api/assignments', assignmentRoutes);
app.use('/api/submissions', submissionRoutes);
app.use('/api/saved-essays', savedEssayRoutes);
app.use('/api/users', usersRoutes);
app.use('/api/mass-upload', massUploaderRoutes);
app.use('/api/reports', reportsRoutes);
app.use('/api/mass-feedback', massFeedbackRoutes);
app.use('/api/notifications', notificationsRoutes);
app.use('/api/teacher-feedback', teacherFeedbackRoutes);
app.use('/api/storage', storageRoutes);

// Optional proxy to Flask ML service running on localhost:5000
app.post('/grade', (req, res) => {
    const http = require('http');
    const postData = JSON.stringify(req.body);
    const options = {
        hostname: '127.0.0.1',
        port: 5000,
        path: '/grade',
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(postData)
        }
    };
    const pyReq = http.request(options, (pyRes) => {
        res.status(pyRes.statusCode);
        pyRes.pipe(res);
    });
    pyReq.on('error', (err) => {
        res.status(502).json({ error: 'ML Service unavailable: ' + err.message });
    });
    pyReq.write(postData);
    pyReq.end();
});

app.get('/api/health', async (req, res) => {
    try {
        const { query } = require('./db/database');
        await query('SELECT 1'); // Keeps Supabase database active (prevents auto-pause)
        res.json({ status: 'ok', message: 'INTEMASS LMS Backend is running', db: 'connected' });
    } catch (e) {
        res.json({ status: 'ok', message: 'INTEMASS LMS Backend is running', db: 'error: ' + e.message });
    }
});

// Option 2: Separated School Exam Portal (decoupled static client consuming strictly /api/v1)
app.use('/school-portal', express.static(path.join(__dirname, '..', 'school-portal')));

// Serve the compiled React application directly with no-cache on HTML to prevent stale browser caches
app.use(express.static(path.join(__dirname, '..', 'frontend', 'dist'), {
    setHeaders: (res, filePath) => {
        if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
            res.setHeader('Pragma', 'no-cache');
            res.setHeader('Expires', '0');
        }
    }
}));

// Catch-all route to allow React Router to continuously handle client-side navigating securely 
app.get('*', (req, res) => {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.sendFile(path.join(__dirname, '..', 'frontend', 'dist', 'index.html'));
});

const PORT = process.env.PORT || 3000;

const startServer = () => {
    // Start listening immediately on 0.0.0.0 so Render detects the service port instantly
    app.listen(PORT, '0.0.0.0', () => {
        console.log(`Server running on port ${PORT}`);

        // Run database initialization and seeds asynchronously in background
        (async () => {
            try {
                await initDb();
                try {
                    const { seedBitCurriculum } = require('./seed_bit_questions');
                    await seedBitCurriculum();
                } catch (seedErr) {
                    console.error('Non-critical BIT seeding warning:', seedErr);
                }
            } catch (error) {
                console.error('Database initialization warning:', error);
            }

            // Initialize External API Keys & Audit Log tables
            try {
                await ensureApiTables();
            } catch (apiErr) {
                console.warn('[ApiGateway] Table init notice:', apiErr.message);
            }

            // Initialize MinIO S3 Private Cloud Storage
            try {
                await initStorage();
            } catch (storageErr) {
                console.warn('[Storage] MinIO initialization notice:', storageErr.message);
            }
        })();
    });
};

startServer();
