'use strict';

/**
 * External-provider AI integration tests using a local mock of an
 * OpenAI-compatible chat-completions endpoint. No real provider or API key is
 * ever used; the random test key exists only in this isolated process.
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const { createHarness } = require('./helpers/harness');

const apiKey = crypto.randomBytes(24).toString('hex');
let h;
let mockServer;
let mock;

function classify(user) {
  if (user.includes('Suggest a reviewed task plan')) return 'task_generation';
  if (user.includes('Recommend one priority')) return 'priority';
  if (user.includes('Predict delay risk')) return 'deadline_risk';
  if (user.includes('Write a concise project status summary')) return 'summary';
  if (user.includes('Suggest up to 3 candidate employees')) return 'workload';
  return 'unknown';
}

function extractContext(user) {
  const marker = 'Authorized input JSON:\n';
  const index = user.indexOf(marker);
  if (index < 0) return null;
  try {
    return JSON.parse(user.slice(index + marker.length));
  } catch {
    return null;
  }
}

function contentFor(mode, kind, ctx) {
  if (mode === 'invalid-json') return 'This is not JSON';
  if (kind === 'task_generation') {
    return JSON.stringify({
      suggestions: [
        {
          ref: 'T1',
          title: 'Confirm onboarding delivery scope',
          description: 'Clarify deliverables and acceptance criteria with stakeholders.',
          priority: 'high',
          estimatedHours: 5,
          dueDate: null,
          subtasks: [{ title: 'Draft acceptance checklist', estimatedHours: 2 }],
          dependsOn: [],
        },
        {
          ref: 'T2',
          title: 'Implement onboarding workflow',
          description: 'Build the core onboarding steps and document the outcome.',
          priority: 'medium',
          estimatedHours: 12,
          dueDate: null,
          subtasks: [{ title: 'Implement workflow changes', estimatedHours: 9 }],
          dependsOn: ['T1'],
        },
      ],
    });
  }
  if (kind === 'priority') {
    return JSON.stringify({
      suggestedPriority: 'critical',
      explanation: ['Imminent due date and unfinished work require immediate attention.'],
    });
  }
  if (kind === 'deadline_risk') {
    const firstTask = ctx?.tasks?.[0];
    return JSON.stringify({
      predictions: firstTask
        ? [{
            entityType: 'task',
            entityId: Number(firstTask.id),
            riskLevel: 'high',
            confidence: 0.8,
            explanation: 'Dependencies and timing indicate delay risk.',
            suggestedAction: 'Review the dependency plan at the next stand-up.',
          }]
        : [],
    });
  }
  if (kind === 'summary') {
    return JSON.stringify({
      completedWork: ['Completed supplied summary item.'],
      pendingTasks: ['Continue remaining open work.'],
      blockers: ['No blockers identified in supplied data.'],
      progressReport: 'Mock provider summary based on authorized project context.',
      suggestedNextActions: ['Review pending tasks.'],
    });
  }
  return '{}';
}

before(async () => {
  mock = { mode: 'valid', calls: [], last: null };
  mockServer = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw); } catch { body = {}; }
      const system = body?.messages?.find((m) => m.role === 'system')?.content || '';
      const user = body?.messages?.find((m) => m.role === 'user')?.content || '';
      const kind = classify(user);
      const ctx = extractContext(user);
      mock.last = {
        kind,
        context: ctx,
        totalLength: system.length + user.length,
        authorizationMatches: req.headers.authorization === `Bearer ${apiKey}`,
        bodyContainsKey: raw.includes(apiKey),
      };
      mock.calls.push(mock.last);

      if (mock.mode === 'timeout') {
        setTimeout(() => {
          if (res.writableEnded || res.destroyed) return;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            model: 'mock-model-2026',
            choices: [{ message: { content: contentFor('valid', kind, ctx) }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 90, completion_tokens: 20, total_tokens: 110 },
          }));
        }, 1500);
        return;
      }
      if (mock.mode === 'http-500') {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'mock failed with secret-like body' } }));
        return;
      }

      const content = contentFor(mock.mode, kind, ctx);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        model: 'mock-model-2026',
        choices: [{ message: { content }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 111, completion_tokens: 50, total_tokens: 161 },
      }));
    });
  });
  await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const mockUrl = `http://127.0.0.1:${mockServer.address().port}/v1`;

  h = await createHarness({
    env: {
      AI_ENABLED: 'true',
      AI_PROVIDER: 'openai-compatible',
      AI_API_BASE_URL: mockUrl,
      AI_API_KEY: apiKey,
      AI_MODEL: 'mock-model-2026',
      AI_TIMEOUT_MS: '1000',
      AI_MAX_INPUT_CHARS: '4000',
      AI_MAX_OUTPUT_TOKENS: '500',
      AI_MAX_TASKS_PER_GENERATION: '3',
      AI_DAILY_REQUEST_LIMIT: '3',
    },
  });
});

after(async () => {
  if (h) await h.close();
  if (mockServer) await new Promise((resolve) => mockServer.close(resolve));
});

test('external AI mode labels source, guards provider I/O, applies transactionally, enforces quota and fails safely', async () => {
  const pm = await h.loginKey('pm');
  const admin = await h.loginKey('admin');

  const status = await h.api('GET', '/ai/status', { token: pm.token });
  assert.equal(status.status, 200);
  assert.equal(status.body.data.mode, 'external');
  assert.equal(status.body.data.externalAiConfigured, true);
  assert.equal(status.body.data.model, 'mock-model-2026');
  assert.ok(!status.text.includes(apiKey));
  assert.ok(!status.text.includes('127.0.0.1:'));

  const project = await h.createProject(pm.token, {
    name: 'External AI Integration Project',
    description: 'Build a customer onboarding portal with verification and reporting.',
    memberIds: [h.users.employee.id],
  });

  // 1. task_generation through the configured external provider.
  mock.mode = 'valid';
  const generated = await h.api('POST', `/ai/projects/${project.id}/tasks/generate`, {
    token: pm.token,
    body: {
      description: 'Create onboarding steps: account setup, identity verification, welcome email and audit report.',
      focus: 'delivery plan',
    },
  });
  assert.equal(generated.status, 201);
  const plan = generated.body.data;
  assert.equal(plan.source, 'external_ai');
  assert.equal(plan.structured, true);
  assert.equal(plan.status, 'pending');
  assert.equal(plan.model, 'mock-model-2026');
  assert.equal(plan.usage.inputTokens, 111);
  assert.deepEqual(plan.result.suggestions.map((item) => item.ref), ['T1', 'T2']);
  assert.ok(!generated.text.includes(apiKey));
  assert.equal(mock.last.kind, 'task_generation');
  assert.equal(mock.last.authorizationMatches, true);
  assert.equal(mock.last.bodyContainsKey, false);
  assert.ok(mock.last.totalLength <= 4000);

  const accepted = await h.api('POST', `/ai/recommendations/${plan.id}/review`, {
    token: pm.token,
    body: { decision: 'accept' },
  });
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.data.status, 'accepted');

  // A forced failure mid-apply rolls back task/subtask/dependency inserts.
  const tasksBefore = Number(
    (await h.db.queryOne('SELECT COUNT(*) AS count FROM tasks WHERE project_id = ?', [project.id])).count
  );
  await h.db.execute(
    "CREATE TRIGGER test_fail_task_history BEFORE INSERT ON task_history " +
    "WHEN NEW.action = 'created' BEGIN SELECT RAISE(ABORT, 'forced test failure'); END"
  );
  const failedApply = await h.api('POST', `/ai/recommendations/${plan.id}/apply`, {
    token: pm.token,
    body: { refs: ['T1', 'T2'] },
  });
  assert.equal(failedApply.status, 500);
  assert.equal(failedApply.body.error.code, 'INTERNAL_ERROR');
  assert.ok(!failedApply.text.includes('forced test failure'));
  const tasksAfterFailure = Number(
    (await h.db.queryOne('SELECT COUNT(*) AS count FROM tasks WHERE project_id = ?', [project.id])).count
  );
  assert.equal(tasksAfterFailure, tasksBefore);
  const stillAccepted = await h.api('GET', `/ai/recommendations/${plan.id}`, { token: pm.token });
  assert.equal(stillAccepted.body.data.status, 'accepted');
  await h.db.execute('DROP TRIGGER test_fail_task_history');

  const applied = await h.api('POST', `/ai/recommendations/${plan.id}/apply`, {
    token: pm.token,
    body: { refs: ['T1', 'T2'] },
  });
  assert.equal(applied.status, 200);
  assert.equal(applied.body.data.recommendation.status, 'applied');
  assert.equal(applied.body.data.application.taskCount, 2);
  assert.equal(applied.body.data.application.subtaskCount, 2);
  assert.equal(applied.body.data.application.dependencyCount, 1);
  const generatedTasks = applied.body.data.application.createdTasks;
  assert.equal(generatedTasks.length, 2);
  const tasksInDb = await h.db.query(
    'SELECT id, title FROM tasks WHERE project_id = ? AND parent_task_id IS NULL ORDER BY id',
    [project.id]
  );
  assert.equal(tasksInDb.length, 2);
  const dependency = await h.db.queryOne(
    'SELECT depends_on_task_id FROM task_dependencies WHERE task_id = ? LIMIT 1',
    [generatedTasks[1].taskId]
  );
  assert.equal(Number(dependency.depends_on_task_id), generatedTasks[0].taskId);

  // 2. priority recommendation merges external output with deterministic rule baseline.
  const targetTask = await h.createTask(pm.token, {
    title: 'External priority target',
    project_id: project.id,
    assigned_to: h.users.employee.id,
    priority: 'medium',
    due_date: '2026-12-25',
    estimated_hours: 12,
    status: 'inprogress',
  });
  const priority = await h.api('POST', `/ai/tasks/${targetTask.id}/priority`, { token: pm.token });
  assert.equal(priority.status, 201);
  assert.equal(priority.body.data.kind, 'priority');
  assert.equal(priority.body.data.source, 'external_ai');
  assert.equal(priority.body.data.result.analysisMethod, 'external_ai');
  assert.equal(priority.body.data.result.suggestedPriority, 'critical');
  assert.ok(priority.body.data.result.ruleBaseline);
  assert.equal(mock.last.kind, 'priority');

  const priorityAccept = await h.api('POST', `/ai/recommendations/${priority.body.data.id}/review`, {
    token: pm.token,
    body: { decision: 'accept' },
  });
  assert.equal(priorityAccept.status, 200);
  const priorityApply = await h.api('POST', `/ai/recommendations/${priority.body.data.id}/apply`, {
    token: pm.token,
    body: {},
  });
  assert.equal(priorityApply.status, 200);
  assert.equal(priorityApply.body.data.application.newPriority, 'critical');
  const updatedTask = await h.api('GET', `/tasks/${targetTask.id}`, { token: pm.token });
  assert.equal(updatedTask.body.data.priority, 'critical');

  // 3. risk analysis keeps deterministic rule section separate from AI predictions.
  const risk = await h.api('POST', '/ai/risk-analysis', {
    token: pm.token,
    body: { project_id: project.id },
  });
  assert.equal(risk.status, 201);
  assert.equal(risk.body.data.source, 'external_ai');
  assert.equal(risk.body.data.result.ruleBased.source, 'deterministic_rules');
  assert.equal(risk.body.data.result.aiPredictions.source, 'external_ai');
  assert.equal(risk.body.data.result.aiPredictions.status, 'available');
  assert.ok(risk.body.data.result.aiPredictions.predictions.length >= 1);
  assert.ok(risk.body.data.result.aiPredictions.predictions[0].ruleRiskLevel);
  assert.ok(!('predictions' in risk.body.data.result.ruleBased));

  // Daily quota = 3 for PM; the fourth call is rejected before the provider is called.
  const callsAtQuota = mock.calls.length;
  assert.equal(callsAtQuota, 3);
  const overQuota = await h.api('POST', `/ai/projects/${project.id}/summary`, {
    token: pm.token,
    body: { focus: 'quota check' },
  });
  assert.equal(overQuota.status, 429);
  assert.equal(overQuota.body.error.code, 'AI_DAILY_LIMIT_REACHED');
  assert.equal(mock.calls.length, callsAtQuota);
  const quotaStatus = await h.api('GET', '/ai/status', { token: pm.token });
  assert.equal(quotaStatus.body.data.quota.usedToday, 3);
  assert.equal(quotaStatus.body.data.quota.remainingToday, 0);

  // Provider failures are mapped to safe errors; admin has a separate quota.
  const recCountBefore = Number((await h.db.queryOne('SELECT COUNT(*) AS c FROM ai_recommendations')).c);

  mock.mode = 'invalid-json';
  const invalidJson = await h.api('POST', `/ai/tasks/${targetTask.id}/priority`, { token: admin.token });
  assert.equal(invalidJson.status, 502);
  assert.equal(invalidJson.body.error.code, 'AI_INVALID_RESPONSE');

  mock.mode = 'http-500';
  const providerError = await h.api('POST', `/ai/tasks/${targetTask.id}/priority`, { token: admin.token });
  assert.equal(providerError.status, 502);
  assert.equal(providerError.body.error.code, 'AI_PROVIDER_ERROR');
  assert.ok(!providerError.text.includes('secret-like'));
  assert.ok(!providerError.text.includes(apiKey));

  mock.mode = 'timeout';
  const timedOut = await h.api('POST', `/ai/tasks/${targetTask.id}/priority`, { token: admin.token });
  assert.equal(timedOut.status, 502);
  assert.equal(timedOut.body.error.code, 'AI_PROVIDER_TIMEOUT');

  const recCountAfter = Number((await h.db.queryOne('SELECT COUNT(*) AS c FROM ai_recommendations')).c);
  assert.equal(recCountAfter, recCountBefore, 'failed provider calls store no recommendation rows');
  assert.equal(mock.calls.length, callsAtQuota + 3);

  // Nothing persisted in AI state or audit logs may contain the API key or prompt text.
  mock.mode = 'valid';
  const storedRows = await h.db.query('SELECT * FROM ai_recommendations');
  const serializedRows = JSON.stringify(storedRows);
  assert.ok(!serializedRows.includes(apiKey));
  assert.ok(!serializedRows.includes('Create onboarding steps'));

  const auditLogs = await h.api('GET', '/audit/logs?limit=100', { token: admin.token });
  assert.equal(auditLogs.status, 200);
  const aiLogs = auditLogs.body.data.filter((row) => String(row.action).startsWith('ai_recommendation_'));
  assert.ok(aiLogs.length >= 4);
  const serializedAudit = JSON.stringify(aiLogs);
  assert.ok(!serializedAudit.includes(apiKey));
  assert.ok(!serializedAudit.includes('Create onboarding steps'));

  const verify = await h.api('GET', '/audit/verify', { token: admin.token });
  assert.equal(verify.status, 200);
  assert.equal(verify.body.data.valid, true);
  assert.ok(mock.calls.every((call) => call.authorizationMatches && !call.bodyContainsKey));
});
