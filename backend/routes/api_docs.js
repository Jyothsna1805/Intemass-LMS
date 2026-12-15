const express = require('express');
const router = express.Router();

const openApiSpec = {
    openapi: '3.0.3',
    info: {
        title: 'Intemass Cloud API Gateway',
        version: '1.0.0',
        description:
            'Official B2B Cloud API for Schools and Institutional Customers. No school or external customer has direct access to Intemass internals or databases — all student rosters, handwritten OCR grading, diagram extraction, and school reports are accessed exclusively through these API-key authenticated, strictly tenant-isolated endpoints.'
    },
    servers: [
        { url: '/', description: 'Current Intemass Cloud Gateway Host' }
    ],
    components: {
        securitySchemes: {
            ApiKeyAuth: {
                type: 'apiKey',
                in: 'header',
                name: 'X-API-Key',
                description: 'School tenant API key issued by Intemass Master Admin (e.g. intm_live_...)'
            }
        }
    },
    security: [{ ApiKeyAuth: [] }],
    paths: {
        '/api/v1/health': {
            get: {
                tags: ['Cloud Gateway'],
                summary: 'Cloud Gateway & Storage Health Check',
                security: [],
                responses: {
                    200: { description: 'Cloud DB, MinIO/S3 storage, and gateway status' }
                }
            }
        },
        '/api/v1/school': {
            get: {
                tags: ['School Tenant'],
                summary: 'Get Authenticated School Profile & Tenant Metrics',
                responses: {
                    200: { description: 'School metadata, tenant isolation confirmation, and counts' },
                    401: { description: 'Missing or invalid API key' }
                }
            }
        },
        '/api/v1/students': {
            get: {
                tags: ['Students'],
                summary: 'List Students for Authenticated School',
                responses: { 200: { description: 'Tenant-isolated student roster' } }
            },
            post: {
                tags: ['Students'],
                summary: 'Provision a New Student via API',
                requestBody: {
                    required: true,
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                required: ['email', 'full_name'],
                                properties: {
                                    email: { type: 'string', example: 'student99@school.edu' },
                                    full_name: { type: 'string', example: 'Priya Nair' },
                                    roll_number: { type: 'string', example: 'MF-099' },
                                    class_name: { type: 'string', example: 'Engineering Cohort A' }
                                }
                            }
                        }
                    }
                },
                responses: { 201: { description: 'Student provisioned in school tenant' } }
            }
        },
        '/api/v1/students/identify': {
            post: {
                tags: ['Students'],
                summary: 'Identify Student in School Tenant (for Option 2 Exam Portal)',
                requestBody: {
                    required: true,
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                properties: {
                                    email: { type: 'string', example: '1@intemass.com' },
                                    roll_number: { type: 'string', example: '001' }
                                }
                            }
                        }
                    }
                },
                responses: {
                    200: { description: 'Verified student object scoped to school tenant' },
                    404: { description: 'Student not found in school tenant' }
                }
            }
        },
        '/api/v1/assignments': {
            get: {
                tags: ['Assignments'],
                summary: 'List Assignments for Authenticated School',
                responses: { 200: { description: 'List of school assignments' } }
            },
            post: {
                tags: ['Assignments'],
                summary: 'Create Assignment & Questions via API',
                requestBody: {
                    required: true,
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                required: ['title'],
                                properties: {
                                    title: { type: 'string', example: 'Midterm Physics Evaluation' },
                                    subject: { type: 'string', example: 'Physics' },
                                    instructions: { type: 'string', example: 'Answer all questions clearly.' },
                                    questions: {
                                        type: 'array',
                                        items: {
                                            type: 'object',
                                            properties: {
                                                question_text: { type: 'string' },
                                                standard_answer: { type: 'string' },
                                                max_marks: { type: 'integer', example: 10 },
                                                type: { type: 'string', example: 'essay' }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                },
                responses: { 201: { description: 'Assignment created' } }
            }
        },
        '/api/v1/assignments/{id}': {
            get: {
                tags: ['Assignments'],
                summary: 'Get Assignment & Exam Questions (Excludes Standard Answers)',
                parameters: [
                    { name: 'id', in: 'path', required: true, schema: { type: 'string' } }
                ],
                responses: {
                    200: { description: 'Assignment metadata and ordered exam questions' },
                    404: { description: 'Assignment not found in school tenant' }
                }
            }
        },
        '/api/v1/evaluate': {
            post: {
                tags: ['AI Evaluation & OCR'],
                summary: 'Evaluate Student Answer (Text or Handwritten Scan)',
                description: 'Runs Intemass AI/NLP grading and optional handwritten OCR + OpenCV diagram extraction with Cloud S3/MinIO archival.',
                requestBody: {
                    required: true,
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                required: ['student_answer', 'model_answer'],
                                properties: {
                                    student_answer: { type: 'string', example: 'Photosynthesis converts light energy into chemical energy using chlorophyll in plants.' },
                                    model_answer: { type: 'string', example: 'Photosynthesis is the process by which green plants transform light energy into chemical energy.' },
                                    max_marks: { type: 'number', example: 10 },
                                    question_type: { type: 'string', enum: ['essay', 'short_answer', 'mcq'], example: 'essay' }
                                }
                            }
                        },
                        'multipart/form-data': {
                            schema: {
                                type: 'object',
                                properties: {
                                    file: { type: 'string', format: 'binary', description: 'Scanned handwritten student sheet (PNG/JPG)' },
                                    model_answer: { type: 'string' },
                                    max_marks: { type: 'number' },
                                    question_type: { type: 'string' }
                                }
                            }
                        }
                    }
                },
                responses: { 200: { description: 'Marks awarded, percentage, grade, keyword analysis, OCR & cloud URLs' } }
            }
        },
        '/api/v1/submissions': {
            post: {
                tags: ['Submissions'],
                summary: 'Submit & Auto-Grade Student Answer for an Assignment Question',
                requestBody: {
                    required: true,
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                required: ['student_id', 'assignment_id', 'question_id'],
                                properties: {
                                    student_id: { type: 'string' },
                                    assignment_id: { type: 'string' },
                                    question_id: { type: 'string' },
                                    answer_text: { type: 'string' }
                                }
                            }
                        }
                    }
                },
                responses: { 201: { description: 'Submission saved and graded' } }
            }
        },
        '/api/v1/reports/master': {
            get: {
                tags: ['School Reports'],
                summary: 'Whole-School Master Report (Strictly Scoped to API Key Tenant)',
                parameters: [
                    { name: 'subject', in: 'query', schema: { type: 'string' }, description: 'Optional subject filter' }
                ],
                responses: { 200: { description: 'Master ranking, school average, pass rate, and student breakdown' } }
            }
        },
        '/api/v1/reports/students/{studentId}': {
            get: {
                tags: ['School Reports'],
                summary: 'Individual Student Report Card (Strictly Scoped to API Key Tenant)',
                parameters: [
                    { name: 'studentId', in: 'path', required: true, schema: { type: 'string' } }
                ],
                responses: {
                    200: { description: 'Individual student performance summary & itemized submissions' },
                    403: { description: 'Student belongs to another school tenant' }
                }
            }
        }
    }
};

