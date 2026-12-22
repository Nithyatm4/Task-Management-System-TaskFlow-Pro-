'use strict';

/**
 * Unit tests against real services and a real SQLite database.
 * Each service is exercised directly (no HTTP) with database-backed fixtures.
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const bcrypt = require('bcryptjs');
const { createHarness, TEST_PASSWORD } = require('./helpers/harness');

let h;
let authService;
let tasksService;
let projectsService;
let timeService;
let permissionService;

const fakeReq = () => ({
  ip: '127.0.0.1',
  requestId: 'unit-test-request',
  originalUrl: '/unit-test',
  headers: { 'user-agent': 'taskflow-unit-test' },
  get() { return 'taskflow-unit-test'; },
});

function assertApiError(error, status, code) {
  assert.ok(error, 'expected an error');
  assert.equal(error.status, status, `status (got ${error.status} ${error.code}: ${error.message})`);
  assert.equal(error.code, code);
}

before(async () => {
  h = await createHarness();
  authService = require(path.join(h.root, 'backend/modules/auth/auth.service'));
  tasksService = require(path.join(h.root, 'backend/modules/tasks/tasks.service'));
  projectsService = require(path.join(h.root, 'backend/modules/projects/projects.service'));
  timeService = require(path.join(h.root, 'backend/modules/time/time.service'));
  permissionService = require(path.join(h.root, 'backend/services/permission.service'));
});

after(async () => {
  await h.close();
});

test('permission service: canonical roles, role catalogue and wildcard/inheritance', async () => {
  assert.equal(permissionService.canonicalRole('admin'), 'system_admin');
  assert.equal(permissionService.canonicalRole('task_manager'), 'project_manager');
  assert.equal(permissionService.canonicalRole('viewer'), 'viewer');

  const viewerPerms = await permissionService.permissionsFor('viewer');
  assert.ok(viewerPerms.includes('task:read:own'));
  assert.ok(!viewerPerms.includes('task:create'));
  assert.ok(!viewerPerms.includes('project:create'));

  const pmPerms = await permissionService.permissionsFor('project_manager');
  assert.ok(pmPerms.includes('ai:review'));
  assert.ok(pmPerms.includes('project:create'));

  assert.equal(permissionService.can({ role: 'system_admin', permissions: ['*'] }, 'anything:at:all'), true);
  assert.equal(
    permissionService.can({ role: 'employee', permissions: ['task:read:any'] }, 'task:read:own'),
    true
  );
  assert.equal(
    permissionService.can({ role: 'employee', permissions: ['task:read:own'] }, 'task:read:any'),
    false
  );
  assert.equal(permissionService.can({ role: 'viewer', permissions: [] }, 'task:create'), false);
  assert.equal(permissionService.can(null, 'task:read:own'), false);

  assert.equal(permissionService.canAssignRole('system_admin', 'organization_manager'), true);
  assert.equal(permissionService.canAssignRole('project_manager', 'system_admin'), false);
  assert.equal(permissionService.canAssignRole('project_manager', 'viewer'), true);
  assert.equal(permissionService.canAssignRole('viewer', 'project_manager'), false);
});

test('auth service: registration is viewer-only, password hashed, duplicate and login checks', async () => {
  const email = `unit.${Date.now()}@test.local`;
  const registered = await authService.register(
    { name: 'Unit User', email, password: 'UnitPass!2345' },
    fakeReq()
  );
  assert.equal(registered.user.role, 'viewer');
  assert.ok(registered.token);

  const row = await h.db.queryOne('SELECT password_hash, role FROM users WHERE email = ?', [email]);
  assert.equal(row.role, 'viewer');
  assert.notEqual(row.password_hash, 'UnitPass!2345');
  assert.ok(await bcrypt.compare('UnitPass!2345', row.password_hash));

  await assert.rejects(
    authService.register({ name: 'Duplicate', email, password: 'UnitPass!2345' }, fakeReq()),
    (error) => {
      assertApiError(error, 409, 'EMAIL_TAKEN');
      return true;
    }
  );

  const loggedIn = await authService.login({ email, password: 'UnitPass!2345' }, fakeReq());
  assert.ok(loggedIn.token);
  assert.equal(loggedIn.user.role, 'viewer');

  await assert.rejects(
    authService.login({ email, password: 'WrongPassword!1' }, fakeReq()),
    (error) => {
      assertApiError(error, 401, 'INVALID_CREDENTIALS');
      return true;
    }
  );

  await assert.rejects(
    authService.changePassword(
      loggedIn.user.id,
      { currentPassword: 'WrongPassword!1', newPassword: 'NewUnitPass!2345' },
      { req: fakeReq() }
    ),
    (error) => {
      assertApiError(error, 401, 'WRONG_PASSWORD');
      return true;
    }
  );

  await authService.changePassword(
    loggedIn.user.id,
    { currentPassword: 'UnitPass!2345', newPassword: 'NewUnitPass!2345' },
    { req: fakeReq() }
  );
  const afterChange = await authService.login({ email, password: 'NewUnitPass!2345' }, fakeReq());
  assert.ok(afterChange.token);
});

test('project service: creation, membership visibility and manager escalation rules', async () => {
  const pm = await h.loginKey('pm');
  const employee = await h.loginKey('employee');
  const viewer = await h.loginKey('viewer');
  const manager = await h.loginKey('manager');

  const code = h.uniqueCode('UNIT');
  const project = await projectsService.createProject(
    {
      name: `Unit Project ${code}`,
      code,
      description: 'Direct service unit test',
      manager_id: pm.user.id,
      status: 'active',
      priority: 'medium',
      start_date: '2026-02-01',
      end_date: '2026-06-30',
      memberIds: [employee.user.id],
    },
    pm.user,
    fakeReq()
  );
  assert.equal(Number(project.manager_id), pm.user.id);

  const readable = await projectsService.getProject(project.id, employee.user);
  assert.equal(Number(readable.id), Number(project.id));

  await assert.rejects(
    projectsService.getProject(project.id, viewer.user),
    (error) => {
      assertApiError(error, 404, 'PROJECT_NOT_FOUND');
      return true;
    }
  );

  // Duplicate code is rejected by the service before hitting the unique index.
  await assert.rejects(
    projectsService.createProject(
      {
        name: `Duplicate Project ${code}`,
        code,
        manager_id: pm.user.id,
        status: 'active',
        priority: 'low',
      },
      pm.user,
      fakeReq()
    ),
    (error) => {
      assertApiError(error, 409, 'PROJECT_CODE_TAKEN');
      return true;
    }
  );

  // A project manager cannot appoint a more privileged manager.
  await assert.rejects(
    projectsService.createProject(
      {
        name: `Escalation Project ${code}`,
        code: `${code}E`.slice(0, 30),
        manager_id: manager.user.id,
        status: 'active',
        priority: 'low',
      },
      pm.user,
      fakeReq()
    ),
    (error) => {
      assert.equal(error.status, 403);
      assert.equal(error.code, 'ROLE_ESCALATION');
      return true;
    }
  );
});

test('task dependency validation: self, duplicate, cycles and completion guard', async () => {
  const pm = await h.loginKey('pm');
  const project = await h.createProject(pm.token, { memberIds: [h.users.employee.id] });
  const a = await h.createTask(pm.token, { title: 'Dependency A', project_id: project.id, status: 'inprogress' });
  const b = await h.createTask(pm.token, { title: 'Dependency B', project_id: project.id });
  const c = await h.createTask(pm.token, { title: 'Dependency C', project_id: project.id });

  await assert.rejects(
    tasksService.addDependency(a.id, { depends_on_task_id: a.id }, pm.user),
    (error) => {
      assertApiError(error, 400, 'CANNOT_DEPEND_ON_SELF');
      return true;
    }
  );

  const depAB = await tasksService.addDependency(a.id, { depends_on_task_id: b.id }, pm.user);
  assert.equal(Number(depAB.dependsOnTaskId), b.id);

  await assert.rejects(
    tasksService.addDependency(a.id, { depends_on_task_id: b.id }, pm.user),
    (error) => {
      assertApiError(error, 409, 'DEPENDENCY_EXISTS');
      return true;
    }
  );

  await tasksService.addDependency(b.id, { depends_on_task_id: c.id }, pm.user);
  await assert.rejects(
    tasksService.addDependency(c.id, { depends_on_task_id: a.id }, pm.user),
    (error) => {
      assertApiError(error, 409, 'CYCLIC_DEPENDENCY');
      return true;
    }
  );

  // Mandatory unfinished dependency blocks completion.
  await assert.rejects(
    tasksService.changeStatus(a.id, 'completed', pm.user),
    (error) => {
      assertApiError(error, 400, 'BLOCKED_BY_DEPENDENCIES');
      return true;
    }
  );

  // Authorised override records a waiver and completes the task.
  const overridden = await tasksService.changeStatus(
    a.id,
    'completed',
    pm.user,
    'Unit-test approved override'
  );
  assert.equal(overridden.task.status, 'completed');
  const deps = await tasksService.getDependencies(a.id);
  assert.equal(deps.dependencies.length, 1);
  assert.ok(deps.dependencies[0].waivedAt);
});

test('task approval logic: self-approval refused and only nominated approver can decide', async () => {
  const pm = await h.loginKey('pm');
  const manager = await h.loginKey('manager');
  const admin = await h.loginKey('admin');
  const project = await h.createProject(pm.token);
  const task = await h.createTask(pm.token, { title: 'Approval task', project_id: project.id });

  await assert.rejects(
    tasksService.requestTaskApproval(task.id, {}, pm.user, fakeReq()),
    (error) => {
      assertApiError(error, 400, 'SELF_APPROVAL_NOT_ALLOWED');
      return true;
    }
  );

  const approval = await tasksService.requestTaskApproval(
    task.id,
    { approver_id: admin.user.id, request_note: 'Please approve' },
    pm.user,
    fakeReq()
  );
  assert.equal(approval.status, 'pending');
  assert.equal(Number(approval.approverId), admin.user.id);

  await assert.rejects(
    tasksService.decideTaskApproval(task.id, approval.id, 'approve', 'Not mine', manager.user, fakeReq()),
    (error) => {
      assertApiError(error, 403, 'NOT_APPROVER');
      return true;
    }
  );

  const decided = await tasksService.decideTaskApproval(
    task.id,
    approval.id,
    'approve',
    'Approved in unit test',
    admin.user,
    fakeReq()
  );
  assert.equal(decided.status, 'approved');

  await assert.rejects(
    tasksService.decideTaskApproval(task.id, approval.id, 'reject', 'Again', admin.user, fakeReq()),
    (error) => {
      assertApiError(error, 409, 'INVALID_APPROVAL_STATE');
      return true;
    }
  );
});

test('workload calculations use task estimates, capacity and logged time', async () => {
  const pm = await h.loginKey('pm');
  const employee = await h.loginKey('employee');
  const weekStart = timeService.weekStartOf(timeService.today());
  const addDays = (day, n) => {
    const date = new Date(`${day}T00:00:00.000Z`);
    date.setUTCDate(date.getUTCDate() + n);
    return date.toISOString().slice(0, 10);
  };
  const weekEnd = addDays(weekStart, 6);

  const project = await h.createProject(pm.token, { memberIds: [employee.user.id] });
  const task = await h.createTask(pm.token, {
    title: 'Workload estimate task',
    project_id: project.id,
    assigned_to: employee.user.id,
    estimated_hours: 10,
    start_date: weekStart,
    due_date: weekEnd,
    status: 'inprogress',
  });

  await timeService.createEntry(employee.user, {
    task_id: task.id,
    entry_date: timeService.today(),
    minutes: 120,
    description: 'Workload actual time',
  });

  const result = await timeService.workload(employee.user, { week_start: weekStart });
  assert.equal(result.weekStart, weekStart);
  const row = result.users.find((entry) => entry.userId === employee.user.id);
  assert.ok(row, 'employee workload row present');
  assert.equal(row.capacityHours, 40);
  assert.equal(row.estimatedHours, 10);
  assert.equal(row.actualHours, 2);
  assert.equal(row.availableHours, 30);
  assert.equal(row.utilizationPercent, 25);
  assert.equal(row.actualUtilizationPercent, 5);
  assert.equal(row.overloaded, false);

  // Project manager has organization-wide time reporting and sees the employee.
  const orgWide = await timeService.workload(pm.user, {
    week_start: weekStart,
    project_id: project.id,
  });
  const pmView = orgWide.users.find((entry) => entry.userId === employee.user.id);
  assert.ok(pmView);
  assert.equal(pmView.estimatedHours, 10);

  assert.ok(TEST_PASSWORD.length >= 8);
});
