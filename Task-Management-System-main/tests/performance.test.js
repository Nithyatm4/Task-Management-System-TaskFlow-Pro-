'use strict';

/**
 * Performance tests against a real Express app and a bulk-seeded SQLite
 * database (10 projects, 600 tasks, 2,000 notifications and 1,000 time
 * entries). Thresholds are deliberately generous for local machines and CI;
 * they exist to catch accidental full-table scans, N+1 request fan-out and
 * blocking runaway work rather than to benchmark hardware.
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { createHarness } = require('./helpers/harness');

let h;
let pm;
let employee;
let admin;
let baseProjectId;
let seededTaskIds = [];
let seededProjectIds = [];

const isoDate = (offsetDays = 0) => {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + offsetDays);
  return date.toISOString().slice(0, 10);
};

async function measure(fn, { iterations = 5 } = {}) {
  const first = await fn();
  const times = [];
  for (let i = 0; i < iterations; i += 1) {
    const started = performance.now();
    await fn();
    times.push(performance.now() - started);
  }
  times.sort((a, b) => a - b);
  return {
    first,
    average: times.reduce((sum, value) => sum + value, 0) / times.length,
    max: times[times.length - 1],
    p95: times[Math.min(times.length - 1, Math.floor(times.length * 0.95))],
  };
}

before(async () => {
  h = await createHarness();
  pm = await h.loginKey('pm');
  employee = await h.loginKey('employee');
  admin = await h.loginKey('admin');

  const baseProject = await h.createProject(pm.token, {
    name: 'Performance Base Project',
    memberIds: [h.users.employee.id],
  });
  baseProjectId = baseProject.id;
  seededProjectIds.push(baseProjectId);

  const nowIso = new Date().toISOString();
  await h.db.transaction((conn) => {
    const insertProject = conn.prepare(
      `INSERT INTO projects
         (name, code, description, manager_id, status, priority, start_date, end_date, created_by)
       VALUES (?, ?, ?, ?, 'active', ?, ?, ?, ?)`
    );
    const insertMember = conn.prepare(
      `INSERT OR IGNORE INTO project_members (project_id, user_id, project_role, added_by)
       VALUES (?, ?, 'member', ?)`
    );
    const insertTask = conn.prepare(
      `INSERT INTO tasks
         (title, description, project_id, priority, status, due_date, start_date,
          estimated_hours, created_by, assigned_to, completed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const insertDependency = conn.prepare(
      `INSERT OR IGNORE INTO task_dependencies
         (task_id, depends_on_task_id, dependency_type, is_mandatory, lag_days, created_by)
       VALUES (?, ?, 'finish_to_start', 1, 0, ?)`
    );
    const insertNotification = conn.prepare(
      `INSERT INTO notifications (user_id, task_id, entity_type, entity_id, message, type, is_read, created_at)
       VALUES (?, ?, 'task', ?, ?, ?, ?, ?)`
    );
    const insertTimeEntry = conn.prepare(
      `INSERT INTO time_entries
         (user_id, task_id, project_id, entry_date, minutes, description, billable, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'draft')`
    );

    // Nine additional bulk projects (the API-created one makes ten).
    for (let p = 1; p <= 9; p += 1) {
      const result = insertProject.run(
        `Performance Bulk Project ${p}`,
        `PERF-${String(p).padStart(2, '0')}-${Date.now()}`,
        `Bulk fixture project ${p}`,
        h.users.pm.id,
        p % 3 === 0 ? 'high' : 'medium',
        isoDate(-30),
        isoDate(30 + p),
        h.users.pm.id
      );
      const id = Number(result.lastInsertRowid);
      seededProjectIds.push(id);
      insertMember.run(id, h.users.employee.id, h.users.pm.id);
    }

    const priorities = ['low', 'medium', 'high', 'critical'];
    const statuses = ['todo', 'inprogress', 'in_review', 'completed', 'backlog'];

    let globalIndex = 0;
    for (const projectId of seededProjectIds) {
      const firstTaskForProject = seededTaskIds.length;
      for (let t = 0; t < 60; t += 1) {
        globalIndex += 1;
        const status = statuses[t % statuses.length];
        const priority = priorities[t % priorities.length];
        const dueOffset = status === 'completed' ? -10 : (t % 30) - 5;
        const result = insertTask.run(
          `Bulk performance task ${globalIndex}`,
          `Generated fixture task ${globalIndex} for performance coverage.`,
          projectId,
          priority,
          status,
          isoDate(dueOffset),
          isoDate(-20),
          (t % 12) + 1,
          h.users.pm.id,
          h.users.employee.id,
          status === 'completed' ? nowIso : null
        );
        seededTaskIds.push(Number(result.lastInsertRowid));
      }
      // A small dependency chain per project.
      for (let d = firstTaskForProject + 2; d < firstTaskForProject + 6; d += 1) {
        insertDependency.run(seededTaskIds[d], seededTaskIds[d - 1], h.users.pm.id);
      }
    }

    for (let i = 1; i <= 2000; i += 1) {
      const taskId = seededTaskIds[(i - 1) % seededTaskIds.length];
      insertNotification.run(
        h.users.employee.id,
        taskId,
        taskId,
        `Bulk notification ${i}`,
        'updated',
        i % 4 === 0 ? 1 : 0,
        nowIso
      );
    }

    for (let i = 1; i <= 1000; i += 1) {
      const taskId = seededTaskIds[(i - 1) % seededTaskIds.length];
      const task = conn
        .prepare('SELECT project_id FROM tasks WHERE id = ?')
        .get(taskId);
      insertTimeEntry.run(
        h.users.employee.id,
        taskId,
        Number(task.project_id),
        isoDate(-(i % 21)),
        30 + (i % 60),
        `Bulk time entry ${i}`,
        0
      );
    }
  });

  const counts = await h.db.queryOne(
    `SELECT
       (SELECT COUNT(*) FROM projects) AS projects,
       (SELECT COUNT(*) FROM tasks) AS tasks,
       (SELECT COUNT(*) FROM notifications) AS notifications,
       (SELECT COUNT(*) FROM time_entries) AS time_entries`
  );
  assert.ok(Number(counts.projects) >= 10);
  assert.ok(Number(counts.tasks) >= 600);
  assert.ok(Number(counts.notifications) >= 2000);
  assert.ok(Number(counts.time_entries) >= 1000);
});

after(async () => {
  if (h) await h.close();
});

test('paginated task listing and indexed search stay fast over 600+ tasks', async () => {
  const listing = await measure(
    () => h.api('GET', '/tasks?limit=25&page=2&sort=dueDate&direction=asc', { token: pm.token }),
    { iterations: 8 }
  );
  assert.equal(listing.first.status, 200);
  assert.equal(listing.first.body.data.length, 25);
  assert.ok(listing.first.body.meta.total >= 600);
  assert.equal(listing.first.body.meta.page, 2);
  assert.ok(listing.average < 250, `task listing average ${listing.average.toFixed(1)}ms should be < 250ms`);
  assert.ok(listing.max < 1000, `task listing max ${listing.max.toFixed(1)}ms should be < 1000ms`);

  const search = await measure(
    () =>
      h.api('GET', `/tasks?search=${encodeURIComponent('Bulk performance task 137')}&limit=50`, {
        token: pm.token,
      }),
    { iterations: 6 }
  );
  assert.equal(search.first.status, 200);
  assert.equal(search.first.body.data.length, 1);
  assert.equal(search.first.body.data[0].title, 'Bulk performance task 137');
  assert.ok(search.average < 250, `task search average ${search.average.toFixed(1)}ms should be < 250ms`);

  // Filtered/paginated project list with member scope.
  const projects = await measure(
    () => h.api('GET', '/projects?limit=10&page=1&status=active&sort=name', { token: pm.token }),
    { iterations: 6 }
  );
  assert.equal(projects.first.status, 200);
  assert.ok(projects.first.body.data.length >= 10);
  assert.ok(projects.average < 250, `project listing average ${projects.average.toFixed(1)}ms`);

  // An index check also documents that the hot-path indexes exist.
  const indexes = await h.db.query(
    `SELECT name FROM sqlite_master
      WHERE type = 'index' AND tbl_name IN ('tasks', 'projects', 'notifications', 'time_entries')`
  );
  const names = new Set(indexes.map((row) => row.name));
  assert.ok(names.has('idx_tasks_due_date'));
  assert.ok(names.has('idx_tasks_project_status'));
  assert.ok(names.has('idx_notif_user_read'));
  assert.ok(names.has('idx_time_entries_user_date'));
});

test('dashboard analytics and reports stay responsive on seeded data', async () => {
  const overview = await measure(
    () => h.api('GET', '/analytics/overview', { token: pm.token }),
    { iterations: 6 }
  );
  assert.equal(overview.first.status, 200);
  assert.ok(overview.first.body.data.projects.total >= 10);
  assert.ok(overview.first.body.data.tasks.total >= 600);
  assert.ok(overview.average < 500, `analytics overview average ${overview.average.toFixed(1)}ms should be < 500ms`);
  assert.ok(overview.max < 2000, `analytics overview max ${overview.max.toFixed(1)}ms`);

  const projects = await measure(
    () => h.api('GET', '/analytics/projects?limit=100', { token: pm.token }),
    { iterations: 5 }
  );
  assert.equal(projects.first.status, 200);
  assert.ok(projects.first.body.data.length >= 10);
  assert.ok(projects.average < 500, `analytics projects average ${projects.average.toFixed(1)}ms`);

  const report = await measure(
    () => h.api('GET', '/analytics/reports/projects', { token: pm.token }),
    { iterations: 4 }
  );
  assert.equal(report.first.status, 200);
  assert.equal(report.first.body.data.kind, 'projects');
  assert.ok(report.first.body.data.rows.length >= 10);
  assert.ok(report.average < 500, `report average ${report.average.toFixed(1)}ms`);

  const exportCsv = await measure(
    () => h.api('GET', '/analytics/reports/overdue/export?format=csv', { token: pm.token }),
    { iterations: 3 }
  );
  assert.equal(exportCsv.first.status, 200);
  assert.match(exportCsv.first.headers.get('content-type') || '', /text\/csv/);
  assert.ok(exportCsv.average < 750, `CSV export average ${exportCsv.average.toFixed(1)}ms`);
});

test('notifications pagination, bulk read-all and workload calculation scale', async () => {
  const unreadBefore = await h.api('GET', '/notifications/unread-count', { token: employee.token });
  assert.equal(unreadBefore.status, 200);
  assert.ok(unreadBefore.body.data.unread >= 1000);

  const list = await measure(
    () => h.api('GET', '/notifications?limit=50&unreadOnly=true', { token: employee.token }),
    { iterations: 6 }
  );
  assert.equal(list.first.status, 200);
  assert.equal(list.first.body.data.length, 50);
  assert.ok(list.first.body.meta.total >= 1000);
  assert.ok(list.average < 250, `notification listing average ${list.average.toFixed(1)}ms`);

  const started = performance.now();
  const readAll = await h.api('PATCH', '/notifications/read-all', { token: employee.token });
  const readAllMs = performance.now() - started;
  assert.equal(readAll.status, 200);
  assert.ok(readAllMs < 1500, `mark-all-read took ${readAllMs.toFixed(1)}ms`);
  const unreadAfter = await h.api('GET', '/notifications/unread-count', { token: employee.token });
  assert.equal(unreadAfter.body.data.unread, 0);

  const workload = await measure(
    () => h.api('GET', `/time/workload?week_start=${isoDate(0)}`, { token: pm.token }),
    { iterations: 4 }
  );
  assert.equal(workload.first.status, 200);
  assert.ok(workload.first.body.data.users.some((row) => row.userId === h.users.employee.id));
  assert.ok(workload.average < 500, `workload average ${workload.average.toFixed(1)}ms should be < 500ms`);

  const employeeWorkload = await h.api('GET', `/time/workload?week_start=${isoDate(0)}`, {
    token: employee.token,
  });
  assert.equal(employeeWorkload.status, 200);
  assert.deepEqual(
    employeeWorkload.body.data.users.map((row) => row.userId),
    [h.users.employee.id]
  );
});

test('concurrent reads and writes complete within budget and preserve the audit chain', async () => {
  // 24 concurrent reads across mixed endpoints.
  const readPaths = [
    '/health/ready',
    '/analytics/overview',
    '/tasks?limit=20&page=1',
    '/projects?limit=10',
    '/notifications/unread-count',
    '/time/workload',
  ];
  const startedReads = performance.now();
  const readResults = await Promise.all(
    Array.from({ length: 24 }, (_, i) =>
      h.api('GET', readPaths[i % readPaths.length], { token: i % 2 === 0 ? pm.token : employee.token })
    )
  );
  const readsMs = performance.now() - startedReads;
  for (const result of readResults) {
    assert.ok([200].includes(result.status), `concurrent read returned ${result.status}`);
  }
  assert.ok(readsMs < 5000, `24 concurrent reads took ${readsMs.toFixed(1)}ms`);

  // 20 concurrent task creations: each uses transactional writes and audit chaining.
  const beforeCount = Number(
    (await h.db.queryOne('SELECT COUNT(*) AS count FROM tasks WHERE project_id = ?', [baseProjectId])).count
  );
  const startedWrites = performance.now();
  const created = await Promise.all(
    Array.from({ length: 20 }, (_, i) =>
      h.createTask(pm.token, {
        title: `Concurrent performance task ${i + 1}`,
        project_id: baseProjectId,
        assigned_to: h.users.employee.id,
        priority: 'medium',
        due_date: isoDate(10),
      })
    )
  );
  const writesMs = performance.now() - startedWrites;
  assert.equal(created.length, 20);
  assert.equal(new Set(created.map((task) => task.id)).size, 20, 'each concurrent create gets a unique id');
  const afterCount = Number(
    (await h.db.queryOne('SELECT COUNT(*) AS count FROM tasks WHERE project_id = ?', [baseProjectId])).count
  );
  assert.equal(afterCount, beforeCount + 20);
  assert.ok(writesMs < 8000, `20 concurrent task writes took ${writesMs.toFixed(1)}ms`);

  const verifyStarted = performance.now();
  const verify = await h.api('GET', '/audit/verify', { token: admin.token });
  const verifyMs = performance.now() - verifyStarted;
  assert.equal(verify.status, 200);
  assert.equal(verify.body.data.valid, true);
  assert.ok(verify.body.data.checked > 20);
  assert.ok(verifyMs < 2000, `audit chain verification took ${verifyMs.toFixed(1)}ms`);

  // Same results on a repeated identical read (no cache/state surprises under concurrency).
  const overview = await h.api('GET', '/analytics/overview', { token: pm.token });
  assert.equal(overview.status, 200);
  assert.ok(overview.body.data.tasks.total >= 600 + 20);
});