router.get('/openapi.json', (req, res) => {
    res.json(openApiSpec);
});

router.get('/docs', (req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Intemass Cloud API Documentation (v1)</title>
  <link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5.17.14/swagger-ui.css" />
  <style>
    body { margin: 0; background: #0f172a; }
    .topbar { display: none; }
    .intemass-banner {
      background: linear-gradient(90deg, #1e1b4b, #312e81, #0f172a);
      color: #fff; padding: 18px 32px; font-family: system-ui, -apple-system, sans-serif;
      border-bottom: 1px solid #4338ca; display: flex; justify-content: space-between; align-items: center;
    }
    .intemass-banner h1 { margin: 0; font-size: 20px; }
    .intemass-banner p { margin: 4px 0 0; font-size: 12px; color: #c7d2fe; }
    .badge { background: #10b981; color: #022c22; font-weight: 800; font-size: 11px; padding: 4px 10px; border-radius: 999px; }
    #swagger-ui { background: #fff; max-width: 1200px; margin: 24px auto; border-radius: 12px; padding: 16px; }
  </style>
</head>
<body>
  <div class="intemass-banner">
    <div>
      <h1>Intemass Cloud API Gateway — OpenAPI v1</h1>
      <p>API-Only External Access Architecture • Strict Multi-Tenant School Isolation • Cloud S3/MinIO + PostgreSQL</p>
    </div>
    <span class="badge">CLOUD API v1 ACTIVE</span>
  </div>
  <div id="swagger-ui"></div>
  <script src="https://unpkg.com/swagger-ui-dist@5.17.14/swagger-ui-bundle.js"></script>
  <script>
    window.onload = function () {
      SwaggerUIBundle({
        url: '/api/openapi.json',
        dom_id: '#swagger-ui',
        deepLinking: true,
        persistAuthorization: true
      });
    };
  </script>
</body>
</html>`);
});

module.exports = router;
