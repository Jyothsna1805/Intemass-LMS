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
const { initStorage } = require('./services/storageService');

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
