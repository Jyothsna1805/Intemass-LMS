const path = require('path');
const http = require('http');
const express = require('express');
const jwt = require('jsonwebtoken');
const dotenv = require('dotenv');
dotenv.config({ path: path.join(__dirname, '.env') });

const { initDb } = require('./db/database');
const { ensureApiTables } = require('./middleware/apiKeyAuth');

function reqJson(port, method, reqPath, headers = {}, body = null) {
    return new Promise((resolve, reject) => {
        const data = body ? JSON.stringify(body) : null;
        const req = http.request({
            hostname: '127.0.0.1',
            port,
            path: reqPath,
            method,
            headers: {
                ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}),
                ...headers
            }
        }, (res) => {
            let chunks = '';
            res.on('data', d => chunks += d);
            res.on('end', () => {
                try {
                    resolve({ status: res.statusCode, headers: res.headers, data: JSON.parse(chunks) });
                } catch {
                    resolve({ status: res.statusCode, headers: res.headers, data: chunks });
                }
            });
        });
        req.on('error', reject);
        if (data) req.write(data);
        req.end();
    });
}

async function runTests() {
    console.log('=== INTEMASS CLOUD API-ONLY GATEWAY TEST SUITE ===');
    await initDb();
    await new Promise(r => setTimeout(r, 600));
    await ensureApiTables();

    const app = express();
    app.use(express.json());
    app.use('/api/v1', require('./routes/v1_api'));
    app.use('/api/admin', require('./routes/api_admin'));
    app.use('/api', require('./routes/api_docs'));

    const server = app.listen(5098, async () => {
        const port = 5098;
        let passed = 0;
        const assert = (cond, msg) => {
            if (!cond) {
                console.error('FAIL:', msg);
                server.close();
                process.exit(1);
            }
            passed++;
            console.log('PASS:', msg);
        };

        try {
            const masterToken = jwt.sign({
                id: '0ee276a7-6a4f-42a8-bb41-fd94bb2b8dab',
                email: 'master@intemass.com',
                role: 'master',
                school_id: 'sch-mf-001'
            }, process.env.JWT_SECRET || 'super_secret_jwt_key_for_intemass');

            // 1. Public health + OpenAPI docs
            const health = await reqJson(port, 'GET', '/api/v1/health');
            assert(health.status === 200 && health.data.version === 'v1', '1. GET /api/v1/health returns Cloud Gateway status');

            const spec = await reqJson(port, 'GET', '/api/openapi.json');
            assert(spec.status === 200 && spec.data.openapi === '3.0.3', '2. GET /api/openapi.json returns OpenAPI 3.0.3 spec');

            // 2. Unauthenticated call blocked with 401
            const unauth = await reqJson(port, 'GET', '/api/v1/school');
            assert(unauth.status === 401 && unauth.data.error === 'API_KEY_REQUIRED', '3. External request without X-API-Key blocked (401)');

            // 3. Master Admin issues API key for School 1
            const createKey = await reqJson(port, 'POST', '/api/admin/api-keys', {
                Authorization: `Bearer ${masterToken}`
            }, {
                school_id: 'sch-mf-001',
                name: 'Automated Test Key MF-SG',
                rate_limit_per_min: 60
            });
            assert(createKey.status === 201 && createKey.data.api_key.startsWith('intm_live_'), '4. Master Admin issues tenant API key for School 1');
            const s1Key = createKey.data.api_key;
            const s1KeyId = createKey.data.id;

            // 4. School 1 fetches own school profile & rate limit headers
            const schoolRes = await reqJson(port, 'GET', '/api/v1/school', { 'X-API-Key': s1Key });
            assert(schoolRes.status === 200 && schoolRes.data.school.id === 'sch-mf-001' && schoolRes.headers['x-ratelimit-limit'] === '60', '5. School 1 authenticates via X-API-Key with rate limit headers');

            // 5. School 1 runs Cloud AI Evaluation API
            const evalRes = await reqJson(port, 'POST', '/api/v1/evaluate', { 'X-API-Key': s1Key }, {
                student_answer: 'Photosynthesis converts light energy into chemical energy in green plants.',
                model_answer: 'Photosynthesis is the process by which green plants transform light energy into chemical energy.',
                max_marks: 10,
                question_type: 'essay'
            });
            assert(evalRes.status === 200 && evalRes.data.evaluation.marks_awarded > 5, `6. POST /api/v1/evaluate graded answer (${evalRes.data.evaluation.marks_awarded}/10)`);

            // 6. Option 2 Exam Portal: Identify student & load assignment questions without standard_answer
            const idStu = await reqJson(port, 'POST', '/api/v1/students/identify', { 'X-API-Key': s1Key }, {
                email: '1@intemass.com'
            });
            assert(idStu.status === 200 && idStu.data.verified === true, '7. POST /api/v1/students/identify verifies School 1 student');

            const listAsg = await reqJson(port, 'GET', '/api/v1/assignments', { 'X-API-Key': s1Key });
            assert(listAsg.status === 200 && Array.isArray(listAsg.data.assignments), '8. GET /api/v1/assignments lists School 1 exams');

            if (listAsg.data.assignments.length > 0) {
                const asgId = listAsg.data.assignments[0].id;
                const examDetail = await reqJson(port, 'GET', `/api/v1/assignments/${asgId}`, { 'X-API-Key': s1Key });
                const hasHiddenAns = (examDetail.data.questions || []).some(q => q.standard_answer !== undefined);
                assert(examDetail.status === 200 && !hasHiddenAns, '9. GET /api/v1/assignments/:id loads exam questions securely (no standard_answer leaked)');
            } else {
                passed++;
                console.log('PASS: 9. GET /api/v1/assignments/:id skipped (no pre-seeded assignments)');
            }

            // 7. School 1 fetches Whole-School Master Report
            const masterRpt = await reqJson(port, 'GET', '/api/v1/reports/master', { 'X-API-Key': s1Key });
            assert(masterRpt.status === 200 && masterRpt.data.school.id === 'sch-mf-001', '10. GET /api/v1/reports/master returns School 1 report');

            // 8. Strict Tenant Isolation: School 1 key tries to access School 2 student
            const crossTenant = await reqJson(port, 'GET', '/api/v1/reports/students/stj-stu-0001', { 'X-API-Key': s1Key });
            assert(crossTenant.status === 403 && crossTenant.data.error === 'TENANT_ISOLATION_VIOLATION', '11. Cross-school student report request strictly blocked (403)');

            // 9. Revoke API Key & confirm immediate lockout
            const revokeRes = await reqJson(port, 'PATCH', `/api/admin/api-keys/${s1KeyId}/revoke`, {
                Authorization: `Bearer ${masterToken}`
            });
            assert(revokeRes.status === 200, '12. Master Admin revokes School 1 API key');

            const afterRevoke = await reqJson(port, 'GET', '/api/v1/school', { 'X-API-Key': s1Key });
            assert(afterRevoke.status === 403 && afterRevoke.data.error === 'API_KEY_REVOKED', '13. Revoked API key immediately blocked (403)');

            // 10. Audit log check
            await new Promise(r => setTimeout(r, 250));
            const logsRes = await reqJson(port, 'GET', '/api/admin/api-logs?limit=10', {
                Authorization: `Bearer ${masterToken}`
            });
            assert(logsRes.status === 200 && Array.isArray(logsRes.data) && logsRes.data.length >= 4, `14. Audit logs recorded ${logsRes.data.length} gateway calls`);

            console.log(`\nALL ${passed} CLOUD API GATEWAY TESTS PASSED!`);
        } catch (err) {
            console.error('Test error:', err);
            process.exit(1);
        } finally {
            server.close();
            process.exit(0);
        }
    });
}

runTests();
