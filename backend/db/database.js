const sqlite3 = require('sqlite3').verbose();
const { Pool } = require('pg');
const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');

dotenv.config();

const dbType = process.env.DB_TYPE || 'sqlite';
let dbInstance = null;

const initDb = async () => {
    if (dbType === 'postgres') {
        dbInstance = new Pool(
            process.env.DATABASE_URL 
                ? { connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false }, connectionTimeoutMillis: 12000, idleTimeoutMillis: 15000, keepAlive: true }
                : {
                    user: process.env.DB_USER,
                    host: process.env.DB_HOST,
                    database: process.env.DB_NAME,
                    password: process.env.DB_PASSWORD,
                    port: process.env.DB_PORT,
                    ssl: { rejectUnauthorized: false },
                    connectionTimeoutMillis: 12000,
                    idleTimeoutMillis: 15000,
                    keepAlive: true
                }
        );
        dbInstance.on('error', (poolErr) => {
            console.warn('Postgres pool idle client warning:', poolErr.message);
        });

        // Create tables
        const schemaSql = fs.readFileSync(path.join(__dirname, 'schema.sql')).toString();
        try {
            await dbInstance.query(schemaSql);
            console.log("Postgres database initialized");
            
            // Fix: Add missing columns to questions and assignments table if they don't exist
            try {
                await dbInstance.query('ALTER TABLE questions ADD COLUMN IF NOT EXISTS subject VARCHAR(100) DEFAULT \'Uncategorized\'');
                await dbInstance.query('ALTER TABLE questions ADD COLUMN IF NOT EXISTS sub_category VARCHAR(100) DEFAULT \'General\'');
                await dbInstance.query('ALTER TABLE questions ADD COLUMN IF NOT EXISTS max_marks INTEGER DEFAULT 5');
                await dbInstance.query('ALTER TABLE questions ADD COLUMN IF NOT EXISTS mcq_options_json TEXT');
                await dbInstance.query('ALTER TABLE questions ADD COLUMN IF NOT EXISTS blank_answers_json TEXT');
                
                // Add subject / sub_category to assignments
                await dbInstance.query('ALTER TABLE assignments ADD COLUMN IF NOT EXISTS subject VARCHAR(100) DEFAULT \'General\'');
                await dbInstance.query('ALTER TABLE assignments ADD COLUMN IF NOT EXISTS sub_category VARCHAR(100) DEFAULT \'General\'');

                // Add missing columns to submissions table
                await dbInstance.query('ALTER TABLE submissions ADD COLUMN IF NOT EXISTS extracted_diagram_url VARCHAR(500)');
                await dbInstance.query('ALTER TABLE submissions ADD COLUMN IF NOT EXISTS ocr_text TEXT');
                await dbInstance.query('ALTER TABLE submissions ADD COLUMN IF NOT EXISTS topology_json TEXT');
                await dbInstance.query('ALTER TABLE submissions ADD COLUMN IF NOT EXISTS reassessment_status VARCHAR(20) DEFAULT \'none\'');
                await dbInstance.query('ALTER TABLE submissions ADD COLUMN IF NOT EXISTS reassessment_request TEXT');
                await dbInstance.query('ALTER TABLE submissions ADD COLUMN IF NOT EXISTS reassessment_teacher_comment TEXT');
                await dbInstance.query('ALTER TABLE submissions ALTER COLUMN marks_awarded TYPE DOUBLE PRECISION').catch(() => {});

                // Multi-tenant school migrations for Postgres
                await dbInstance.query(`
                    CREATE TABLE IF NOT EXISTS schools (
                        id TEXT PRIMARY KEY,
                        name VARCHAR(200) NOT NULL,
                        code VARCHAR(50) UNIQUE NOT NULL,
                        address TEXT,
                        contact_email VARCHAR(255),
                        logo_url VARCHAR(500),
                        created_at TIMESTAMP DEFAULT NOW()
                    )
                `);
                await dbInstance.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS school_id TEXT');
                await dbInstance.query('ALTER TABLE profiles ADD COLUMN IF NOT EXISTS school_id TEXT');
                await dbInstance.query('ALTER TABLE profiles ADD COLUMN IF NOT EXISTS class_name TEXT');
                await dbInstance.query('ALTER TABLE profiles ADD COLUMN IF NOT EXISTS roll_number TEXT');
                await dbInstance.query('ALTER TABLE assignments ADD COLUMN IF NOT EXISTS school_id TEXT');
                await dbInstance.query('ALTER TABLE submissions ADD COLUMN IF NOT EXISTS school_id TEXT');

                await dbInstance.query(`
                    INSERT INTO schools (id, name, code, address, contact_email) VALUES 
                    ('sch-mf-001', 'MegaForte Academy Singapore', 'MF-SG', '10 Collyer Quay, Ocean Financial Centre, Singapore 049315', 'admin@megaforte.sg'),
                    ('sch-stj-002', 'St. Jude STEM Institute', 'STJ-01', '45 Science Park Rd, The Capricorn, Singapore 117528', 'office@stjude-stem.edu')
                    ON CONFLICT (id) DO NOTHING
                `);
                await dbInstance.query("UPDATE users SET school_id = 'sch-mf-001' WHERE school_id IS NULL");
                await dbInstance.query("UPDATE profiles SET school_id = 'sch-mf-001' WHERE school_id IS NULL");
                await dbInstance.query("UPDATE assignments SET school_id = 'sch-mf-001' WHERE school_id IS NULL");
                await dbInstance.query("UPDATE submissions SET school_id = 'sch-mf-001' WHERE school_id IS NULL");
            } catch (err) {
                console.error("Error adding columns:", err);
            }
            
            // Seed default users and old assignments if they don't exist
            const res = await dbInstance.query('SELECT COUNT(*) FROM users');
            if (parseInt(res.rows[0].count) === 0) {
                const bcrypt = require('bcryptjs');
                const defaultPassword = await bcrypt.hash('password123', 10);
                
                // 1. Insert Users
                await dbInstance.query(`
                    INSERT INTO users (id, email, password_hash, role) VALUES 
                    ('f24a9b1c-b241-495c-8d7a-215ef9d1b8ef', 'teacher@intemass.com', $1, 'teacher'),
                    ('df5ee1f9-d43b-45b5-985d-ef6c4d5a02f4', 'student@intemass.com', $1, 'student'),
                    ('0ee276a7-6a4f-42a8-bb41-fd94bb2b8dab', 'master@intemass.com', $1, 'master')
                `, [defaultPassword]);
                
                // 2. Insert Profiles
                await dbInstance.query(`
                    INSERT INTO profiles (user_id, full_name, institution) VALUES 
                    ('f24a9b1c-b241-495c-8d7a-215ef9d1b8ef', 'Teacher User', 'Intemass'),
                    ('df5ee1f9-d43b-45b5-985d-ef6c4d5a02f4', 'Student User', 'Intemass'),
                    ('0ee276a7-6a4f-42a8-bb41-fd94bb2b8dab', 'Master Admin', 'Intemass')
                `);
                
                // 3. Insert Questions
                await dbInstance.query(`
                    INSERT INTO questions (id, created_by, question_text, standard_answer, type, created_at) VALUES 
                    ('5c4a6d4a-9d6f-4edc-8a3c-a3519e065243', '0ee276a7-6a4f-42a8-bb41-fd94bb2b8dab', 'Describe the process of photosynthesis.', 'Photosynthesis is the process by which green plants transform light energy into chemical energy.', 'essay', '2026-03-28 14:38:36'),
                    ('21280b98-ecd4-49a1-a50a-eaf56423afc6', '0ee276a7-6a4f-42a8-bb41-fd94bb2b8dab', 'What is the capital of France?', 'Paris', 'short_answer', '2026-03-28 14:38:36'),
                    ('4fe06705-7a43-4f8d-9e4a-019a0b7347a4', '0ee276a7-6a4f-42a8-bb41-fd94bb2b8dab', 'What is capital of India?', 'New Delhi', 'short_answer', '2026-03-28 14:46:22'),
                    ('13166cca-5091-43e5-9d59-b9118c42b89e', 'f24a9b1c-b241-495c-8d7a-215ef9d1b8ef', 'What is Economy?', 'a system of producing, distributing, and consuming goods and services, which determines how limited resources are allocated to satisfy human needs.', 'short_answer', '2026-04-25 16:19:10')
                `);

                // 4. Insert Assignments
                await dbInstance.query(`
                    INSERT INTO assignments (id, teacher_id, title, instructions, due_date, created_at) VALUES 
                    ('b302cd22-bac7-4ab5-82fc-a01175b806e3', 'f24a9b1c-b241-495c-8d7a-215ef9d1b8ef', 'Biology & Geography Basics', 'Please answer the following questions clearly.', '2026-03-29', '2026-03-28 14:38:36'),
                    ('7a155b0b-f87b-4551-af3a-e0f8f0c392d1', 'f24a9b1c-b241-495c-8d7a-215ef9d1b8ef', 'Science', '', '2026-03-30', '2026-03-28 15:44:49')
                `);

                // 5. Insert Assignment Questions
                await dbInstance.query(`
                    INSERT INTO assignment_questions (assignment_id, question_id, max_points) VALUES 
                    ('b302cd22-bac7-4ab5-82fc-a01175b806e3', '5c4a6d4a-9d6f-4edc-8a3c-a3519e065243', 10),
                    ('b302cd22-bac7-4ab5-82fc-a01175b806e3', '21280b98-ecd4-49a1-a50a-eaf56423afc6', 5),
                    ('7a155b0b-f87b-4551-af3a-e0f8f0c392d1', '5c4a6d4a-9d6f-4edc-8a3c-a3519e065243', 100)
                `);
                
            }

            // Always ensure individual student logins exist (strictly 1 to 4)
            try {
                const bcrypt = require('bcryptjs');
                const defaultPassword = await bcrypt.hash('password123', 10);
                const studentsToSeed = [
                    { id: '11111111-1111-4111-8111-111111111111', email: '1@intemass.com', name: 'Student 1 (Roll: 001)', inst: 'MegaForte Singapore' },
                    { id: '22222222-2222-4222-8222-222222222222', email: '2@intemass.com', name: 'Student 2 (Roll: 002)', inst: 'MegaForte Singapore' },
                    { id: '33333333-3333-4333-8333-333333333333', email: '3@intemass.com', name: 'Student 3 (Roll: 003)', inst: 'MegaForte Singapore' },
                    { id: '44444444-4444-4444-8444-444444444444', email: '4@intemass.com', name: 'Student 4 (Roll: 004)', inst: 'MegaForte Singapore' },
                    { id: 'df5ee1f9-d43b-45b5-985d-ef6c4d5a02f4', email: 'student@intemass.com', name: 'Student User', inst: 'MegaForte Singapore' }
                ];
                for (const stu of studentsToSeed) {
                    const uCheck = await dbInstance.query('SELECT id FROM users WHERE email = $1', [stu.email]);
                    if (uCheck.rows.length === 0) {
                        await dbInstance.query('INSERT INTO users(id, email, password_hash, role) VALUES($1, $2, $3, $4)', [stu.id, stu.email, defaultPassword, 'student']);
                        await dbInstance.query('INSERT INTO profiles(user_id, full_name, institution) VALUES($1, $2, $3)', [stu.id, stu.name, stu.inst]);
                    }
                }
                // Purge any unauthorized test accounts from DB
                await dbInstance.query("DELETE FROM users WHERE role = 'student' AND email NOT IN ('1@intemass.com', '2@intemass.com', '3@intemass.com', '4@intemass.com', 'student@intemass.com')");
            } catch (seedErr) {
                console.error("Error seeding extra student accounts in Postgres:", seedErr);
            }

        } catch (e) {
            console.error("Error initializing postgres DB:", e);
        }

    } else {
        // SQLite
        const dbFile = process.env.DB_FILE || './lms.db';
        await new Promise((resolve) => {
            dbInstance = new sqlite3.Database(dbFile, (err) => {
                if (err) {
                    console.error('Error opening database', err.message);
                    return resolve();
                }
                console.log('Connected to the SQLite database.');
                const schemaSql = fs.readFileSync(path.join(__dirname, 'schema_sqlite.sql')).toString();
                dbInstance.exec(schemaSql, (execErr) => {
                    if (execErr) {
                        console.error("Error initializing sqlite DB:", execErr);
                    } else {
                        console.log("SQLite DB initialized");
                    }

                    const bcrypt = require('bcryptjs');
                    const defaultPassword = bcrypt.hashSync('password123', 10);
                    const studentsToSeed = [
                        { id: '11111111-1111-4111-8111-111111111111', email: '1@intemass.com', name: 'Student 1 (Roll: 001)', inst: 'MegaForte Singapore', schoolId: 'sch-mf-001', roll: '001' },
                        { id: '22222222-2222-4222-8222-222222222222', email: '2@intemass.com', name: 'Student 2 (Roll: 002)', inst: 'MegaForte Singapore', schoolId: 'sch-mf-001', roll: '002' },
                        { id: '33333333-3333-4333-8333-333333333333', email: '3@intemass.com', name: 'Student 3 (Roll: 003)', inst: 'MegaForte Singapore', schoolId: 'sch-mf-001', roll: '003' },
                        { id: '44444444-4444-4444-8444-444444444444', email: '4@intemass.com', name: 'Student 4 (Roll: 004)', inst: 'MegaForte Singapore', schoolId: 'sch-mf-001', roll: '004' },
                        { id: 'df5ee1f9-d43b-45b5-985d-ef6c4d5a02f4', email: 'student@intemass.com', name: 'Student User', inst: 'MegaForte Singapore', schoolId: 'sch-mf-001', roll: '005' },
                        // St. Jude STEM Students
                        { id: 'stj-stu-0001', email: 'stj.student1@intemass.com', name: 'Alice Walker', inst: 'St. Jude STEM Institute', schoolId: 'sch-stj-002', roll: 'STJ-001' },
                        { id: 'stj-stu-0002', email: 'stj.student2@intemass.com', name: 'Bob Miller', inst: 'St. Jude STEM Institute', schoolId: 'sch-stj-002', roll: 'STJ-002' },
                        { id: 'stj-stu-0003', email: 'stj.student3@intemass.com', name: 'Charlie Evans', inst: 'St. Jude STEM Institute', schoolId: 'sch-stj-002', roll: 'STJ-003' }
                    ];

                    // Safe SQLite migrations, backfill & seed sequentially
                    dbInstance.serialize(() => {
                        dbInstance.run("ALTER TABLE questions ADD COLUMN sub_category TEXT DEFAULT 'General'", () => {});
                        dbInstance.run("ALTER TABLE questions ADD COLUMN mcq_options_json TEXT", () => {});
                        dbInstance.run("ALTER TABLE questions ADD COLUMN blank_answers_json TEXT", () => {});
                        dbInstance.run("ALTER TABLE assignments ADD COLUMN subject TEXT DEFAULT 'General'", () => {});
                        dbInstance.run("ALTER TABLE assignments ADD COLUMN sub_category TEXT DEFAULT 'General'", () => {});
                        dbInstance.run("ALTER TABLE users ADD COLUMN school_id TEXT", () => {});
                        dbInstance.run("ALTER TABLE profiles ADD COLUMN school_id TEXT", () => {});
                        dbInstance.run("ALTER TABLE profiles ADD COLUMN class_name TEXT", () => {});
                        dbInstance.run("ALTER TABLE profiles ADD COLUMN roll_number TEXT", () => {});
                        dbInstance.run("ALTER TABLE assignments ADD COLUMN school_id TEXT", () => {});
                        dbInstance.run("ALTER TABLE submissions ADD COLUMN extracted_diagram_url TEXT", () => {});
                        dbInstance.run("ALTER TABLE submissions ADD COLUMN ocr_text TEXT", () => {});
                        dbInstance.run("ALTER TABLE submissions ADD COLUMN topology_json TEXT", () => {});
                        dbInstance.run("ALTER TABLE submissions ADD COLUMN reassessment_status TEXT DEFAULT 'none'", () => {});
                        dbInstance.run("ALTER TABLE submissions ADD COLUMN reassessment_request TEXT", () => {});
                        dbInstance.run("ALTER TABLE submissions ADD COLUMN reassessment_teacher_comment TEXT", () => {});
                        dbInstance.run("ALTER TABLE submissions ADD COLUMN school_id TEXT", () => {});

                        dbInstance.run(
                            "INSERT OR IGNORE INTO schools(id, name, code, address, contact_email) VALUES ('sch-mf-001', 'MegaForte Academy Singapore', 'MF-SG', '10 Collyer Quay, Ocean Financial Centre, Singapore 049315', 'admin@megaforte.sg')",
                            () => {}
                        );
                        dbInstance.run(
                            "INSERT OR IGNORE INTO schools(id, name, code, address, contact_email) VALUES ('sch-stj-002', 'St. Jude STEM Institute', 'STJ-01', '45 Science Park Rd, The Capricorn, Singapore 117528', 'office@stjude-stem.edu')",
                            () => {}
                        );
                        dbInstance.run("UPDATE users SET school_id = 'sch-mf-001' WHERE school_id IS NULL", () => {});
                        dbInstance.run("UPDATE profiles SET school_id = 'sch-mf-001' WHERE school_id IS NULL", () => {});
                        dbInstance.run("UPDATE assignments SET school_id = 'sch-mf-001' WHERE school_id IS NULL", () => {});
                        dbInstance.run("UPDATE submissions SET school_id = 'sch-mf-001' WHERE school_id IS NULL", () => {});

                        for (const stu of studentsToSeed) {
                            dbInstance.run(
                                'INSERT OR IGNORE INTO users(id, email, password_hash, role, school_id) VALUES(?, ?, ?, ?, ?)',
                                [stu.id, stu.email, defaultPassword, 'student', stu.schoolId],
                                () => {}
                            );
                            dbInstance.run(
                                'INSERT OR IGNORE INTO profiles(user_id, full_name, institution, school_id, roll_number) VALUES(?, ?, ?, ?, ?)',
                                [stu.id, stu.name, stu.inst, stu.schoolId, stu.roll],
                                () => {}
                            );
                        }

                        // Resolve Promise once all queued serialized operations finish
                        dbInstance.get('SELECT 1', () => {
                            resolve();
                        });
                    });
                });
            });
        });
    }
};

