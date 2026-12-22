'use strict';

/**
 * Deployment / operations tests: production environment validation, online
 * SQLite backup + retention + integrity verification, and the liveness /
 * readiness monitor. All files live in throwaway temp directories.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.resolve(__dirname, '..');

function runNode(args, env = {}, timeoutMs = 30000) {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', ...args],
      {
        cwd: ROOT,
        env: { ...process.env, ...env },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, stdout, stderr, timedOut });
    });
  });
}

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function productionEnv(temp, overrides = {}) {
  const jwtSecret = crypto.randomBytes(48).toString('hex');
  const env = {
    NODE_ENV: 'production',
    PORT: '5123',
    APP_URL: 'https://tasks.example.test',
    JWT_SECRET: jwtSecret,
    DB_FILE: path.join(temp, 'env.sqlite'),
    UPLOAD_DIR: path.join(temp, 'uploads'),
    CORS_ORIGINS: '',
    EMAIL_ENABLED: 'false',
    AI_ENABLED: 'false',
    AI_PROVIDER: 'openai-compatible',
    AI_API_BASE_URL: 'https://api.openai.com/v1',
    AI_API_KEY: '',
    AI_MODEL: 'gpt-4o-mini',
    JOBS_ENABLED: 'false',
    LOG_LEVEL: 'info',
    LOG_PRETTY: 'false',
    SEED_DEMO_FORCE: 'false',
    SEED_DEMO_PASSWORD: '',
    SEED_ADMIN_PASSWORD: '',
    ...overrides,
  };
  return { env, jwtSecret };
}

test('production environment validation rejects unsafe deployments and never echoes secrets', async () => {
  const temp = tempDir('taskflow-env-');
  try {
    const valid = productionEnv(temp);
    const ok = await runNode(['scripts/check-env.js'], valid.env);
    assert.equal(ok.code, 0, `valid production env failed: ${ok.stderr}`);
    assert.match(ok.stdout, /environment OK/);
    assert.match(ok.stdout, /NODE_ENV=production/);
    assert.match(ok.stdout, /APP_URL=https:\/\/tasks\.example\.test/);
    assert.ok(!ok.stdout.includes(valid.jwtSecret), 'JWT secret is never printed');

    const httpUrl = productionEnv(temp, { APP_URL: 'http://tasks.example.test' });
    const httpResult = await runNode(['scripts/check-env.js'], httpUrl.env);
    assert.equal(httpResult.code, 1);
    assert.match(httpResult.stderr, /APP_URL must use https:\/\//);
    assert.ok(!httpResult.stderr.includes(httpUrl.jwtSecret));

    const weakSecretValue = `ChangeMe!2024${'x'.repeat(40)}`;
    const weakJwt = productionEnv(temp, { JWT_SECRET: weakSecretValue });
    const weakResult = await runNode(['scripts/check-env.js'], weakJwt.env);
    assert.equal(weakResult.code, 1);
    assert.match(weakResult.stderr, /JWT_SECRET looks like a placeholder/);
    assert.ok(!weakResult.stderr.includes(weakSecretValue));

    const wildcardCors = productionEnv(temp, { CORS_ORIGINS: '*' });
    const corsResult = await runNode(['scripts/check-env.js'], wildcardCors.env);
    assert.equal(corsResult.code, 1);
    assert.match(corsResult.stderr, /CORS_ORIGINS must not contain "\*"/);

    const httpCors = productionEnv(temp, { CORS_ORIGINS: 'http://app.example.test' });
    const httpCorsResult = await runNode(['scripts/check-env.js'], httpCors.env);
    assert.equal(httpCorsResult.code, 1);
    assert.match(httpCorsResult.stderr, /must use https:\/\/ in production/);

    const insecureAiKey = crypto.randomBytes(16).toString('hex');
    const insecureAi = productionEnv(temp, {
      AI_ENABLED: 'true',
      AI_API_BASE_URL: 'http://provider.example.test/v1',
      AI_API_KEY: insecureAiKey,
      AI_MODEL: 'mock-model',
    });
    const aiResult = await runNode(['scripts/check-env.js'], insecureAi.env);
    assert.equal(aiResult.code, 1);
    assert.match(aiResult.stderr, /AI_API_BASE_URL must use https:\/\//);
    assert.ok(!aiResult.stderr.includes(insecureAiKey), 'AI key is never echoed by validation');

    const template = fs.readFileSync(path.join(ROOT, '.env.production.example'), 'utf8');
    assert.match(template, /NODE_ENV=production/);
    assert.match(template, /^APP_URL=https:\/\//m);
    assert.match(template, /^AI_ENABLED=false$/m);
    assert.match(template, /^JOBS_ENABLED=true$/m);
    assert.match(template, /^BACKUP_KEEP=14$/m);
    assert.match(template, /JWT_SECRET=CHANGE_ME/);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('online SQLite backup captures committed WAL data, verifies integrity and applies retention', async () => {
  const temp = tempDir('taskflow-backup-');
  const dbFile = path.join(temp, 'live.sqlite');
  const backupDir = path.join(temp, 'backups');
  try {
    const migrate = await runNode(
      ['backend/database/migrate.js'],
      {
        NODE_ENV: 'test',
        DB_FILE: dbFile,
        JWT_SECRET: crypto.randomBytes(48).toString('hex'),
        UPLOAD_DIR: path.join(temp, 'uploads'),
        EMAIL_ENABLED: 'false',
        AI_ENABLED: 'false',
        JOBS_ENABLED: 'false',
        LOG_LEVEL: 'error',
      }
    );
    assert.equal(migrate.code, 0, `migrate failed: ${migrate.stderr}`);

    // Keep the writer open with a committed WAL-only row to prove this is a
    // true online snapshot rather than a raw file copy.
    const source = new DatabaseSync(dbFile);
    source.exec('PRAGMA journal_mode = WAL');
    source.exec('CREATE TABLE backup_probe (id INTEGER PRIMARY KEY, value TEXT)');
    source.prepare('INSERT INTO backup_probe (value) VALUES (?)').run('before-backup');

    const first = await runNode(
      ['scripts/backup-database.js', '--db', dbFile, '--out', backupDir, '--keep', '2']
    );
    assert.equal(first.code, 0, `backup failed: ${first.stderr}`);
    assert.match(first.stdout, /integrity ok/);
    assert.match(first.stdout, /kept 1/);

    const snapshotsAfterFirst = fs
      .readdirSync(backupDir)
      .filter((name) => /^taskflow-\d{8}T\d{9}Z\.sqlite$/.test(name));
    assert.equal(snapshotsAfterFirst.length, 1);
    const firstSnapshot = path.join(backupDir, snapshotsAfterFirst[0]);
    assert.ok(fs.statSync(firstSnapshot).size > 0);

    const copy = new DatabaseSync(firstSnapshot, { readOnly: true });
    try {
      const check = copy.prepare('PRAGMA integrity_check').all();
      assert.equal(Object.values(check[0])[0], 'ok');
      const probe = copy.prepare('SELECT value FROM backup_probe').all();
      assert.deepEqual(probe.map((row) => row.value), ['before-backup']);
      const migrations = copy.prepare('SELECT COUNT(*) AS count FROM schema_migrations').get();
      assert.ok(Number(migrations.count) >= 8);
    } finally {
      copy.close();
    }

    // Grant after the snapshot must not leak backwards into it.
    source.prepare('INSERT INTO backup_probe (value) VALUES (?)').run('after-backup');
    source.close();

    const second = await runNode(
      ['scripts/backup-database.js', '--db', dbFile, '--out', backupDir, '--keep', '2']
    );
    assert.equal(second.code, 0, second.stderr);
    const third = await runNode(
      ['scripts/backup-database.js', '--db', dbFile, '--out', backupDir, '--keep', '2']
    );
    assert.equal(third.code, 0, third.stderr);
    assert.match(third.stdout, /removed old snapshots:/);

    const retained = fs
      .readdirSync(backupDir)
      .filter((name) => name.endsWith('.sqlite'))
      .sort();
    assert.equal(retained.length, 2, 'retention keeps exactly the newest two snapshots');
    const partials = fs.readdirSync(backupDir).filter((name) => name.endsWith('.partial'));
    assert.equal(partials.length, 0);

    const newest = new DatabaseSync(path.join(backupDir, retained[retained.length - 1]), {
      readOnly: true,
    });
    try {
      const values = newest
        .prepare('SELECT value FROM backup_probe ORDER BY id')
        .all()
        .map((row) => row.value);
      assert.deepEqual(values, ['before-backup', 'after-backup']);
    } finally {
      newest.close();
    }

    const missing = await runNode([
      'scripts/backup-database.js',
      '--db',
      path.join(temp, 'does-not-exist.sqlite'),
      '--out',
      backupDir,
    ]);
    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /backup failed: database file not found/);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('health monitor reports liveness/readiness and fails closed on degraded or unreachable services', async () => {
  let mode = 'healthy';
  const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/api/v1/health') {
      res.writeHead(200).end(JSON.stringify({ status: 'ok', time: new Date().toISOString() }));
      return;
    }
    if (req.url === '/api/v1/health/ready') {
      if (mode === 'healthy') {
        res.writeHead(200).end(JSON.stringify({
          status: 'ok',
          env: 'production',
          version: '3.0.0',
          uptimeSeconds: 12,
          database: { status: 'ok', version: '3.51.2', latencyMs: 1, tables: 30, missingTables: [] },
        }));
      } else {
        res.writeHead(503).end(JSON.stringify({
          status: 'unavailable',
          env: 'production',
          version: '3.0.0',
          database: { status: 'degraded', version: '3.51.2', latencyMs: 1, tables: 29, missingTables: ['tasks'] },
        }));
      }
      return;
    }
    res.writeHead(404).end(JSON.stringify({ error: 'not found' }));
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const healthy = await runNode([
      'scripts/check-health.js',
      '--url',
      base,
      '--timeout',
      '3000',
      '--json',
    ]);
    assert.equal(healthy.code, 0, `health check failed: ${healthy.stderr} ${healthy.stdout}`);
    const report = JSON.parse(healthy.stdout);
    assert.equal(report.ok, true);
    assert.equal(report.liveness.ok, true);
    assert.equal(report.liveness.httpStatus, 200);
    assert.equal(report.readiness.ok, true);
    assert.equal(report.readiness.database.status, 'ok');
    assert.equal(report.readiness.database.tables, 30);

    mode = 'degraded';
    const degraded = await runNode([
      'scripts/check-health.js',
      '--url',
      base,
      '--timeout',
      '3000',
      '--json',
    ]);
    assert.equal(degraded.code, 1);
    const degradedReport = JSON.parse(degraded.stdout);
    assert.equal(degradedReport.ok, false);
    assert.equal(degradedReport.liveness.ok, true);
    assert.equal(degradedReport.readiness.ok, false);
    assert.equal(degradedReport.readiness.httpStatus, 503);
    assert.deepEqual(degradedReport.readiness.database.missingTables, ['tasks']);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  // Unreachable service: obtain a free port, close it, then probe it.
  const probeServer = http.createServer();
  await new Promise((resolve) => probeServer.listen(0, '127.0.0.1', resolve));
  const closedPort = probeServer.address().port;
  await new Promise((resolve) => probeServer.close(resolve));
  const unreachable = await runNode([
    'scripts/check-health.js',
    '--url',
    `http://127.0.0.1:${closedPort}`,
    '--timeout',
    '1000',
    '--json',
  ]);
  assert.equal(unreachable.code, 1);
  const downReport = JSON.parse(unreachable.stdout);
  assert.equal(downReport.ok, false);
  assert.equal(downReport.liveness.ok, false);
  assert.equal(downReport.readiness.ok, false);
  assert.ok(downReport.readiness.error);
});
