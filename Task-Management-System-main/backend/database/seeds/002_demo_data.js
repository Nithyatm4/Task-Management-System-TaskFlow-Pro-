'use strict';

/**
 * Demo data seed (opt-in, non-destructive).
 *
 *   SEED_DEMO_PASSWORD='...' npm run db:seed:demo
 *
 * Creates departments, teams, users, projects, memberships, tasks, subtasks,
 * dependencies, tags, timesheets, time entries, notifications, approvals,
 * task history, an AI recommendation and audit rows.
 *
 * Safety rules:
 *   - refuses to run without SEED_DEMO_PASSWORD (>= 8 chars);
 *   - refuses to run in production unless SEED_DEMO_FORCE=true;
 *   - refuses to run when projects already exist (idempotent by inspection);
 *   - every write happens inside one transaction.
 *
 * No production credential is hard-coded: the password comes from the
 * environment, exactly like the administrator seed.
 */

const bcrypt = require('bcryptjs');
const config = require('../../config');
const db = require('../../config/database');
const logger = require('../../config/logger');
const auditTrail = require('../../services/audit-trail.service');

const pad = (n) => String(n).padStart(2, '0');

function isoDate(offsetDays = 0) {
  const date = new Date();
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCDate(date.getUTCDate() + offsetDays);
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

function addDays(iso, days) {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

function isoDateTime(minutesFromNow = 0) {
  return new Date(Date.now() + minutesFromNow * 60_000).toISOString();
}

function currentWeekStart() {
  const date = new Date();
  date.setUTCHours(0, 0, 0, 0);
  const weekday = date.getUTCDay(); // 0 = Sunday
  date.setUTCDate(date.getUTCDate() + (weekday === 0 ? -6 : 1 - weekday));
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

async function main() {
  config.assertValid();

  if (!config.seed.demoPassword) {
    throw new Error('SEED_DEMO_PASSWORD is not set — export it before running the demo seed');
  }
  if (config.seed.demoPassword.length < 8) {
    throw new Error('SEED_DEMO_PASSWORD must be at least 8 characters');
  }
  if (config.isProduction && !config.seed.demoForce) {
    throw new Error('refusing to seed demo data in production (set SEED_DEMO_FORCE=true to override)');
  }

  const existingProject = await db.queryOne('SELECT id FROM projects LIMIT 1');
  if (existingProject) {
    logger.info('seed.demo_skipped', { reason: 'projects already exist' });
    process.stdout.write('\n  Demo data already present — nothing to do\n\n');
    return;
  }

  const admin = await db.queryOne(
    "SELECT id FROM users WHERE role IN ('admin','system_admin') AND is_active = 1 ORDER BY id LIMIT 1"
  );
  if (!admin) {
    throw new Error('no administrator found — run `npm run db:seed` first');
  }

  const passwordHash = await bcrypt.hash(
    config.seed.demoPassword,
    config.auth.bcryptRounds
  );

  const ids = { users: {}, departments: {}, teams: {}, projects: {}, tasks: {}, tags: {} };

  await db.transaction(async () => {
    // ── users ───────────────────────────────────────────────────────────────
    const demoUsers = [
      ['orgManager', 'Olivia Manager',  'org.manager@taskflow.local', 'organization_manager', 'Head of Delivery',    'EMP-001'],
      ['pm',         'Priya Menon',     'pm@taskflow.local',          'project_manager',      'Senior Project Manager', 'EMP-002'],
      ['lead',       'Liam Leader',     'lead@taskflow.local',        'team_leader',          'Engineering Lead',    'EMP-003'],
      ['dev1',       'Dev One',         'dev1@taskflow.local',        'employee',             'Backend Engineer',    'EMP-004'],
      ['dev2',       'Dev Two',         'dev2@taskflow.local',        'employee',             'Frontend Engineer',   'EMP-005'],
      ['design',     'Dana Designer',   'design@taskflow.local',      'employee',             'Product Designer',    'EMP-006'],
      ['viewer',     'Victor Viewer',   'viewer@taskflow.local',      'viewer',               'Stakeholder',         'EMP-007'],
    ];

    for (const [key, name, email, role, jobTitle, employeeCode] of demoUsers) {
      const found = await db.queryOne('SELECT id FROM users WHERE email = ?', [email]);
      if (found) {
        ids.users[key] = found.id;
        continue;
      }
      const { insertId } = await db.execute(
        `INSERT INTO users
           (name, email, password_hash, role, job_title, employee_code,
            hire_date, capacity_hours_per_week, is_active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)`,
        [name, email, passwordHash, role, jobTitle, employeeCode, isoDate(-180), 40]
      );
      ids.users[key] = insertId;
    }

    // ── departments ─────────────────────────────────────────────────────────
    const departments = [
      ['engineering', 'Engineering', 'ENG', 'Product engineering and platform.', ids.users.orgManager],
      ['product',     'Product',     'PRD', 'Product management and analysis.',  ids.users.pm],
      ['design',      'Design',      'DSN', 'Product and brand design.',         ids.users.design],
      ['quality',     'Quality',     'QA',  'Quality engineering.',              ids.users.lead],
    ];

    for (const [key, name, code, description, managerId] of departments) {
      const { insertId } = await db.execute(
        `INSERT INTO departments (name, code, description, manager_id, is_active)
         VALUES (?, ?, ?, ?, 1)`,
        [name, code, description, managerId]
      );
      ids.departments[key] = insertId;
    }

    // ── teams ───────────────────────────────────────────────────────────────
    const teams = [
      ['platform', 'Platform',        ids.departments.engineering, ids.users.lead,   'Core APIs and services.'],
      ['mobile',   'Mobile',          ids.departments.engineering, ids.users.lead,   'iOS and Android clients.'],
      ['designSystems', 'Design Systems', ids.departments.design,  ids.users.design, 'Shared UI components.'],
    ];

    for (const [key, name, departmentId, leaderId, description] of teams) {
      const { insertId } = await db.execute(
        `INSERT INTO teams (name, description, created_by, department_id, leader_id)
         VALUES (?, ?, ?, ?, ?)`,
        [name, description, admin.id, departmentId, leaderId]
      );
      ids.teams[key] = insertId;
    }

    const teamMemberships = [
      [ids.teams.platform, [ids.users.lead, ids.users.dev1, ids.users.dev2]],
      [ids.teams.mobile, [ids.users.lead, ids.users.dev2]],
      [ids.teams.designSystems, [ids.users.design, ids.users.dev1]],
    ];
    for (const [teamId, members] of teamMemberships) {
      for (const userId of members) {
        await db.execute(
          'INSERT OR IGNORE INTO team_members (team_id, user_id) VALUES (?, ?)',
          [teamId, userId]
        );
      }
    }

    // Reporting lines and department placement.
    const placements = [
      [ids.users.dev1, ids.departments.engineering, ids.users.lead],
      [ids.users.dev2, ids.departments.engineering, ids.users.lead],
      [ids.users.lead, ids.departments.engineering, ids.users.orgManager],
      [ids.users.pm, ids.departments.product, ids.users.orgManager],
      [ids.users.design, ids.departments.design, ids.users.lead],
      [ids.users.viewer, ids.departments.product, ids.users.pm],
      [ids.users.orgManager, ids.departments.engineering, null],
    ];
    for (const [userId, departmentId, managerId] of placements) {
      await db.execute(
        `UPDATE users
            SET department_id = ?, manager_id = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
          WHERE id = ?`,
        [departmentId, managerId, userId]
      );
    }

    // ── projects ────────────────────────────────────────────────────────────
    const projects = [
      ['portal', 'Customer Portal Revamp', 'PORTAL', 'Rebuild the customer-facing portal.',
       ids.departments.product, ids.users.pm, 'active', 'high', isoDate(-30), isoDate(30)],
      ['mobile', 'Mobile App v2', 'MOBILE', 'Second major release of the mobile app.',
       ids.departments.engineering, ids.users.pm, 'planning', 'medium', isoDate(7), isoDate(90)],
      ['analytics', 'Analytics Foundation', 'ANALYTICS', 'Warehouse, ETL and reporting foundation.',
       ids.departments.engineering, ids.users.orgManager, 'active', 'critical', isoDate(-45), isoDate(45)],
      ['legacy', 'Legacy Platform Sunset', 'LEGACY', 'Retire the legacy platform and exports.',
       ids.departments.engineering, ids.users.pm, 'completed', 'low', isoDate(-120), isoDate(-10)],
    ];

    for (const [key, name, code, description, departmentId, managerId, status, priority, start, end] of projects) {
      const { insertId } = await db.execute(
        `INSERT INTO projects
           (name, code, description, department_id, manager_id, status, priority,
            start_date, end_date, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [name, code, description, departmentId, managerId, status, priority, start, end, admin.id]
      );
      ids.projects[key] = insertId;
    }

    const projectMembers = [
      ['portal', [[ids.users.lead, 'lead'], [ids.users.dev1, 'member'], [ids.users.dev2, 'member'], [ids.users.design, 'member'], [ids.users.viewer, 'viewer']]],
      ['mobile', [[ids.users.lead, 'lead'], [ids.users.dev1, 'member'], [ids.users.dev2, 'member']]],
      ['analytics', [[ids.users.lead, 'lead'], [ids.users.dev1, 'member'], [ids.users.dev2, 'member']]],
      ['legacy', [[ids.users.lead, 'lead'], [ids.users.dev2, 'member']]],
    ];
    for (const [projectKey, members] of projectMembers) {
      for (const [userId, projectRole] of members) {
        await db.execute(
          `INSERT OR IGNORE INTO project_members (project_id, user_id, project_role, added_by)
           VALUES (?, ?, ?, ?)`,
          [ids.projects[projectKey], userId, projectRole, ids.users.pm]
        );
      }
    }

    // ── tags ────────────────────────────────────────────────────────────────
    for (const name of ['frontend', 'backend', 'database', 'security', 'design', 'reporting', 'urgent']) {
      await db.execute('INSERT OR IGNORE INTO tags (name) VALUES (?)', [name]);
      const row = await db.queryOne('SELECT id FROM tags WHERE name = ?', [name]);
      ids.tags[name] = row.id;
    }

    // ── tasks ───────────────────────────────────────────────────────────────
    async function addTask({
      key, title, description = null, projectId, parentId = null,
      priority = 'medium', status = 'todo', dueDate = null, startDate = null,
      estimatedHours = null, createdBy = ids.users.pm, assignedTo = null,
      teamId = null, completedAt = null,
    }) {
      const { insertId } = await db.execute(
        `INSERT INTO tasks
           (title, description, project_id, parent_task_id, priority, status,
            due_date, start_date, estimated_hours, created_by, assigned_to,
            team_id, completed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [title, description, projectId, parentId, priority, status, dueDate,
          startDate, estimatedHours, createdBy, assignedTo, teamId, completedAt]
      );
      ids.tasks[key] = insertId;
      return insertId;
    }

    const authTask = await addTask({
      key: 'authScreens', title: 'Build authentication screens',
      description: 'Login, registration and password reset screens.',
      projectId: ids.projects.portal, priority: 'high', status: 'todo',
      dueDate: isoDate(10), startDate: isoDate(2), estimatedHours: 24,
      assignedTo: ids.users.dev1, teamId: ids.teams.platform,
    });

    await addTask({
      key: 'ia', title: 'Design portal information architecture',
      description: 'Sitemap and user flows for the new portal.',
      projectId: ids.projects.portal, priority: 'high', status: 'inprogress',
      dueDate: isoDate(5), startDate: isoDate(-6), estimatedHours: 16,
      assignedTo: ids.users.design, teamId: ids.teams.designSystems,
    });

    await addTask({
      key: 'revocation', title: 'Implement session revocation',
      description: 'Revoke sessions on logout and password change.',
      projectId: ids.projects.portal, priority: 'medium', status: 'in_review',
      dueDate: isoDate(12), startDate: isoDate(-2), estimatedHours: 12,
      assignedTo: ids.users.dev1, teamId: ids.teams.platform,
    });

    await addTask({
      key: 'a11y', title: 'Accessibility audit',
      description: 'WCAG 2.2 AA review of the portal.',
      projectId: ids.projects.portal, priority: 'medium', status: 'backlog',
      dueDate: isoDate(20), estimatedHours: 8,
      assignedTo: ids.users.design, teamId: ids.teams.designSystems,
    });

    await addTask({
      key: 'apiReview', title: 'API contract review',
      description: 'Review the portal API contract before implementation.',
      projectId: ids.projects.portal, priority: 'medium', status: 'completed',
      dueDate: isoDate(-2), startDate: isoDate(-8), estimatedHours: 6,
      assignedTo: ids.users.lead, teamId: ids.teams.platform,
      completedAt: isoDateTime(-60 * 30),
    });

    await addTask({
      key: 'loginForm', title: 'Login form',
      description: 'Email/password login form with validation.',
      projectId: ids.projects.portal, parentId: authTask, priority: 'high',
      status: 'inprogress', dueDate: isoDate(6), startDate: isoDate(1),
      estimatedHours: 10, assignedTo: ids.users.dev2, teamId: ids.teams.platform,
    });

    await addTask({
      key: 'resetFlow', title: 'Password reset flow',
      description: 'Request and confirm password reset.',
      projectId: ids.projects.portal, parentId: authTask, priority: 'medium',
      status: 'todo', dueDate: isoDate(8), estimatedHours: 8,
      assignedTo: ids.users.dev2, teamId: ids.teams.platform,
    });

    await addTask({
      key: 'offline', title: 'Spike: offline sync',
      description: 'Evaluate offline-first sync strategies.',
      projectId: ids.projects.mobile, priority: 'high', status: 'blocked',
      dueDate: isoDate(15), startDate: isoDate(-4), estimatedHours: 20,
      assignedTo: ids.users.dev1, teamId: ids.teams.mobile,
    });

    await addTask({
      key: 'push', title: 'Push notification service',
      description: 'Delivery service for mobile push notifications.',
      projectId: ids.projects.mobile, priority: 'high', status: 'todo',
      dueDate: isoDate(25), estimatedHours: 16,
      assignedTo: ids.users.dev2, teamId: ids.teams.mobile,
    });

    await addTask({
      key: 'starSchema', title: 'Star schema design',
      description: 'Dimensional model for delivery analytics.',
      projectId: ids.projects.analytics, priority: 'critical', status: 'completed',
      dueDate: isoDate(-5), startDate: isoDate(-20), estimatedHours: 12,
      assignedTo: ids.users.lead, completedAt: isoDateTime(-60 * 72),
    });

    await addTask({
      key: 'etl', title: 'ETL incremental load',
      description: 'Incremental loads with idempotent checkpoints.',
      projectId: ids.projects.analytics, priority: 'critical', status: 'inprogress',
      dueDate: isoDate(9), startDate: isoDate(-3), estimatedHours: 30,
      assignedTo: ids.users.dev1,
    });

    await addTask({
      key: 'dashboardQuery', title: 'Dashboard query optimisation',
      description: 'Bring dashboard p95 under 400 ms.',
      projectId: ids.projects.analytics, priority: 'high', status: 'todo',
      dueDate: isoDate(14), estimatedHours: 10,
      assignedTo: ids.users.dev1,
    });

    await addTask({
      key: 'archiveExports', title: 'Archive legacy exports',
      projectId: ids.projects.legacy, priority: 'low', status: 'completed',
      dueDate: isoDate(-20), estimatedHours: 4,
      assignedTo: ids.users.dev2, completedAt: isoDateTime(-60 * 24 * 15),
    });

    await addTask({
      key: 'decommission', title: 'Decommission old API',
      projectId: ids.projects.legacy, priority: 'medium', status: 'cancelled',
      dueDate: isoDate(-15), estimatedHours: 6,
      assignedTo: ids.users.lead,
    });

    // ── task tags ───────────────────────────────────────────────────────────
    const tagAssignments = [
      ['authScreens', ['frontend', 'security']],
      ['revocation', ['backend', 'security']],
      ['ia', ['design']],
      ['etl', ['backend', 'database']],
      ['dashboardQuery', ['database', 'reporting']],
      ['offline', ['urgent']],
    ];
    for (const [taskKey, tags] of tagAssignments) {
      for (const tag of tags) {
        await db.execute(
          'INSERT OR IGNORE INTO task_tags (task_id, tag_id) VALUES (?, ?)',
          [ids.tasks[taskKey], ids.tags[tag]]
        );
      }
    }

    // ── dependencies (finish-to-start) ──────────────────────────────────────
    const dependencies = [
      ['authScreens', 'ia'],
      ['revocation', 'authScreens'],
      ['etl', 'starSchema'],
      ['dashboardQuery', 'etl'],
      ['push', 'offline'],
    ];
    for (const [taskKey, prerequisiteKey] of dependencies) {
      await db.execute(
        `INSERT INTO task_dependencies (task_id, depends_on_task_id, created_by)
         VALUES (?, ?, ?)`,
        [ids.tasks[taskKey], ids.tasks[prerequisiteKey], ids.users.pm]
      );
    }

    // ── timesheets and time entries ─────────────────────────────────────────
    const weekStart = currentWeekStart();
    const weekEnd = addDays(weekStart, 6);

    const { insertId: submittedSheet } = await db.execute(
      `INSERT INTO timesheets (user_id, week_start, week_end, status, submitted_at)
       VALUES (?, ?, ?, 'submitted', ?)`,
      [ids.users.dev1, weekStart, weekEnd, isoDateTime(-120)]
    );

    const { insertId: approvedSheet } = await db.execute(
      `INSERT INTO timesheets (user_id, week_start, week_end, status, submitted_at,
                               reviewed_by, reviewed_at, review_comment)
       VALUES (?, ?, ?, 'approved', ?, ?, ?, ?)`,
      [ids.users.dev2, addDays(weekStart, -7), addDays(weekStart, -1),
        isoDateTime(-60 * 24 * 8), ids.users.pm, isoDateTime(-60 * 24 * 7), 'Approved.']
    );

    const timeEntries = [
      [ids.users.dev1, ids.tasks.etl, ids.projects.analytics, submittedSheet, isoDate(-2), 480, 'Incremental load work', 'submitted'],
      [ids.users.dev1, ids.tasks.dashboardQuery, ids.projects.analytics, submittedSheet, isoDate(-1), 300, 'Query profiling', 'submitted'],
      [ids.users.dev2, ids.tasks.loginForm, ids.projects.portal, approvedSheet, addDays(weekStart, -7), 420, 'Login form implementation', 'approved'],
      [ids.users.dev2, ids.tasks.resetFlow, ids.projects.portal, approvedSheet, addDays(weekStart, -6), 240, 'Reset flow wiring', 'approved'],
    ];
    for (const [userId, taskId, projectId, sheetId, entryDate, minutes, description, status] of timeEntries) {
      await db.execute(
        `INSERT INTO time_entries
           (user_id, task_id, project_id, timesheet_id, entry_date, minutes,
            description, status, approved_by, approved_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [userId, taskId, projectId, sheetId, entryDate, minutes, description, status,
          status === 'approved' ? ids.users.pm : null,
          status === 'approved' ? isoDateTime(-60 * 24 * 7) : null]
      );
    }

    // One running timer, demonstrating the "at most one per user" index.
    await db.execute(
      `INSERT INTO time_entries
         (user_id, task_id, project_id, entry_date, started_at, description, status)
       VALUES (?, ?, ?, ?, ?, ?, 'draft')`,
      [ids.users.dev2, ids.tasks.push, ids.projects.mobile, isoDate(0), isoDateTime(-45), 'Push service spike']
    );

    // ── task history ────────────────────────────────────────────────────────
    const history = [
      [ids.tasks.revocation, ids.users.dev1, 'status_changed', 'status', 'todo', 'in_review'],
      [ids.tasks.authScreens, ids.users.pm, 'assigned', 'assigned_to', null, String(ids.users.dev1)],
      [ids.tasks.etl, ids.users.dev1, 'status_changed', 'status', 'todo', 'inprogress'],
    ];
    for (const [taskId, userId, action, field, oldValue, newValue] of history) {
      await db.execute(
        `INSERT INTO task_history (task_id, changed_by, action, field_name, old_value, new_value)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [taskId, userId, action, field, oldValue, newValue]
      );
    }

    // ── notification preferences and notifications ──────────────────────────
    const channels = ['in_app', 'email'];
    const events = ['assigned', 'deadline_approaching', 'comment', 'approval_request'];
    for (const userId of Object.values(ids.users)) {
      for (const channel of channels) {
        for (const eventType of events) {
          await db.execute(
            `INSERT OR IGNORE INTO notification_preferences (user_id, channel, event_type, enabled)
             VALUES (?, ?, ?, 1)`,
            [userId, channel, eventType]
          );
        }
      }
    }

    const notifications = [
      [ids.users.dev1, ids.tasks.authScreens, 'You were assigned "Build authentication screens".', 'assigned', 'demo:assigned:authScreens'],
      [ids.users.pm, ids.tasks.revocation, 'A task is awaiting your approval.', 'approval_request', 'demo:approval:revocation'],
      [ids.users.design, ids.tasks.a11y, 'Deadline approaching for "Accessibility audit".', 'deadline_approaching', 'demo:deadline:a11y'],
    ];
    for (const [userId, taskId, message, type, dedupeKey] of notifications) {
      await db.execute(
        `INSERT OR IGNORE INTO notifications
           (user_id, task_id, entity_type, entity_id, message, type, dedupe_key)
         VALUES (?, ?, 'task', ?, ?, ?, ?)`,
        [userId, taskId, taskId, message, type, dedupeKey]
      );
    }

    // ── approval workflow ───────────────────────────────────────────────────
    await db.execute(
      `INSERT INTO task_approvals
         (entity_type, entity_id, requested_by, approver_id, status, request_note)
       VALUES ('task', ?, ?, ?, 'pending', 'Session revocation is ready for review.')`,
      [ids.tasks.revocation, ids.users.dev1, ids.users.pm]
    );

    // ── AI recommendation (human review required) ───────────────────────────
    await db.execute(
      `INSERT INTO ai_recommendations
         (kind, project_id, requested_by, model, prompt_version, input_hash,
          output_json, status)
       VALUES ('priority', ?, ?, 'demo-model', 'v1', ?, ?, 'pending')`,
      [
        ids.projects.portal,
        ids.users.pm,
        'demo-seed-input-hash',
        JSON.stringify({
          recommendations: [
            { task: 'Build authentication screens', priority: 'critical', reason: 'On the critical path and blocks session revocation.' },
            { task: 'Accessibility audit', priority: 'high', reason: 'Required before the portal release gate.' },
          ],
        }),
      ]
    );

    // ── audit trail ─────────────────────────────────────────────────────────
    // Written through the hash-chain service so the demo database verifies
    // from the first record, exactly like production data.
    const audit = [
      { actorId: admin.id, action: 'login', entityType: 'user', entityId: admin.id },
      { actorId: ids.users.pm, action: 'project_created', entityType: 'project', entityId: ids.projects.portal },
      { actorId: ids.users.pm, action: 'task_created', entityType: 'task', entityId: ids.tasks.authScreens },
      {
        actorId: ids.users.dev1,
        action: 'task_status_changed',
        entityType: 'task',
        entityId: ids.tasks.revocation,
        oldValues: { status: 'todo' },
        newValues: { status: 'inprogress' },
      },
    ];
    for (const entry of audit) {
      await auditTrail.record({ ...entry, req: null });
    }
  });

  const counts = await db.queryOne(
    `SELECT (SELECT COUNT(*) FROM departments)      AS departments,
            (SELECT COUNT(*) FROM teams)            AS teams,
            (SELECT COUNT(*) FROM users)            AS users,
            (SELECT COUNT(*) FROM projects)         AS projects,
            (SELECT COUNT(*) FROM tasks)            AS tasks,
            (SELECT COUNT(*) FROM task_dependencies) AS dependencies,
            (SELECT COUNT(*) FROM time_entries)     AS time_entries`
  );

  logger.info('seed.demo_created', counts);
  process.stdout.write(
    `\n  Demo data created\n` +
    `    departments   ${counts.departments}\n` +
    `    teams         ${counts.teams}\n` +
    `    users         ${counts.users}\n` +
    `    projects      ${counts.projects}\n` +
    `    tasks         ${counts.tasks}\n` +
    `    dependencies  ${counts.dependencies}\n` +
    `    time entries  ${counts.time_entries}\n\n` +
    `  Demo accounts use SEED_DEMO_PASSWORD (see .env).\n` +
    `  Example: pm@taskflow.local / your SEED_DEMO_PASSWORD\n\n`
  );
}

main()
  .catch((error) => {
    logger.error('seed.demo_failed', { message: error.message, errcode: error.errcode });
    process.stderr.write(`\n  Demo seed failed: ${error.message}\n\n`);
    process.exit(1);
  })
  .finally(async () => {
    await db.close().catch(() => {});
  });