const formatSqliteSql = (sql) => {
    if (!sql || typeof sql !== 'string') return sql;
    return sql.replace(/\$([0-9]+)/g, '?');
};

const isTransientPgError = (err) => {
    const msg = (err && err.message) ? err.message : '';
    return /Connection terminated|ECONNRESET|ETIMEDOUT|Client has encountered a connection error|terminating connection/i.test(msg);
};

const query = async (text, params) => {
    if (dbType === 'postgres') {
        try {
            const res = await dbInstance.query(text, params);
            return res.rows;
        } catch (err) {
            if (isTransientPgError(err)) {
                const res = await dbInstance.query(text, params);
                return res.rows;
            }
            throw err;
        }
    } else {
        const sqliteSql = formatSqliteSql(text);
        return new Promise((resolve, reject) => {
            dbInstance.all(sqliteSql, params, (err, rows) => {
                if (err) {
                    reject(err);
                } else {
                    resolve(rows);
                }
            });
        });
    }
};

const execute = async (text, params) => {
    if (dbType === 'postgres') {
        try {
            const res = await dbInstance.query(text, params);
            return res;
        } catch (err) {
            if (isTransientPgError(err)) {
                const res = await dbInstance.query(text, params);
                return res;
            }
            throw err;
        }
    } else {
        const sqliteSql = formatSqliteSql(text);
        return new Promise((resolve, reject) => {
            dbInstance.run(sqliteSql, params, function (err) {
                if (err) {
                    reject(err);
                } else {
                    resolve({ lastID: this.lastID, changes: this.changes });
                }
            });
        });
    }
}

module.exports = {
    initDb,
    query,
    execute
};
