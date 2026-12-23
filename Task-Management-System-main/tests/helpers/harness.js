'use strict';

/**
 * Phase 11 test harness.
 *
 * Every test file runs in its own Node process (node --test), bootstraps a
 * throwaway SQLite database from the real migrations and reference seed, and
 * starts the real Express app on an ephemeral loopback port. No production
 * database, upload directory, .env credential or external AI provider is used.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');

const ROOT = path.resolve(__dirname, '..', '..');
const TEST_PASSWORD = 'TestPass!2345';

let active = false;

function applyMigrations(conn) {
  const dir = path.join(ROOT, 'backend', 'database', 'migrations');
  conn.exec(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       name TEXT NOT NULL,
       applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
     )`
  );
  conn.exec(
    'CREATE UNIQUE INDEX IF NOT EXISTS uq_schema_migrations_name ON schema_migrations (name)'
  );
  const files = fs.readdirSync(dir).filter((name) => name.endsWith('.sql')).sort();
  const insert = conn.prepare('INSERT INTO schema_migrations (name) VALUES (?)');

  for (const file of files) {
    const sql = fs.readFileSync(path.join(dir, file), 'utf8');
    conn.exec('PRAGMA foreign_keys = OFF');
    conn.exec('BEGIN IMMEDIATE');
    try {
      conn.exec(sql);
      const violations = conn.prepare('PRAGMA foreign_key_check').all();
      if (violations.length) {
        throw new Error(`foreign key check failed after ${file}`);
      }
      insert.run(file);
      conn.exec('COMMIT');
    } catch (error) {
      try { conn.exec('ROLLBACK'); } catch (_) { /* ignore */ }
      throw error;
    } finally {
      conn.exec('PRAGMA foreign_keys = ON');
    }
  }
}

/**
 * @param {{ env?: Record<string,string>, seedUsers?: boolean }} [options]
 */
