const express = require('express');
const router = express.Router();
const path = require('path');
const storageService = require('../services/storageService');
const { authenticate, authorize } = require('../middleware/auth');

// MIME type map for streaming
const MIME_TYPES = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.pdf': 'application/pdf',
    '.txt': 'text/plain',
    '.json': 'application/json'
};

// 1. GET /api/storage/status - Check MinIO Private Cloud Storage Status
router.get('/status', (req, res) => {
    res.json(storageService.getStorageStatus());
});

// 2. GET /api/storage/files/:objectName - Serve/Stream file from MinIO with local fallback
router.get('/files/:objectName', async (req, res) => {
    const { objectName } = req.params;
    try {
        const stream = await storageService.getFileStream(objectName);
        if (!stream) {
            return res.status(404).json({ error: 'File not found in storage' });
        }

        const ext = path.extname(objectName).toLowerCase();
        const contentType = MIME_TYPES[ext] || 'application/octet-stream';

        res.setHeader('Content-Type', contentType);
        res.setHeader('Cache-Control', 'public, max-age=86400'); // Cache for 1 day
        stream.pipe(res);
    } catch (err) {
        console.error(`[StorageRoute] Error streaming file "${objectName}":`, err.message);
        res.status(500).json({ error: 'Failed to retrieve file from storage' });
    }
});

// 3. GET /api/storage/presigned/:objectName - Get presigned S3/MinIO URL
router.get('/presigned/:objectName', authenticate, async (req, res) => {
    const { objectName } = req.params;
    try {
        const url = await storageService.getPresignedUrl(objectName);
        res.json({ url });
    } catch (err) {
        res.status(500).json({ error: 'Failed to generate presigned URL' });
    }
});

// 4. POST /api/storage/sync - Trigger sync of local upload files to MinIO bucket
router.post('/sync', authenticate, authorize(['master']), async (req, res) => {
    try {
        const result = await storageService.syncLocalToMinio();
        res.json(result);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

module.exports = router;
