const crypto = require('crypto');
const { query, execute } = require('../db/database');

// In-memory sliding-window rate limiter per API key
const rateWindowMap = new Map();

let tablesEnsured = false;

/**
 * Ensures api_keys and api_audit_logs tables exist on both PostgreSQL and SQLite.
 */
async function ensureApiTables() {
    if (tablesEnsured) return;
    try {
        await execute(`
            CREATE TABLE IF NOT EXISTS api_keys (
                id TEXT PRIMARY KEY,
                school_id TEXT NOT NULL,
                name TEXT NOT NULL,
                key_prefix TEXT NOT NULL,
                key_hash TEXT UNIQUE NOT NULL,
                scopes TEXT DEFAULT 'read,write,evaluate,reports',
                rate_limit_per_min INTEGER DEFAULT 120,
                is_active INTEGER DEFAULT 1,
                request_count INTEGER DEFAULT 0,
                last_used_at TEXT,
                created_by TEXT,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP
            )
        `);
        await execute(`
            CREATE TABLE IF NOT EXISTS api_audit_logs (
                id TEXT PRIMARY KEY,
                api_key_id TEXT,
                school_id TEXT,
                method TEXT NOT NULL,
                endpoint TEXT NOT NULL,
                status_code INTEGER NOT NULL,
                response_time_ms INTEGER DEFAULT 0,
                ip_address TEXT,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP
            )
        `);
        tablesEnsured = true;
    } catch (err) {
        console.warn('[ApiKeyAuth] Table check warning:', err.message);
    }
}

/**
 * Hashes a raw API key using SHA-256 (never store raw keys in DB).
 */
function hashApiKey(rawKey) {
    return crypto.createHash('sha256').update(String(rawKey)).digest('hex');
}

/**
 * Generates a new cryptographically secure API key with prefix `intm_live_`.
 */
function generateRawApiKey() {
    const randomPart = crypto.randomBytes(24).toString('hex');
    const rawKey = `intm_live_${randomPart}`;
    const keyPrefix = rawKey.substring(0, 18) + '...';
    const keyHash = hashApiKey(rawKey);
    return { rawKey, keyPrefix, keyHash };
}

/**
 * Extracts API key from X-API-Key header, Authorization: Bearer intm_..., or ?api_key=...
 */
function extractApiKey(req) {
    const headerKey = req.headers['x-api-key'];
    if (headerKey && typeof headerKey === 'string') return headerKey.trim();

    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
        const token = authHeader.slice(7).trim();
        if (token.startsWith('intm_')) return token;
    }

    if (req.query && req.query.api_key && typeof req.query.api_key === 'string') {
        return req.query.api_key.trim();
    }

    return null;
}

/**
 * Checks per-key sliding-window rate limit.
 */
function checkRateLimit(keyId, limitPerMin) {
    const now = Date.now();
    const windowMs = 60 * 1000;
    const limit = Math.max(1, parseInt(limitPerMin || 120, 10));

    let entry = rateWindowMap.get(keyId);
    if (!entry || now >= entry.resetAt) {
        entry = { count: 0, resetAt: now + windowMs };
    }
    entry.count += 1;
    rateWindowMap.set(keyId, entry);

    return {
        allowed: entry.count <= limit,
        limit,
        remaining: Math.max(0, limit - entry.count),
        resetSeconds: Math.ceil((entry.resetAt - now) / 1000)
    };
}

/**
 * Logs every External API v1 request into api_audit_logs asynchronously.
 */