async function createHarness(options = {}) {
  if (active) throw new Error('Only one harness can be active per test process');
  active = true;

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taskflow-test-'));
  const dbFile = path.join(tempDir, 'test.sqlite');
  const uploadDir = path.join(tempDir, 'uploads');
  fs.mkdirSync(uploadDir, { recursive: true });

  // Reserve the real loopback address first so APP_URL matches the browser's
  // Origin header (including the ephemeral port). Same-origin CORS uses that
  // exact origin when CORS_ORIGINS is empty.
  const server = http.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  const origin = `http://127.0.0.1:${port}`;
  const baseUrl = `${origin}/api/v1`;

  const env = {
    NODE_ENV: 'test',
    DB_FILE: dbFile,
    JWT_SECRET: crypto.randomBytes(48).toString('hex'),
    JOBS_ENABLED: 'false',
    EMAIL_ENABLED: 'false',
    AI_ENABLED: 'false',
    AI_API_KEY: '',
    UPLOAD_DIR: uploadDir,
    APP_URL: origin,
    LOG_LEVEL: 'error',
    LOG_PRETTY: 'false',
    RATE_LIMIT_MAX: '100000',
    AUTH_RATE_LIMIT_MAX: '10000',
    ...(options.env || {}),
  };
  Object.assign(process.env, env);

  const config = require(path.join(ROOT, 'backend', 'config'));
  config.assertValid();
  const db = require(path.join(ROOT, 'backend', 'config', 'database'));
  const conn = db.open();
  applyMigrations(conn);
  conn.exec(
    fs.readFileSync(
      path.join(ROOT, 'backend', 'database', 'seeds', '001_reference_data.sql'),
      'utf8'
    )
  );

  const users = {};
  if (options.seedUsers !== false) {
    const hash = bcrypt.hashSync(TEST_PASSWORD, 4);
    const rows = [
      ['admin', 'Test Admin', 'admin@test.local', 'system_admin', 40],
      ['manager', 'Test Org Manager', 'manager@test.local', 'organization_manager', 40],
      ['pm', 'Test Project Manager', 'pm@test.local', 'project_manager', 40],
      ['lead', 'Test Team Leader', 'lead@test.local', 'team_leader', 40],
      ['employee', 'Test Employee', 'employee@test.local', 'employee', 40],
      ['employee2', 'Test Employee Two', 'employee2@test.local', 'employee', 40],
      ['viewer', 'Test Viewer', 'viewer@test.local', 'viewer', 40],
    ];
    for (const [key, name, email, role, capacity] of rows) {
      const result = conn
        .prepare(
          `INSERT INTO users
             (name, email, password_hash, role, is_active, job_title, capacity_hours_per_week)
           VALUES (?, ?, ?, ?, 1, ?, ?)`
        )
        .run(name, email, hash, role, role.replace(/_/g, ' '), capacity);
      users[key] = {
        id: Number(result.lastInsertRowid),
        key,
        name,
        email,
        role,
        password: TEST_PASSWORD,
      };
    }
  }

  const createApp = require(path.join(ROOT, 'backend', 'app'));
  const app = createApp();
  server.on('request', app);

  let projectSequence = 0;
  const uniqueCode = (prefix = 'TST') => {
    projectSequence += 1;
    return `${prefix}${Date.now().toString(36).slice(-5)}${projectSequence}`.toUpperCase().slice(0, 30);
  };

  /**
   * Call the canonical /api/v1 API. Returns raw status, headers and parsed body.
   */
  async function raw(method, urlPath, { token, body, headers = {}, form } = {}) {
    const requestHeaders = { ...headers };
    if (token) requestHeaders.Authorization = `Bearer ${token}`;
    let payload;
    if (form) {
      payload = form;
    } else if (body !== undefined) {
      requestHeaders['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const response = await fetch(baseUrl + urlPath, {
      method,
      headers: requestHeaders,
      body: payload,
    });
    const text = await response.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch (_) { parsed = null; }
    return { status: response.status, headers: response.headers, body: parsed, text };
  }

  /** Convenience API call that throws with useful context on transport errors. */
  async function api(method, urlPath, opts = {}) {
    return raw(method, urlPath, opts);
  }

  async function login(email, password = TEST_PASSWORD) {
    const result = await api('POST', '/auth/login', { body: { email, password } });
    if (result.status !== 200) {
      throw new Error(`Login failed for ${email}: ${result.status} ${result.text.slice(0, 200)}`);
    }
    return { token: result.body.data.token, user: result.body.data.user };
  }

  async function loginKey(key) {
    return login(users[key].email, users[key].password);
  }

  async function createProject(token, fields = {}) {
    const body = {
      name: fields.name || `Test Project ${uniqueCode()}`,
      code: fields.code || uniqueCode(),
      description: fields.description || 'Test fixture project',
      manager_id: fields.manager_id || users.pm.id,
      status: fields.status || 'active',
      priority: fields.priority || 'high',
      start_date: fields.start_date || '2026-01-01',
      end_date: fields.end_date || '2026-12-31',
      ...(fields.memberIds ? { memberIds: fields.memberIds } : {}),
    };
    const result = await api('POST', '/projects', { token, body });
    if (![200, 201].includes(result.status)) {
      throw new Error(`Create project failed: ${result.status} ${result.text.slice(0, 300)}`);
    }
    return result.body.data;
  }

  async function createTask(token, fields = {}) {
    const body = {
      title: fields.title || `Task ${uniqueCode('TK')}`,
      description: fields.description || 'Task fixture',
      priority: fields.priority || 'medium',
      status: fields.status || 'todo',
      ...fields,
    };
    const result = await api('POST', '/tasks', { token, body });
    if (![200, 201].includes(result.status)) {
      throw new Error(`Create task failed: ${result.status} ${result.text.slice(0, 300)}`);
    }
    return result.body.data;
  }

  async function close() {
    active = false;
    await new Promise((resolve) => server.close(resolve));
    await db.close().catch(() => {});
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch (_) { /* temp cleanup is best effort on Windows */ }
  }

  return {
    root: ROOT,
    tempDir,
    dbFile,
    uploadDir,
    config,
    db,
    conn,
    app,
    server,
    origin,
    baseUrl,
    port,
    users,
    TEST_PASSWORD,
    api,
    raw,
    login,
    loginKey,
    createProject,
    createTask,
    uniqueCode,
    close,
  };
}

module.exports = { createHarness, TEST_PASSWORD };
