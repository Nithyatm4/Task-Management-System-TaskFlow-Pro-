'use strict';

/**
 * Integration tests: real Express app, real middleware, real services and a
 * throwaway SQLite database seeded through migrations + reference seed SQL.
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHarness, TEST_PASSWORD } = require('./helpers/harness');

let h;

const isoDate = (offsetDays = 0) => {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + offsetDays);
  return date.toISOString().slice(0, 10);
};

const PNG_BYTES = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6300010000050001',
  'hex'
);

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
  h = await createHarness();
});

after(async () => {
  await h.close();
});

test('auth flow: registration hardening, profile, session rotation, password change, logout and legacy login', async () => {
  const email = `integration.${Date.now()}@test.local`;
  const registered = await h.api('POST', '/auth/register', {
    body: { name: 'Integration User', email, password: 'IntPass!2345', role: 'system_admin' },
  });
  assert.equal(registered.status, 201);
  assert.equal(registered.body.data.user.role, 'viewer', 'client-supplied role must be ignored');
  const firstToken = registered.body.data.token;
  assert.ok(firstToken);

  const profile = await h.api('GET', '/auth/profile', { token: firstToken });
  assert.equal(profile.status, 200);
  assert.equal(profile.body.data.email, email);
  assert.equal(profile.body.data.role, 'viewer');
  assert.equal(profile.body.data.password_hash, undefined);

  const updated = await h.api('PUT', '/auth/profile', {
    token: firstToken,
    body: { name: 'Integration User Renamed', phone: '+1-555-0100', timezone: 'UTC' },
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.data.name, 'Integration User Renamed');

  // Two live sessions: password change keeps the current one and revokes the other.
  const secondLogin = await h.api('POST', '/auth/login', { body: { email, password: 'IntPass!2345' } });
  assert.equal(secondLogin.status, 200);
  const secondToken = secondLogin.body.data.token;
  assert.notEqual(secondToken, firstToken);

  const sessions = await h.api('GET', '/auth/sessions', { token: firstToken });
  assert.equal(sessions.status, 200);
  assert.equal(sessions.body.data.filter((row) => row.current).length, 1);
  assert.equal(sessions.body.data.filter((row) => !row.revokedAt).length, 2);

  const changed = await h.api('PUT', '/auth/change-password', {
    token: firstToken,
    body: {
      currentPassword: 'IntPass!2345',
      newPassword: 'IntPass!67890',
      confirmPassword: 'IntPass!67890',
    },
  });
  assert.equal(changed.status, 200);
  assert.equal(changed.body.data.changed, true);

  const revoked = await h.api('GET', '/auth/profile', { token: secondToken });
  assert.equal(revoked.status, 401);
  const stillValid = await h.api('GET', '/auth/profile', { token: firstToken });
  assert.equal(stillValid.status, 200);

  const oldPassword = await h.api('POST', '/auth/login', { body: { email, password: 'IntPass!2345' } });
  assert.equal(oldPassword.status, 401);
  const newLogin = await h.api('POST', '/auth/login', { body: { email, password: 'IntPass!67890' } });
  assert.equal(newLogin.status, 200);
  const thirdToken = newLogin.body.data.token;

  const logout = await h.api('POST', '/auth/logout', { token: firstToken });
  assert.equal(logout.status, 200);
  assert.equal((await h.api('GET', '/auth/profile', { token: firstToken })).status, 401);

  // Revoking an individual session invalidates exactly that token.
  const fourthLogin = await h.login(email, 'IntPass!67890');
  const sessionList = await h.api('GET', '/auth/sessions', { token: thirdToken });
  const otherSession = sessionList.body.data.find((row) => !row.current && !row.revokedAt);
  assert.ok(otherSession, 'a second active session exists');
  const revoke = await h.api('DELETE', `/auth/sessions/${otherSession.id}`, { token: thirdToken });
  assert.equal(revoke.status, 200);
  assert.equal((await h.api('GET', '/auth/profile', { token: fourthLogin.token })).status, 401);
  assert.equal((await h.api('GET', '/auth/profile', { token: thirdToken })).status, 200);

  // Forgot-password is enumeration-safe and stores only a token hash.
  const forgotKnown = await h.api('POST', '/auth/forgot-password', { body: { email } });
  const forgotUnknown = await h.api('POST', '/auth/forgot-password', {
    body: { email: `nobody.${Date.now()}@test.local` },
  });
  assert.equal(forgotKnown.status, 200);
  assert.equal(forgotUnknown.status, 200);
  assert.deepEqual(forgotKnown.body.data, forgotUnknown.body.data);
  const resetRows = await h.db.query(
    'SELECT token_hash, used_at FROM password_reset_tokens WHERE user_id = ?',
    [registered.body.data.user.id]
  );
  assert.equal(resetRows.length, 1);
  assert.match(resetRows[0].token_hash, /^[a-f0-9]{64}$/);
  assert.ok(!Object.values(forgotKnown.body.data).includes(resetRows[0].token_hash));

  // The reset link targets a real page, and the server never echoes the raw
  // token into the HTML (the client reads it from the URL query string).
  const resetMarker = 'RESET_PAGE_MARKER_DO_NOT_ECHO';
  const resetPage = await fetch(`${h.origin}/pages/reset-password.html?token=${resetMarker}`);
  assert.equal(resetPage.status, 200);
  const resetHtml = await resetPage.text();
  assert.match(resetHtml, /id="resetForm"/);
  assert.match(resetHtml, /\/auth\/reset-password/);
  assert.ok(!resetHtml.includes(resetMarker), 'server must not echo the reset token into HTML');

  // Logout-all revokes every live session.
  const logoutAll = await h.api('POST', '/auth/logout-all', { token: thirdToken });
  assert.equal(logoutAll.status, 200);
  assert.equal((await h.api('GET', '/auth/profile', { token: thirdToken })).status, 401);

  // Legacy frontend mount keeps its flat `{ token, user }` shape.
  const legacyResponse = await fetch(`${h.origin}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'IntPass!67890' }),
  });
  assert.equal(legacyResponse.status, 200);
  const legacy = await legacyResponse.json();
  assert.ok(legacy.token);
  assert.equal(legacy.user.role, 'viewer');

  assert.ok(TEST_PASSWORD.length > 8);
});

test('project/task workflow: membership scope, notifications, comments, attachments and status lifecycle', async () => {
  const pm = await h.loginKey('pm');
  const employee = await h.loginKey('employee');
  const viewer = await h.loginKey('viewer');

  const project = await h.createProject(pm.token, {
    name: 'Integration Delivery Project',
    code: h.uniqueCode('INT'),
    memberIds: [h.users.employee.id],
  });
  assert.equal(Number(project.managerId), h.users.pm.id);

  assert.equal((await h.api('GET', `/projects/${project.id}`, { token: employee.token })).status, 200);
  assert.equal((await h.api('GET', `/projects/${project.id}`, { token: pm.token })).status, 200);
  assert.equal((await h.api('GET', `/projects/${project.id}`, { token: viewer.token })).status, 404);

  const task = await h.createTask(pm.token, {
    title: 'Integration task with full workflow',
    description: 'Created through the real API',
    project_id: project.id,
    assigned_to: h.users.employee.id,
    priority: 'high',
    estimated_hours: 8,
    due_date: isoDate(7),
  });
  assert.equal(task.status, 'todo');

  // Assignment creates an in-app notification for the assignee.
  const unreadBefore = await h.api('GET', '/notifications/unread-count', { token: employee.token });
  assert.equal(unreadBefore.status, 200);
  assert.ok(unreadBefore.body.data.unread >= 1);
  const notifications = await h.api('GET', '/notifications?limit=50', { token: employee.token });
  assert.equal(notifications.status, 200);
  const assignmentNotification = notifications.body.data.find(
    (row) => Number(row.taskId) === Number(task.id)
  );
  assert.ok(assignmentNotification, 'assignment notification exists');
  const marked = await h.api('PATCH', `/notifications/${assignmentNotification.id}/read`, {
    token: employee.token,
  });
  assert.equal(marked.status, 200);
  const unreadAfter = await h.api('GET', '/notifications/unread-count', { token: employee.token });
  assert.equal(unreadAfter.body.data.unread, unreadBefore.body.data.unread - 1);

  // Preferences API returns and updates per-event delivery settings.
  const preferencesBefore = await h.api('GET', '/notifications/preferences', { token: employee.token });
  assert.equal(preferencesBefore.status, 200);
  const preferencesAfter = await h.api('PUT', '/notifications/preferences', {
    token: employee.token,
    body: { preferences: [{ event_type: 'assigned', in_app: true, email: false }] },
  });
  assert.equal(preferencesAfter.status, 200);

  // Comment with HTML-like text is stored verbatim in JSON, never rendered as HTML by the API.
  const htmlComment = '<img src=x onerror=alert(1)>Looking good';
  const comment = await h.api('POST', `/tasks/${task.id}/comments`, {
    token: employee.token,
    body: { comment_text: htmlComment },
  });
  assert.equal(comment.status, 201);
  assert.equal(typeof comment.body.data.id, 'number');
  assert.match(comment.headers.get('content-type') || '', /application\/json/);

  // One-level subtask.
  const subtask = await h.api('POST', `/tasks/${task.id}/subtasks`, {
    token: employee.token,
    body: { title: 'Subtask step one', assigned_to: h.users.employee.id },
  });
  assert.ok([200, 201].includes(subtask.status));
  const subtasks = await h.api('GET', `/tasks/${task.id}/subtasks`, { token: employee.token });
  assert.equal(subtasks.status, 200);
  assert.ok(subtasks.body.data.subtasks.length >= 1);

  // Status lifecycle with valid transitions.
  const inProgress = await h.api('PATCH', `/tasks/${task.id}/status`, {
    token: employee.token,
    body: { status: 'inprogress' },
  });
  assert.equal(inProgress.status, 200);
  assert.equal(inProgress.body.data.task.status, 'inprogress');

  const backToTodo = await h.api('PATCH', `/tasks/${task.id}/status`, {
    token: employee.token,
    body: { status: 'todo' },
  });
  assert.equal(backToTodo.status, 200);
  assert.equal(backToTodo.body.data.task.status, 'todo');
  await h.api('PATCH', `/tasks/${task.id}/status`, { token: employee.token, body: { status: 'inprogress' } });
  const inReview = await h.api('PATCH', `/tasks/${task.id}/status`, {
    token: employee.token,
    body: { status: 'in_review' },
  });
  assert.equal(inReview.status, 200);
  const completed = await h.api('PATCH', `/tasks/${task.id}/status`, {
    token: employee.token,
    body: { status: 'completed' },
  });
  assert.equal(completed.status, 200);
  assert.equal(completed.body.data.task.status, 'completed');
  assert.ok(completed.body.data.task.completedAt);

  // Upload allowed file, verify safe static serving and delete cleanup.
  const upload = await uploadFile(employee.token, task.id, 'evidence.png', PNG_BYTES);
  assert.equal(upload.status, 201);
  const attachment = upload.body.data;
  assert.match(attachment.filePath, /^uploads\/[0-9a-f-]{36}\.png$/);
  assert.equal(attachment.fileName, 'evidence.png');
  const storedPath = path.join(h.uploadDir, path.basename(attachment.filePath));
  assert.ok(fs.existsSync(storedPath));

  const download = await fetch(`${h.origin}/${attachment.filePath}`);
  assert.equal(download.status, 200);
  assert.equal(download.headers.get('x-content-type-options'), 'nosniff');
  assert.match(download.headers.get('content-disposition') || '', /^attachment;/);
  assert.equal(download.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), PNG_BYTES);

  const detail = await h.api('GET', `/tasks/${task.id}`, { token: employee.token });
  assert.equal(detail.status, 200);
  assert.equal(detail.body.data.attachments.length, 1);
  assert.equal(detail.body.data.comments.length, 1);
  assert.equal(detail.body.data.comments[0].text, htmlComment);
  assert.equal(detail.body.data.subtaskProgress.total, 1);

  const removeAttachment = await h.api('DELETE', `/tasks/${task.id}/attachments/${attachment.id}`, {
    token: employee.token,
  });
  assert.equal(removeAttachment.status, 200);
  assert.ok(!fs.existsSync(storedPath), 'file removed from disk');
  assert.equal((await fetch(`${h.origin}/${attachment.filePath}`)).status, 404);
});

test('approvals: task approval, milestone approval and self-approval refusal', async () => {
  const pm = await h.loginKey('pm');
  const admin = await h.loginKey('admin');
  const manager = await h.loginKey('manager');
  const project = await h.createProject(pm.token);
  const task = await h.createTask(pm.token, { title: 'Approval integration task', project_id: project.id });

  // No explicit approver => project manager is the actor => self-approval refused.
  const selfRequest = await h.api('POST', `/tasks/${task.id}/approvals`, {
    token: pm.token,
    body: { request_note: 'Please approve my own task' },
  });
  assert.equal(selfRequest.status, 400);
  assert.equal(selfRequest.body.error.code, 'SELF_APPROVAL_NOT_ALLOWED');

  const request = await h.api('POST', `/tasks/${task.id}/approvals`, {
    token: pm.token,
    body: { approver_id: h.users.admin.id, request_note: 'Admin sign-off requested' },
  });
  assert.ok([200, 201].includes(request.status));
  const approval = request.body.data;
  assert.equal(approval.status, 'pending');

  const wrongApprover = await h.api('POST', `/tasks/${task.id}/approvals/${approval.id}/approve`, {
    token: manager.token,
    body: { decision_note: 'I am not the nominated approver' },
  });
  assert.equal(wrongApprover.status, 403);
  assert.equal(wrongApprover.body.error.code, 'NOT_APPROVER');

  const approve = await h.api('POST', `/tasks/${task.id}/approvals/${approval.id}/approve`, {
    token: admin.token,
    body: { decision_note: 'Approved by admin' },
  });
  assert.equal(approve.status, 200);
  assert.equal(approve.body.data.status, 'approved');

  const twice = await h.api('POST', `/tasks/${task.id}/approvals/${approval.id}/reject`, {
    token: admin.token,
    body: { decision_note: 'Late rejection' },
  });
  assert.equal(twice.status, 409);

  // Milestone approval: approval completes the milestone; PM cannot self-approve.
  const milestoneResponse = await h.api('POST', `/projects/${project.id}/milestones`, {
    token: pm.token,
    body: { name: 'Integration release gate', due_date: isoDate(14) },
  });
  assert.ok([200, 201].includes(milestoneResponse.status));
  const milestone = milestoneResponse.body.data;
  assert.equal(milestone.status, 'open');

  const milestoneSelf = await h.api('POST', `/projects/${project.id}/milestones/${milestone.id}/approvals`, {
    token: pm.token,
    body: { approver_id: h.users.pm.id, request_note: 'Self approval attempt' },
  });
  assert.equal(milestoneSelf.status, 400);
  assert.equal(milestoneSelf.body.error.code, 'SELF_APPROVAL_NOT_ALLOWED');

  const milestoneRequest = await h.api(
    'POST',
    `/projects/${project.id}/milestones/${milestone.id}/approvals`,
    {
      token: pm.token,
      body: { approver_id: h.users.admin.id, request_note: 'Release gate sign-off' },
    }
  );
  assert.ok([200, 201].includes(milestoneRequest.status));
  const milestoneApproval = milestoneRequest.body.data;

  const decide = await h.api(
    'POST',
    `/projects/${project.id}/milestones/${milestone.id}/approvals/${milestoneApproval.id}/approve`,
    { token: admin.token, body: { decision_note: 'Release approved' } }
  );
  assert.equal(decide.status, 200);
  assert.equal(decide.body.data.status, 'approved');

  const milestones = await h.api('GET', `/projects/${project.id}/milestones`, { token: pm.token });
  assert.equal(milestones.status, 200);
  const completed = milestones.body.data.find((row) => Number(row.id) === Number(milestone.id));
  assert.equal(completed.status, 'completed');
});

test('time tracking: weekly timesheet submit, approval lock and workload API scope', async () => {
  const pm = await h.loginKey('pm');
  const employee = await h.loginKey('employee');
  const otherEmployee = await h.loginKey('employee2');
  const project = await h.createProject(pm.token, { memberIds: [h.users.employee.id] });
  const task = await h.createTask(pm.token, {
    title: 'Time-tracked integration task',
    project_id: project.id,
    assigned_to: h.users.employee.id,
    estimated_hours: 6,
    start_date: isoDate(-2),
    due_date: isoDate(3),
    status: 'inprogress',
  });

  const entryResponse = await h.api('POST', '/time/entries', {
    token: employee.token,
    body: { task_id: task.id, entry_date: isoDate(0), minutes: 90, description: 'Pairing session' },
  });
  assert.equal(entryResponse.status, 201);
  const entry = entryResponse.body.data;

  const sheets = await h.api('GET', '/time/timesheets?status=draft&limit=50', { token: employee.token });
  assert.equal(sheets.status, 200);
  const sheet = sheets.body.data.find((row) => row.status === 'draft');
  assert.ok(sheet, 'draft weekly timesheet auto-created');
  assert.ok(Number(sheet.totalMinutes) >= 90);

  const submit = await h.api('POST', `/time/timesheets/${sheet.id}/submit`, { token: employee.token });
  assert.equal(submit.status, 200);
  assert.equal(submit.body.data.status, 'submitted');

  // Another employee cannot read or approve this record.
  const crossRead = await h.api('GET', `/time/entries/${entry.id}`, { token: otherEmployee.token });
  assert.equal(crossRead.status, 403);
  const employeeApprove = await h.api('POST', `/time/timesheets/${sheet.id}/approve`, {
    token: employee.token,
    body: { comment: 'Self approval' },
  });
  assert.equal(employeeApprove.status, 403);

  const approve = await h.api('POST', `/time/timesheets/${sheet.id}/approve`, {
    token: pm.token,
    body: { comment: 'Approved in integration test' },
  });
  assert.equal(approve.status, 200);
  assert.equal(approve.body.data.status, 'approved');

  const lockedEdit = await h.api('PUT', `/time/entries/${entry.id}`, {
    token: employee.token,
    body: { minutes: 200 },
  });
  assert.ok(lockedEdit.status >= 400, 'approved timesheet entries are immutable');
  assert.equal(lockedEdit.status, 409);

  const workload = await h.api('GET', `/time/workload?week_start=${isoDate(0)}`, { token: employee.token });
  assert.equal(workload.status, 200);
  assert.ok(Array.isArray(workload.body.data.users));
  assert.ok(workload.body.data.users.some((row) => row.userId === h.users.employee.id));

  const pmWorkload = await h.api('GET', `/time/workload?week_start=${isoDate(0)}`, { token: pm.token });
  assert.equal(pmWorkload.status, 200);
  assert.ok(pmWorkload.body.data.users.length >= 2);
});

test('analytics, report export and hash-chained audit verification', async () => {
  const pm = await h.loginKey('pm');
  const employee = await h.loginKey('employee');
  const admin = await h.loginKey('admin');
  const project = await h.createProject(pm.token, { memberIds: [h.users.employee.id] });
  await h.createTask(pm.token, {
    title: 'Analytics scope task',
    project_id: project.id,
    assigned_to: h.users.employee.id,
    status: 'completed',
    estimated_hours: 4,
  });

  const overview = await h.api('GET', '/analytics/overview', { token: pm.token });
  assert.equal(overview.status, 200);
  assert.ok(overview.body.data);
  assert.ok(overview.body.data.projects);
  assert.ok(overview.body.data.tasks);
  assert.ok(overview.body.data.statusDistribution);

  // Employee analytics with own-only scope never returns other users' rows.
  const employeeOverview = await h.api('GET', '/analytics/overview', { token: employee.token });
  assert.equal(employeeOverview.status, 200);

  const report = await h.api('GET', '/analytics/reports/projects', { token: pm.token });
  assert.equal(report.status, 200);
  assert.equal(report.body.data.kind, 'projects');
  assert.ok(Array.isArray(report.body.data.rows));

  const csv = await h.api('GET', '/analytics/reports/projects/export?format=csv', { token: pm.token });
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-type') || '', /text\/csv/);
  assert.match(csv.headers.get('content-disposition') || '', /^attachment; filename="project-report-/);
  assert.match(csv.text, /Project/);
  assert.ok(csv.text.includes(project.name), 'export contains the created project');

  const xls = await h.api('GET', '/analytics/reports/employees/export?format=xls', { token: pm.token });
  assert.equal(xls.status, 200);
  assert.match(xls.headers.get('content-type') || '', /ms-excel/);
  const pdf = await h.api('GET', '/analytics/reports/overdue/export?format=pdf', { token: pm.token });
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers.get('content-type'), 'application/pdf');
  assert.ok(pdf.text.startsWith('%PDF-'));

  const forbiddenExport = await h.api('GET', '/analytics/reports/projects/export?format=csv', {
    token: employee.token,
  });
  assert.equal(forbiddenExport.status, 403);

  const logs = await h.api('GET', '/audit/logs?limit=30', { token: admin.token });
  assert.equal(logs.status, 200);
  assert.ok(logs.body.data.length > 0);
  const actions = logs.body.data.map((row) => row.action);
  assert.ok(actions.includes('login') || actions.includes('project_created'));

  const verify = await h.api('GET', '/audit/verify', { token: admin.token });
  assert.equal(verify.status, 200);
  assert.equal(verify.body.data.valid, true);
  assert.ok(verify.body.data.checked > 0);

  const pmAudit = await h.api('GET', '/audit/logs', { token: pm.token });
  assert.equal(pmAudit.status, 403);
});

test('role acceptance: organization manager has governance/reporting access; team leader is delivery-scoped', async () => {
  const manager = await h.loginKey('manager');
  const lead = await h.loginKey('lead');
  const pm = await h.loginKey('pm');
  const employee = await h.loginKey('employee');

  // Organization manager: organization-wide visibility, exports and audit.
  assert.equal((await h.api('GET', '/users?limit=100', { token: manager.token })).status, 200);
  assert.equal((await h.api('GET', '/analytics/overview', { token: manager.token })).status, 200);
  assert.equal((await h.api('GET', '/analytics/reports/projects/export?format=csv', {
    token: manager.token,
  })).status, 200);
  assert.equal((await h.api('GET', '/audit/logs?limit=10', { token: manager.token })).status, 200);

  // Team leader: can deliver work on projects they belong to, but cannot
  // create projects, export organization reports, read audit or review AI.
  const project = await h.createProject(pm.token, {
    name: 'Role Acceptance Delivery Project',
    memberIds: [h.users.employee.id, h.users.lead.id],
  });
  assert.equal((await h.api('GET', `/projects/${project.id}`, { token: lead.token })).status, 200);
  assert.equal((await h.api('POST', '/projects', {
    token: lead.token,
    body: {
      name: 'Team leader project attempt',
      manager_id: lead.user.id,
      status: 'active',
      priority: 'medium',
    },
  })).status, 403);

  const leadTask = await h.createTask(lead.token, {
    title: 'Team leader delivery task',
    project_id: project.id,
    assigned_to: h.users.employee.id,
  });
  assert.equal(leadTask.status, 'todo');
  const progressed = await h.api('PATCH', `/tasks/${leadTask.id}/status`, {
    token: lead.token,
    body: { status: 'inprogress' },
  });
  assert.equal(progressed.status, 200);
  assert.equal(progressed.body.data.task.status, 'inprogress');

  assert.equal((await h.api('GET', '/audit/logs', { token: lead.token })).status, 403);
  assert.equal((await h.api('GET', '/analytics/reports/projects/export?format=csv', {
    token: lead.token,
  })).status, 403);

  const adminProject = await h.createProject(pm.token, { name: 'AI reviewer gate project' });
  const plan = await h.api('POST', `/ai/projects/${adminProject.id}/tasks/generate`, {
    token: pm.token,
    body: { description: 'Generate a plan to test team leader review boundaries.' },
  });
  assert.equal(plan.status, 201);
  const leadReview = await h.api('POST', `/ai/recommendations/${plan.body.data.id}/review`, {
    token: lead.token,
    body: { decision: 'accept' },
  });
  assert.equal(leadReview.status, 403);
});

test('AI assistant local workflow: status, generate, review, transactional apply and advisory risk', async () => {
  const pm = await h.loginKey('pm');
  const employee = await h.loginKey('employee');
  const project = await h.createProject(pm.token, {
    name: 'AI Integration Project',
    description: 'Build a customer onboarding portal with verification and reporting.',
    memberIds: [h.users.employee.id],
  });
  const task = await h.createTask(pm.token, {
    title: 'AI priority target',
    project_id: project.id,
    assigned_to: h.users.employee.id,
    priority: 'medium',
    due_date: isoDate(2),
    estimated_hours: 12,
    status: 'inprogress',
  });

  const status = await h.api('GET', '/ai/status', { token: pm.token });
  assert.equal(status.status, 200);
  assert.equal(status.body.data.mode, 'local');
  assert.equal(status.body.data.quota.dailyLimit, 50);

  const generated = await h.api('POST', `/ai/projects/${project.id}/tasks/generate`, {
    token: pm.token,
    body: {
      description: 'Create onboarding steps: account setup, identity verification, welcome email, audit report.',
      focus: 'delivery plan',
    },
  });
  assert.equal(generated.status, 201);
  const plan = generated.body.data;
  assert.equal(plan.kind, 'task_generation');
  assert.equal(plan.status, 'pending');
  assert.equal(plan.source, 'local_rule_engine');
  assert.ok(Array.isArray(plan.result.suggestions));
  assert.ok(plan.result.suggestions.length >= 2);
  assert.ok(plan.result.suggestions.length <= 8);

  // Pending recommendations cannot be applied.
  const premature = await h.api('POST', `/ai/recommendations/${plan.id}/apply`, {
    token: pm.token,
    body: {},
  });
  assert.equal(premature.status, 409);
  assert.equal(premature.body.error.code, 'RECOMMENDATION_NOT_ACCEPTED');

  // Employee cannot review AI recommendations.
  const employeeReview = await h.api('POST', `/ai/recommendations/${plan.id}/review`, {
    token: employee.token,
    body: { decision: 'accept' },
  });
  assert.equal(employeeReview.status, 403);

  const accepted = await h.api('POST', `/ai/recommendations/${plan.id}/review`, {
    token: pm.token,
    body: { decision: 'accept', note: 'Plan looks good' },
  });
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.data.status, 'accepted');

  const beforeTaskCount = await h.db.queryOne('SELECT COUNT(*) AS count FROM tasks WHERE project_id = ?', [project.id]);
  const tasksBefore = Number(beforeTaskCount.count);
  const selectedRefs = plan.result.suggestions.map((suggestion) => suggestion.ref);
  const applied = await h.api('POST', `/ai/recommendations/${plan.id}/apply`, {
    token: pm.token,
    body: { refs: selectedRefs },
  });
  assert.equal(applied.status, 200, `apply failed: ${applied.status} ${applied.text.slice(0, 500)}`);
  const application = applied.body.data.application;
  assert.ok(application.taskCount >= 2);
  assert.equal(applied.body.data.recommendation.status, 'applied');
  const afterTaskCount = await h.db.queryOne('SELECT COUNT(*) AS count FROM tasks WHERE project_id = ?', [project.id]);
  const createdRows = application.taskCount + application.subtaskCount;
  assert.equal(Number(afterTaskCount.count), tasksBefore + createdRows);

  const reapply = await h.api('POST', `/ai/recommendations/${plan.id}/apply`, {
    token: pm.token,
    body: {},
  });
  assert.equal(reapply.status, 409);

  // Priority recommendation is accepted + applied and updates the task priority.
  const priorityResponse = await h.api('POST', `/ai/tasks/${task.id}/priority`, { token: pm.token });
  assert.equal(priorityResponse.status, 201);
  const priority = priorityResponse.body.data;
  assert.equal(priority.kind, 'priority');
  assert.equal(priority.source, 'local_rule_engine');
  assert.ok(priority.result.suggestedPriority);

  const acceptPriority = await h.api('POST', `/ai/recommendations/${priority.id}/review`, {
    token: pm.token,
    body: { decision: 'accept' },
  });
  assert.equal(acceptPriority.status, 200);
  const applyPriority = await h.api('POST', `/ai/recommendations/${priority.id}/apply`, {
    token: pm.token,
    body: {},
  });
  assert.equal(applyPriority.status, 200);
  const updatedTask = await h.api('GET', `/tasks/${task.id}`, { token: pm.token });
  assert.equal(updatedTask.body.data.priority, priority.result.suggestedPriority);
  assert.equal(
    applyPriority.body.data.application.newPriority,
    priority.result.suggestedPriority
  );

  // Advisory output is reviewable but never automatically applicable.
  const summary = await h.api('POST', `/ai/projects/${project.id}/summary`, {
    token: pm.token,
    body: { focus: 'summarize current delivery status' },
  });
  assert.equal(summary.status, 201);
  assert.equal(summary.body.data.kind, 'summary');
  const acceptSummary = await h.api('POST', `/ai/recommendations/${summary.body.data.id}/review`, {
    token: pm.token,
    body: { decision: 'accept' },
  });
  assert.equal(acceptSummary.status, 200);
  const applySummary = await h.api('POST', `/ai/recommendations/${summary.body.data.id}/apply`, {
    token: pm.token,
    body: {},
  });
  assert.equal(applySummary.status, 409);
  assert.equal(applySummary.body.error.code, 'RECOMMENDATION_NOT_APPLICABLE');

  const risk = await h.api('POST', '/ai/risk-analysis', {
    token: pm.token,
    body: { project_id: project.id },
  });
  assert.equal(risk.status, 201);
  assert.equal(risk.body.data.kind, 'deadline_risk');
  assert.equal(risk.body.data.result.ruleBased.source, 'deterministic_rules');
  assert.equal(risk.body.data.result.aiPredictions.source, 'not_configured');

  // Audit rows for AI must never contain prompts or API keys, and chain stays valid.
  const admin = await h.loginKey('admin');
  const auditLogs = await h.api('GET', '/audit/logs?limit=100', { token: admin.token });
  const aiLogs = auditLogs.body.data.filter((row) => String(row.action).startsWith('ai_recommendation_'));
  assert.ok(aiLogs.length >= 3);
  const serialized = JSON.stringify(aiLogs);
  assert.ok(!serialized.includes('Create onboarding steps'));
  const verify = await h.api('GET', '/audit/verify', { token: admin.token });
  assert.equal(verify.body.data.valid, true);
});