function attachAuditLogger(req, res, apiKeyRecord, startTime) {
    res.on('finish', () => {
        const durationMs = Date.now() - startTime;
        const ip = (req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').toString().split(',')[0].trim();
        const logId = crypto.randomUUID();
        const nowIso = new Date().toISOString();

        execute(
            `INSERT INTO api_audit_logs (id, api_key_id, school_id, method, endpoint, status_code, response_time_ms, ip_address, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
            [
                logId,
                apiKeyRecord ? apiKeyRecord.id : null,
                apiKeyRecord ? apiKeyRecord.school_id : null,
                req.method,
                req.originalUrl || req.url,
                res.statusCode,
                durationMs,
                ip,
                nowIso
            ]
        ).catch(err => console.warn('[ApiAudit] Log write warning:', err.message));
    });
}

/**
 * Express middleware enforcing External Cloud API Key authentication,
 * rate limiting, scope checking, and strict school-tenant isolation.
 */
function authenticateApiKey(requiredScope = null) {
    return async (req, res, next) => {
        const startTime = Date.now();
        await ensureApiTables();

        const rawKey = extractApiKey(req);
        if (!rawKey) {
            attachAuditLogger(req, res, null, startTime);
            return res.status(401).json({
                error: 'API_KEY_REQUIRED',
                message: 'Access denied. Customers and schools can only access Intemass Cloud via a valid API key. Provide header "X-API-Key: intm_live_..."'
            });
        }

        try {
            const keyHash = hashApiKey(rawKey);
            const rows = await query(
                `SELECT k.*, s.name as school_name, s.code as school_code
                 FROM api_keys k
                 LEFT JOIN schools s ON k.school_id = s.id
                 WHERE k.key_hash = $1`,
                [keyHash]
            );

            if (!rows || rows.length === 0) {
                attachAuditLogger(req, res, null, startTime);
                return res.status(401).json({
                    error: 'INVALID_API_KEY',
                    message: 'The provided API key is invalid or unrecognized.'
                });
            }

            const keyRecord = rows[0];
            attachAuditLogger(req, res, keyRecord, startTime);

            if (!keyRecord.is_active || keyRecord.is_active === 0 || keyRecord.is_active === false) {
                return res.status(403).json({
                    error: 'API_KEY_REVOKED',
                    message: 'This API key has been revoked. Contact Intemass Cloud Master Admin for a replacement key.'
                });
            }

            // Scope verification
            const scopes = (keyRecord.scopes || 'read,write,evaluate,reports')
                .split(',')
                .map(s => s.trim().toLowerCase())
                .filter(Boolean);

            if (requiredScope && !scopes.includes(requiredScope.toLowerCase()) && !scopes.includes('*')) {
                return res.status(403).json({
                    error: 'INSUFFICIENT_SCOPE',
                    message: `This API key lacks the required "${requiredScope}" scope.`,
                    granted_scopes: scopes
                });
            }

            // Per-key rate limit check
            const rl = checkRateLimit(keyRecord.id, keyRecord.rate_limit_per_min);
            res.setHeader('X-RateLimit-Limit', rl.limit);
            res.setHeader('X-RateLimit-Remaining', rl.remaining);
            res.setHeader('X-RateLimit-Reset', rl.resetSeconds);
            res.setHeader('X-Intemass-Tenant', keyRecord.school_code || keyRecord.school_id);

            if (!rl.allowed) {
                return res.status(429).json({
                    error: 'RATE_LIMIT_EXCEEDED',
                    message: `Rate limit of ${rl.limit} requests/minute exceeded. Retry after ${rl.resetSeconds} seconds.`
                });
            }

            // Attach strictly isolated tenant context to req
            req.apiTenant = {
                apiKeyId: keyRecord.id,
                apiKeyName: keyRecord.name,
                schoolId: keyRecord.school_id,
                schoolName: keyRecord.school_name || 'School Tenant',
                schoolCode: keyRecord.school_code || 'SCH',
                scopes
            };

            // Update request counter & last_used_at asynchronously
            execute(
                `UPDATE api_keys SET request_count = COALESCE(request_count, 0) + 1, last_used_at = $1 WHERE id = $2`,
                [new Date().toISOString(), keyRecord.id]
            ).catch(() => {});

            next();
        } catch (err) {
            console.error('[ApiKeyAuth] Validation error:', err);
            return res.status(500).json({ error: 'API_GATEWAY_ERROR', message: 'Failed to authenticate API key.' });
        }
    };
}

module.exports = {
    ensureApiTables,
    hashApiKey,
    generateRawApiKey,
    authenticateApiKey
};
