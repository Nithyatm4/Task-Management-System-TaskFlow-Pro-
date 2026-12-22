'use strict';

/**
 * Database verification (SQLite).
 *
 *   npm run db:verify
 *
 * Prints everything Phase 0 could not check because the original application
 * could not connect: engine and file, schema inventory, foreign keys, indexes,
 * the format of stored password hashes, integrity and constraint coverage.
 *
 * Read-only: it never writes.
 */

const fs = require('fs');
const config = require('../config');
const db = require('../config/database');
const logger = require('../config/logger');

const EXPECTED_INDEXES = [
  ['tasks', 'idx_tasks_status'],
  ['tasks', 'idx_tasks_due_date'],
  ['tasks', 'idx_tasks_assignee_status'],
  ['tasks', 'idx_tasks_team'],
  ['tasks', 'idx_tasks_creator'],
  ['tasks', 'idx_tasks_project_status'],
  ['tasks', 'idx_tasks_parent'],
  ['notifications', 'idx_notif_user_read'],
  ['notifications', 'uq_notif_dedupe'],
  ['activity_logs', 'idx_actlog_created'],
  ['comments', 'idx_comments_task'],
  ['attachments', 'idx_attachments_task'],
  ['teams', 'uq_teams_name'],
  ['users', 'uq_users_email'],
  ['projects', 'uq_projects_code'],
  ['projects', 'idx_projects_status'],
  ['projects', 'idx_projects_manager'],
  ['departments', 'uq_departments_code'],
  ['task_dependencies', 'idx_task_dependencies_dep'],
  ['time_entries', 'idx_time_entries_user_date'],
  ['time_entries', 'uq_time_entries_running'],
  ['audit_logs', 'idx_audit_logs_entity'],
  ['project_milestones', 'idx_milestones_project'],
  ['project_milestones', 'idx_milestones_due'],
  ['ai_recommendations', 'idx_ai_recommendations_requester'],
];

const EXPECTED_ROLES = [
  'system_admin',
  'organization_manager',
  'project_manager',
  'team_leader',
  'employee',
  'viewer',
];

const EXPECTED_VIEWS = [
  'v_project_progress',
  'v_employee_workload',
  'v_timesheet_summary',
  'v_task_dependency_status',
  'v_project_members_detail',
];

const EXPECTED_TRIGGERS = [
  'trg_audit_logs_no_update',
  'trg_audit_logs_no_delete',
  'trg_task_dependencies_no_cycle_insert',
  'trg_tasks_completion_requires_dependencies',
  'trg_tasks_parent_no_cycle',
  'trg_tasks_assignee_is_member_insert',
  'trg_projects_manager_membership_insert',
  'trg_project_members_keep_manager_delete',
  'trg_users_keep_last_admin_update',
];

/** Columns that must be NOT NULL for the application to behave correctly. */
const NOT_NULL_EXPECTED = [
  ['tasks', 'status'],
  ['tasks', 'priority'],
  ['users', 'role'],
  ['users', 'is_active'],
  ['notifications', 'is_read'],
  ['projects', 'manager_id'],
  ['project_members', 'project_id'],
  ['time_entries', 'user_id'],
  ['audit_logs', 'action'],
  ['task_approvals', 'status'],
];

function line(label, value) {
  process.stdout.write(`  ${label.padEnd(22)} ${value}\n`);
}

