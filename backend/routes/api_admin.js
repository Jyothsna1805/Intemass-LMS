const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const { query, execute } = require('../db/database');
const { authenticate, authorize } = require('../middleware/auth');
const { ensureApiTables, generateRawApiKey } = require('../middleware/apiKeyAuth');
const storageService = require('../services/storageService');

// ---------------------------------------------------------------------------
// 1. GET /api/admin/cloud-status
// Returns Cloud DB, MinIO/S3 Storage, API Gateway Mode & Usage Metrics
// ---------------------------------------------------------------------------
router.get('/cloud-status', authenticate, authorize(['master']), async (req, res) => {
    try {
        await ensureApiTables();

        let dbConnected = false;
        try {
            await query('SELECT 1');
            dbConnected = true;
        } catch (_) {}

        const keysCount = await query(`SELECT COUNT(*) as total, SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END) as active FROM api_keys`);
        const logsCount = await query(`SELECT COUNT(*) as total FROM api_audit_logs`);
        const schools = await query(`SELECT id, name, code FROM schools ORDER BY name ASC`);

        res.json({
            cloud_migration: {
                database_engine: process.env.DB_TYPE || 'sqlite',
                database_connected: dbConnected,
                database_cloud_hosted: process.env.DB_TYPE === 'postgres',
                storage: storageService.getStorageStatus(),
                api_only_mode: process.env.API_ONLY_MODE === 'true',
                external_gateway_base: '/api/v1',
                swagger_docs_url: '/api/docs'
            },
            gateway_metrics: {
                total_api_keys: Number(keysCount[0]?.total || 0),
                active_api_keys: Number(keysCount[0]?.active || 0),
                total_api_requests: Number(logsCount[0]?.total || 0)
            },
            schools
        });
    } catch (err) {
        console.error('[ApiAdmin] cloud-status error:', err);
        res.status(500).json({ error: 'Failed to load cloud status: ' + err.message });
    }
});

// ---------------------------------------------------------------------------
// 2. GET /api/admin/api-keys
// Lists all provisioned school API keys (never returns raw key hash)
// ---------------------------------------------------------------------------
router.get('/api-keys', authenticate, authorize(['master']), async (req, res) => {
    try {
        await ensureApiTables();
        const keys = await query(`
            SELECT k.id, k.school_id, k.name, k.key_prefix, k.scopes, k.rate_limit_per_min,
                   k.is_active, k.request_count, k.last_used_at, k.created_at,
                   s.name as school_name, s.code as school_code
            FROM api_keys k
            LEFT JOIN schools s ON k.school_id = s.id
            ORDER BY k.created_at DESC
        `);
        res.json(keys || []);
    } catch (err) {
        res.status(500).json({ error: 'Failed to list API keys: ' + err.message });
    }
});

// ---------------------------------------------------------------------------
// 3. POST /api/admin/api-keys
// Provision a new API key for a school tenant (returns raw key ONCE)
// ---------------------------------------------------------------------------
router.post('/api-keys', authenticate, authorize(['master']), async (req, res) => {
    try {
        await ensureApiTables();
        const { school_id, name, scopes, rate_limit_per_min } = req.body || {};

        if (!school_id || !name) {
            return res.status(400).json({ error: 'school_id and name are required.' });
        }

        const schoolRows = await query(`SELECT id, name, code FROM schools WHERE id = $1`, [school_id]);
        if (schoolRows.length === 0) {
            return res.status(404).json({ error: 'School not found.' });
        }

        const keyId = crypto.randomUUID();
        const { rawKey, keyPrefix, keyHash } = generateRawApiKey();
        const cleanScopes = Array.isArray(scopes)
            ? scopes.join(',')
            : (scopes || 'read,write,evaluate,reports');
        const rateLimit = Math.max(10, parseInt(rate_limit_per_min || 120, 10));
        const nowIso = new Date().toISOString();

        await execute(
            `INSERT INTO api_keys (id, school_id, name, key_prefix, key_hash, scopes, rate_limit_per_min, is_active, request_count, created_by, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, 1, 0, $8, $9)`,
            [keyId, school_id, name.trim(), keyPrefix, keyHash, cleanScopes, rateLimit, req.user.id, nowIso]
        );

        res.status(201).json({
            id: keyId,
            school_id,
            school_name: schoolRows[0].name,
            school_code: schoolRows[0].code,
            name: name.trim(),
            api_key: rawKey, // Displayed ONCE to Master Admin to deliver securely to school
            key_prefix: keyPrefix,
            scopes: cleanScopes,
            rate_limit_per_min: rateLimit,
            created_at: nowIso,
            warning: 'Store this API key securely. For security, it will never be shown in full again.'
        });
    } catch (err) {
        console.error('[ApiAdmin] create key error:', err);
        res.status(500).json({ error: 'Failed to create API key: ' + err.message });
    }
});

// ---------------------------------------------------------------------------
// 4. PATCH /api/admin/api-keys/:id/revoke
// Revokes a school API key immediately
// ---------------------------------------------------------------------------
router.patch('/api-keys/:id/revoke', authenticate, authorize(['master']), async (req, res) => {
    try {
        await ensureApiTables();
        await execute(`UPDATE api_keys SET is_active = 0 WHERE id = $1`, [req.params.id]);
        res.json({ message: 'API key revoked successfully.', id: req.params.id });
    } catch (err) {
        res.status(500).json({ error: 'Failed to revoke API key: ' + err.message });
    }
});

// ---------------------------------------------------------------------------
// 5. GET /api/admin/api-logs
// Returns recent API gateway audit logs across all schools
// ---------------------------------------------------------------------------
router.get('/api-logs', authenticate, authorize(['master']), async (req, res) => {
    try {
        await ensureApiTables();
        const limit = Math.min(100, Math.max(10, parseInt(req.query.limit || '50', 10)));
        const logs = await query(`
            SELECT l.id, l.method, l.endpoint, l.status_code, l.response_time_ms, l.ip_address, l.created_at,
                   s.name as school_name, s.code as school_code,
                   k.name as api_key_name, k.key_prefix
            FROM api_audit_logs l
            LEFT JOIN schools s ON l.school_id = s.id
            LEFT JOIN api_keys k ON l.api_key_id = k.id
            ORDER BY l.created_at DESC
            LIMIT ${limit}
        `);
        res.json(logs || []);
    } catch (err) {
        res.status(500).json({ error: 'Failed to fetch audit logs: ' + err.message });
    }
});

module.exports = router;
