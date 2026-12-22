'use strict';

/**
 * Security regression tests against a real isolated app + SQLite database.
 * Covers SQL injection, stored/reflected XSS handling, broken access control
 * (IDOR), privilege escalation, authentication/token weaknesses, upload
 * validation and security headers.
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const jwt = require('jsonwebtoken');
const { createHarness } = require('./helpers/harness');

let h;

const PNG_BYTES = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6300010000050001',
  'hex'
);

const isoDate = (offsetDays = 0) => {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + offsetDays);
  return date.toISOString().slice(0, 10);
};

async function uploadFile(token, taskId, filename, bytes, type = 'image/png') {
  const form = new FormData();
  form.append('file', new Blob([bytes], { type }), filename);
  const response = await fetch(`${h.baseUrl}/tasks/${taskId}/attachments`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  const text = await response.text();
  let body = null;
  try { body = JSON.parse(text); } catch (_) { body = null; }
  return { status: response.status, body, text };
}

before(async () => {
  h = await createHarness({ env: { UPLOAD_MAX_FILE_SIZE_BYTES: '2048' } });
});

after(async () => {
  await h.close();
});

test('SQL injection is neutralised in login, search, filters and path params', async () => {
  const badLogin = await h.api('POST', '/auth/login', {
    body: { email: 'pm@test.local', password: "' OR '1'='1' --" },
  });
  assert.equal(badLogin.status, 401);
  assert.ok(!badLogin.text.includes('password_hash'));

  const pm = await h.loginKey('pm');
  const viewer = await h.loginKey('viewer');
  const project = await h.createProject(pm.token);
  const percentTask = await h.createTask(pm.token, {
    title: 'Progress 100% literal marker',
    project_id: project.id,
  });
  await h.createTask(pm.token, { title: 'Another ordinary task', project_id: project.id });

  const injection = encodeURIComponent("' OR 1=1 --");
  const viewerSearch = await h.api('GET', `/tasks?search=${injection}`, { token: viewer.token });
  assert.equal(viewerSearch.status, 200);
  assert.deepEqual(viewerSearch.body.data, []);

  const pmSearch = await h.api('GET', `/tasks?search=${injection}`, { token: pm.token });
  assert.equal(pmSearch.status, 200);
  assert.equal(pmSearch.body.data.length, 0);

  // LIKE wildcards typed by a user are escaped and match literally only.
  const literalPercent = await h.api('GET', '/tasks?search=%25&limit=100', { token: pm.token });
  assert.equal(literalPercent.status, 200);
  assert.equal(literalPercent.body.data.length, 1);
  assert.equal(literalPercent.body.data[0].id, percentTask.id);

  const projectSearch = await h.api(
    'GET',
    `/projects?search=${encodeURIComponent("x%' OR 1=1 --")}`,
    { token: viewer.token }
  );
  assert.equal(projectSearch.status, 200);
  assert.deepEqual(projectSearch.body.data, []);

  const sortInjection = await h.api(
    'GET',
    `/tasks?sort=${encodeURIComponent('title; DROP TABLE tasks;--')}`,
    { token: pm.token }
  );
  assert.equal(sortInjection.status, 422);
  const tables = await h.db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='tasks'");
  assert.equal(tables.length, 1);

  const idInjection = await h.api('GET', `/tasks/${encodeURIComponent('1 OR 1=1')}`, {
    token: pm.token,
  });
  assert.equal(idInjection.status, 422);
});

test('XSS payloads stay data in JSON responses and standard security headers are present', async () => {
  const pm = await h.loginKey('pm');
  const payload = '<script>alert("xss")</script><img src=x onerror=alert(2)>';
  const project = await h.createProject(pm.token, { name: `XSS Project ${Date.now()}` });
  const task = await h.createTask(pm.token, {
    title: `Title ${payload}`,
    description: payload,
    project_id: project.id,
  });
  assert.equal(task.title, `Title ${payload}`);

  const fetched = await h.api('GET', `/tasks/${task.id}`, { token: pm.token });
  assert.equal(fetched.status, 200);
  assert.equal(fetched.body.data.description, payload);
  assert.match(fetched.headers.get('content-type') || '', /^application\/json/);
  assert.equal(fetched.headers.get('x-content-type-options'), 'nosniff');
  assert.ok(fetched.headers.get('x-frame-options'));
  assert.equal(fetched.headers.get('x-powered-by'), null);

  const missingApi = await h.api('GET', '/definitely-not-a-route', { token: pm.token });
  assert.equal(missingApi.status, 404);
  assert.equal(missingApi.body.error.code, 'ROUTE_NOT_FOUND');
  assert.ok(!missingApi.text.includes('stack'));

  const malformed = await fetch(`${h.baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{"email": "broken"',
  });
  const malformedBody = await malformed.json();
  assert.equal(malformed.status, 400);
  assert.equal(malformedBody.error.code, 'INVALID_JSON');
  assert.ok(!JSON.stringify(malformedBody).includes('SyntaxError'));

  // Default CORS is same-origin only (APP_URL), never "allow all" when the
  // CORS_ORIGINS allow-list is empty.
  const evilOrigin = await h.api('GET', '/health', { headers: { Origin: 'https://evil.example' } });
  assert.equal(evilOrigin.status, 403);
  assert.equal(evilOrigin.body.error.code, 'CORS_BLOCKED');
  assert.equal(evilOrigin.headers.get('access-control-allow-origin'), null);
  const sameOrigin = await h.api('GET', '/health', { headers: { Origin: 'http://127.0.0.1' } });
  assert.equal(sameOrigin.status, 200);
  assert.equal(sameOrigin.headers.get('access-control-allow-origin'), 'http://127.0.0.1');

  // Diagnostic/health response does not expose database internals or config secrets.
  const ready = await h.api('GET', '/health/ready');
  assert.equal(ready.status, 200);
  assert.equal(ready.body.status, 'ok');
  assert.equal(ready.body.database.status, 'ok');
  assert.ok(!ready.text.includes('JWT_SECRET'));
});

test('broken access control and IDOR are denied across projects, tasks, time, analytics and AI', async () => {
  const pm = await h.loginKey('pm');
  const employee = await h.loginKey('employee');
  const employee2 = await h.loginKey('employee2');
  const viewer = await h.loginKey('viewer');
  const admin = await h.loginKey('admin');

  const project = await h.createProject(pm.token, {
    name: 'Private Security Project',
    memberIds: [h.users.employee.id],
  });
  const task = await h.createTask(pm.token, {
    title: 'Confidential customer task',
    project_id: project.id,
    assigned_to: h.users.employee.id,
    due_date: isoDate(5),
  });

  // Non-member employee cannot read or mutate another project or task.
  assert.equal((await h.api('GET', `/projects/${project.id}`, { token: employee2.token })).status, 404);
  assert.equal((await h.api('PATCH', `/projects/${project.id}`, {
    token: employee2.token,
    body: { name: 'Hijacked project' },
  })).status, 403);
  assert.equal((await h.api('GET', `/projects/${project.id}/members`, { token: employee2.token })).status, 404);
  assert.equal((await h.api('GET', `/projects/${project.id}/milestones`, { token: employee2.token })).status, 404);
  assert.equal((await h.api('POST', `/projects/${project.id}/milestones`, {
    token: employee2.token,
    body: { name: 'Unauthorised milestone' },
  })).status, 403);
  assert.equal((await h.api('GET', `/tasks/${task.id}`, { token: employee2.token })).status, 404);
  assert.equal((await h.api('PATCH', `/tasks/${task.id}/status`, {
    token: employee2.token,
    body: { status: 'completed' },
  })).status, 403);
  assert.equal((await h.api('POST', `/tasks/${task.id}/comments`, {
    token: employee2.token,
    body: { comment_text: 'Injected comment' },
  })).status, 404);
  assert.equal((await h.api('POST', `/tasks/${task.id}/approvals`, {
    token: employee2.token,
    body: { request_note: 'Unauthorised approval' },
  })).status, 403);
  const hiddenUpload = await uploadFile(employee2.token, task.id, 'probe.png', PNG_BYTES);
  assert.equal(hiddenUpload.status, 404);

  // Project analytics for the outsider must not include the project.
  const employeeProjects = await h.api('GET', '/analytics/projects?limit=100', { token: employee2.token });
  assert.equal(employeeProjects.status, 200);
  assert.ok(!employeeProjects.body.data.some((row) => Number(row.id) === Number(project.id)));

  // Viewer (read-only role) cannot create or administer anything.
  const viewerProject = await h.api('POST', '/projects', {
    token: viewer.token,
    body: {
      name: 'Viewer attempt',
      manager_id: viewer.user.id,
      status: 'active',
      priority: 'low',
    },
  });
  assert.equal(viewerProject.status, 403);
  assert.equal((await h.api('POST', '/tasks', {
    token: viewer.token,
    body: { title: 'Viewer task attempt' },
  })).status, 403);
  assert.equal((await h.api('GET', '/users', { token: viewer.token })).status, 403);
  assert.equal((await h.api('PATCH', `/users/${viewer.user.id}`, {
    token: viewer.token,
    body: { role: 'system_admin' },
  })).status, 403);
  assert.equal((await h.api('GET', '/audit/logs', { token: viewer.token })).status, 403);
  assert.equal((await h.api('GET', '/analytics/reports/projects/export?format=csv', {
    token: viewer.token,
  })).status, 403);

  // Employee cannot escalate self or modify others, or read restricted collections.
  assert.equal((await h.api('PATCH', `/users/${employee.user.id}`, {
    token: employee.token,
    body: { role: 'system_admin' },
  })).status, 403);
  assert.equal((await h.api('PUT', `/users/${employee2.user.id}`, {
    token: employee.token,
    body: { name: 'Compromised Name' },
  })).status, 403);
  assert.equal((await h.api('POST', '/departments', {
    token: employee.token,
    body: { name: 'Unauthorised department' },
  })).status, 403);
  assert.equal((await h.api('GET', '/audit/logs', { token: employee.token })).status, 403);
  const ownAnalytics = await h.api('GET', '/analytics/employees?limit=100', { token: employee.token });
  assert.equal(ownAnalytics.status, 200);
  assert.ok(ownAnalytics.body.data.every((row) => Number(row.id) === employee.user.id));

  // Time records are owner-scoped; another employee receives 403.
  const entry = await h.api('POST', '/time/entries', {
    token: employee.token,
    body: { task_id: task.id, entry_date: isoDate(0), minutes: 45, description: 'Private work' },
  });
  assert.equal(entry.status, 201);
  assert.equal((await h.api('GET', `/time/entries/${entry.body.data.id}`, {
    token: employee2.token,
  })).status, 403);
  assert.equal((await h.api('GET', `/time/entries?user_id=${employee.user.id}`, {
    token: employee2.token,
  })).status, 403);
  assert.equal((await h.api('PUT', `/time/entries/${entry.body.data.id}`, {
    token: employee2.token,
    body: { minutes: 600 },
  })).status, 403);

  // AI review requires ai:review and rows from another requester are invisible.
  const adminProject = await h.createProject(admin.token, {
    name: 'Admin AI Security Project',
    manager_id: admin.user.id,
  });
  const generated = await h.api('POST', `/ai/projects/${adminProject.id}/tasks/generate`, {
    token: admin.token,
    body: { description: 'Admin-only confidential roadmap for security testing.' },
  });
  assert.equal(generated.status, 201);
  const planId = generated.body.data.id;

  assert.equal((await h.api('GET', `/ai/recommendations/${planId}`, { token: employee.token })).status, 404);
  const employeeList = await h.api('GET', '/ai/recommendations', { token: employee.token });
  assert.equal(employeeList.status, 200);
  assert.ok(!employeeList.body.data.some((row) => Number(row.id) === Number(planId)));
  assert.equal((await h.api('POST', `/ai/recommendations/${planId}/review`, {
    token: employee.token,
    body: { decision: 'accept' },
  })).status, 403);
  assert.equal((await h.api('POST', `/ai/projects/${adminProject.id}/tasks/generate`, {
    token: employee.token,
    body: { description: 'Employee should not generate project plans.' },
  })).status, 403);
});

test('file upload validation rejects spoofed types, oversized files and traversal names', async () => {
  const pm = await h.loginKey('pm');
  const employee = await h.loginKey('employee');
  const project = await h.createProject(pm.token, { memberIds: [h.users.employee.id] });
  const task = await h.createTask(pm.token, {
    title: 'Upload security task',
    project_id: project.id,
    assigned_to: h.users.employee.id,
  });

  const html = await uploadFile(employee.token, task.id, 'attack.html', Buffer.from('<script>alert(1)</script>'), 'text/html');
  assert.equal(html.status, 415);
  assert.equal(html.body.error.code, 'UNSUPPORTED_FILE_TYPE');

  const spoofedPng = await uploadFile(employee.token, task.id, 'attack.png', Buffer.from('<html><script>alert(1)</script></html>'), 'image/png');
  assert.equal(spoofedPng.status, 415);
  assert.equal(spoofedPng.body.error.code, 'FILE_CONTENT_MISMATCH');

  const htmlAsTxt = await uploadFile(employee.token, task.id, 'notes.txt', Buffer.from([0x3c, 0x73, 0x63, 0x72, 0x69, 0x70, 0x74]), 'text/plain');
  assert.equal(htmlAsTxt.status, 201, 'plain UTF-8 text is allowed but served as an attachment');
  const txtPath = path.join(h.uploadDir, path.basename(htmlAsTxt.body.data.filePath));
  const txtDownload = await fetch(`${h.origin}/${htmlAsTxt.body.data.filePath}`);
  assert.match(txtDownload.headers.get('content-disposition') || '', /^attachment;/);
  assert.equal(txtDownload.headers.get('x-content-type-options'), 'nosniff');
  assert.match(txtDownload.headers.get('content-type') || '', /^text\/plain/);
  await h.api('DELETE', `/tasks/${task.id}/attachments/${htmlAsTxt.body.data.id}`, { token: pm.token });
  assert.ok(!fs.existsSync(txtPath));

  const oversized = Buffer.alloc(3000, 0x61);
  const tooLarge = await uploadFile(employee.token, task.id, 'large.txt', oversized, 'text/plain');
  assert.equal(tooLarge.status, 413);
  assert.equal(tooLarge.body.error.code, 'FILE_TOO_LARGE');

  const traversal = await uploadFile(employee.token, task.id, '..\\..\\evil.png', PNG_BYTES);
  assert.equal(traversal.status, 201);
  const attachment = traversal.body.data;
  assert.match(attachment.filePath, /^uploads\/[0-9a-f-]{36}\.png$/);
  assert.ok(!attachment.fileName.includes('..'));
  assert.ok(!attachment.fileName.includes('\\'));
  assert.ok(!attachment.filePath.includes('..'));
  const stored = path.join(h.uploadDir, path.basename(attachment.filePath));
  assert.ok(stored.startsWith(h.uploadDir));
  assert.ok(fs.existsSync(stored));
});

test('authentication and token handling: forged, expired, wrong-role and deactivated tokens are rejected', async () => {
  const viewer = await h.loginKey('viewer');
  const admin = await h.loginKey('admin');

  assert.equal((await h.api('GET', '/auth/profile')).status, 401);
  assert.equal((await h.api('GET', '/auth/profile', { headers: { Authorization: 'Bearer not-a-jwt' } })).status, 401);

  const session = await h.db.queryOne(
    `SELECT token_id FROM user_sessions
      WHERE user_id = ? AND revoked_at IS NULL
      ORDER BY id DESC LIMIT 1`,
    [h.users.viewer.id]
  );
  assert.ok(session?.token_id);

  const claims = {
    sub: String(h.users.viewer.id),
    role: 'system_admin',
    name: h.users.viewer.name,
    jti: session.token_id,
  };

  // Valid signature, valid live session, but attacker-claimed admin role:
  // the middleware must reload the role from the database.
  const roleInjected = jwt.sign(claims, h.config.auth.jwtSecret, {
    algorithm: 'HS256',
    expiresIn: '5m',
    issuer: h.config.auth.jwtIssuer,
    audience: h.config.auth.jwtAudience,
  });
  const injectedProfile = await h.api('GET', '/auth/profile', { token: roleInjected });
  assert.equal(injectedProfile.status, 200);
  assert.equal(injectedProfile.body.data.role, 'viewer');
  assert.equal((await h.api('GET', '/users', { token: roleInjected })).status, 403);

  // Alg-none token is rejected before any database lookup.
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ ...claims, iss: h.config.auth.jwtIssuer, aud: h.config.auth.jwtAudience, exp: Math.floor(Date.now() / 1000) + 300 })).toString('base64url');
  const noneToken = `${header}.${payload}.`;
  const noneResult = await h.api('GET', '/auth/profile', { token: noneToken });
  assert.equal(noneResult.status, 401);
  assert.equal(noneResult.body.error.code, 'TOKEN_INVALID');

  const wrongSecret = jwt.sign(claims, 'x'.repeat(64), {
    algorithm: 'HS256',
    expiresIn: '5m',
    issuer: h.config.auth.jwtIssuer,
    audience: h.config.auth.jwtAudience,
  });
  assert.equal((await h.api('GET', '/auth/profile', { token: wrongSecret })).status, 401);

  const wrongAudience = jwt.sign(claims, h.config.auth.jwtSecret, {
    algorithm: 'HS256',
    expiresIn: '5m',
    issuer: h.config.auth.jwtIssuer,
    audience: 'another-app',
  });
  assert.equal((await h.api('GET', '/auth/profile', { token: wrongAudience })).status, 401);

  const expired = jwt.sign(
    { ...claims, exp: Math.floor(Date.now() / 1000) - 60 },
    h.config.auth.jwtSecret,
    {
      algorithm: 'HS256',
      issuer: h.config.auth.jwtIssuer,
      audience: h.config.auth.jwtAudience,
    }
  );
  const expiredResult = await h.api('GET', '/auth/profile', { token: expired });
  assert.equal(expiredResult.status, 401);
  assert.equal(expiredResult.body.error.code, 'TOKEN_EXPIRED');

  // Deactivating an account invalidates its still-unexpired token immediately.
  await h.db.execute('UPDATE users SET is_active = 0 WHERE id = ?', [h.users.viewer.id]);
  try {
    const disabled = await h.api('GET', '/auth/profile', { token: viewer.token });
    assert.equal(disabled.status, 401);
    assert.equal(disabled.body.error.code, 'ACCOUNT_INACTIVE');
  } finally {
    await h.db.execute('UPDATE users SET is_active = 1 WHERE id = ?', [h.users.viewer.id]);
  }

  // Weak password and invalid reset token are rejected without stack/SQL leakage.
  const weak = await h.api('POST', '/auth/register', {
    body: { name: 'Weak Person', email: `weak.${Date.now()}@test.local`, password: 'short' },
  });
  assert.equal(weak.status, 422);
  const badReset = await h.api('POST', '/auth/reset-password', {
    body: { token: 'a'.repeat(64), password: 'ValidPass!2345' },
  });
  assert.ok([400, 401, 404].includes(badReset.status));
  assert.ok(!badReset.text.includes('sqlite'));

  assert.ok(admin.token);
});