/** Table names come from the fixed EXPECTED_TABLES allow-list, never from user input. */
function quoteIdent(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

async function main() {
  config.assertValid();

  process.stdout.write('\n  TaskFlow Pro — database verification\n\n');

  const probe = await db.probe();
  const fileExists = probe.file !== ':memory:' && fs.existsSync(probe.file);
  const fileSize = fileExists ? fs.statSync(probe.file).size : 0;

  line('engine', probe.engine);
  line('file', probe.file);
  line('size', fileExists ? formatBytes(fileSize) : '(in memory)');
  line('server version', probe.version);
  line('latency', `${probe.latencyMs} ms`);

  const journal = await db.queryOne('PRAGMA journal_mode');
  const pageSize = await db.queryOne('PRAGMA page_size');
  line('journal mode', journal.journal_mode);
  line('page size', `${pageSize.page_size} bytes`);

  // ── tables ────────────────────────────────────────────────────────────────
  process.stdout.write('\n  Tables\n');
  const tables = await db.query(
    `SELECT name FROM sqlite_master
      WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
      ORDER BY name`
  );
  const present = new Set(tables.map((table) => table.name));

  for (const table of tables) {
    const count = await db.queryOne(`SELECT COUNT(*) AS n FROM ${quoteIdent(table.name)}`);
    process.stdout.write(`    ✓ ${table.name.padEnd(20)} ${count.n} row(s)\n`);
  }

  const missing = db.EXPECTED_TABLES.filter((table) => !present.has(table));
  if (missing.length) {
    process.stdout.write(`    ✗ missing: ${missing.join(', ')}\n`);
  }

  // ── foreign keys ──────────────────────────────────────────────────────────
  process.stdout.write('\n  Foreign keys\n');
  let foreignKeyCount = 0;
  for (const table of tables) {
    const keys = await db.query('SELECT * FROM pragma_foreign_key_list(?)', [table.name]);
    for (const key of keys) {
      foreignKeyCount += 1;
      process.stdout.write(
        `    ${table.name}.${key.from} → ${key.table}.${key.to}  (on delete ${key.on_delete})\n`
      );
    }
  }
  if (foreignKeyCount === 0) process.stdout.write('    (none)\n');

  // ── indexes ───────────────────────────────────────────────────────────────
  process.stdout.write('\n  Expected indexes\n');
  const indexByName = new Map();
  for (const table of tables) {
    const indexes = await db.query('SELECT name, "unique" FROM pragma_index_list(?)', [table.name]);
    for (const index of indexes) {
      indexByName.set(`${table.name}.${index.name}`, Boolean(index.unique));
    }
  }

  const missingIndexes = [];
  for (const [table, index] of EXPECTED_INDEXES) {
    const found = indexByName.get(`${table}.${index}`);
    if (found === undefined) missingIndexes.push(`${table}.${index}`);
    const suffix = found ? ' (unique)' : '';
    process.stdout.write(`    ${found !== undefined ? '✓' : '✗'} ${table}.${index}${suffix}\n`);
  }

  // ── RBAC reference data ───────────────────────────────────────────────────
  process.stdout.write('\n  RBAC reference data\n');
  const roleRows = await db.query('SELECT code FROM roles ORDER BY rank');
  const roleCodes = new Set(roleRows.map((row) => row.code));
  const missingRoles = EXPECTED_ROLES.filter((role) => !roleCodes.has(role));
  for (const role of EXPECTED_ROLES) {
    process.stdout.write(`    ${roleCodes.has(role) ? '✓' : '✗'} ${role}\n`);
  }

  const rbac = await db.queryOne(
    `SELECT (SELECT COUNT(*) FROM permissions)      AS permissions,
            (SELECT COUNT(*) FROM role_permissions) AS grants`
  );
  line('permissions', rbac.permissions);
  line('grants', rbac.grants);

  // ── views / triggers ──────────────────────────────────────────────────────
  const objectNames = new Set(
    (await db.query("SELECT name FROM sqlite_master WHERE type IN ('view','trigger')"))
      .map((row) => row.name)
  );

  process.stdout.write('\n  Reporting views\n');
  const missingViews = EXPECTED_VIEWS.filter((view) => !objectNames.has(view));
  for (const view of EXPECTED_VIEWS) {
    process.stdout.write(`    ${objectNames.has(view) ? '✓' : '✗'} ${view}\n`);
  }

  process.stdout.write('\n  Business-rule triggers\n');
  const missingTriggers = EXPECTED_TRIGGERS.filter((trigger) => !objectNames.has(trigger));
  for (const trigger of EXPECTED_TRIGGERS) {
    process.stdout.write(`    ${objectNames.has(trigger) ? '✓' : '✗'} ${trigger}\n`);
  }

  // ── constraint coverage ───────────────────────────────────────────────────
  process.stdout.write('\n  NOT NULL coverage\n');
  const nullable = [];
  for (const [table, column] of NOT_NULL_EXPECTED) {
    const columns = await db.query('SELECT name, "notnull" AS required FROM pragma_table_info(?)', [
      table,
    ]);
    const match = columns.find((entry) => entry.name === column);
    const required = Boolean(match?.required);
    if (!required) nullable.push(`${table}.${column}`);
    process.stdout.write(`    ${required ? '✓' : '✗'} ${table}.${column}\n`);
  }

  // ── account data ──────────────────────────────────────────────────────────
  process.stdout.write('\n  Account data\n');
  const counts = await db.queryOne(
    `SELECT COUNT(*) AS users,
            SUM(CASE WHEN role IN ('admin','system_admin') AND is_active = 1 THEN 1 ELSE 0 END) AS admins,
            SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END) AS activeUsers
       FROM users`
  );
  line(
    'users',
    `${counts.users} total, ${counts.activeUsers ?? 0} active, ${counts.admins ?? 0} admin`
  );

  const hashes = await db.query('SELECT password_hash FROM users LIMIT 20');
  const formats = new Set(hashes.map((row) => String(row.password_hash).slice(0, 4)));
  line('hash prefixes', formats.size ? [...formats].join(', ') : '(no users)');

  const bcryptish = [...formats].every(
    (prefix) => prefix.startsWith('$2a') || prefix.startsWith('$2b') || prefix.startsWith('$2y')
  );
  if (formats.size && !bcryptish) {
    process.stdout.write(
      '    ⚠ some hashes are not bcrypt — those accounts cannot sign in until reset\n'
    );
  }

  // ── integrity ─────────────────────────────────────────────────────────────
  process.stdout.write('\n  Integrity\n');
  const integrity = await db.queryOne('PRAGMA integrity_check');
  line('integrity check', integrity.integrity_check);

  const fkViolations = await db.query('PRAGMA foreign_key_check');
  line('foreign keys', fkViolations.length ? `${fkViolations.length} violation(s)` : 'ok');

  const problems =
    missing.length +
    missingIndexes.length +
    missingRoles.length +
    missingViews.length +
    missingTriggers.length +
    nullable.length +
    fkViolations.length +
    (integrity.integrity_check === 'ok' ? 0 : 1);

  process.stdout.write(
    problems === 0
      ? '\n  Verification complete — no problems found\n\n'
      : `\n  Verification complete — ${problems} problem(s) found\n\n`
  );

  if (problems > 0) process.exitCode = 1;
}

main()
  .catch((error) => {
    logger.error('verify.failed', { message: error.message, errcode: error.errcode });
    process.stderr.write(`\n  Verification failed: ${error.message}\n\n`);
    process.exit(1);
  })
  .finally(async () => {
    await db.close().catch(() => {});
  });
