'use strict';

/**
 * Data access for time tracking and workload.
 *
 * All SQL about `time_entries`, `timesheets`, task estimates and user capacity
 * lives here. The unique partial index `uq_time_entries_running` is the final
 * guard against two running timers for the same user; the service translates
 * the resulting constraint error into a domain error.
 */

const db = require('../../config/database');

const ENTRY_SELECT = `
  SELECT te.id, te.user_id, te.task_id, te.project_id, te.timesheet_id,
         te.entry_date, te.started_at, te.ended_at, te.minutes, te.description,
         te.billable, te.status, te.approved_by, te.approved_at,
         te.created_at, te.updated_at,
         u.name  AS user_name,
         t.title AS task_title,
         p.name  AS project_name,
         ab.name AS approved_by_name
    FROM time_entries te
    JOIN users u        ON u.id = te.user_id
    LEFT JOIN tasks t   ON t.id = te.task_id
    LEFT JOIN projects p ON p.id = te.project_id
    LEFT JOIN users ab  ON ab.id = te.approved_by`;

const TIMESHEET_SELECT = `
  SELECT ts.id, ts.user_id, ts.week_start, ts.week_end, ts.status,
         ts.submitted_at, ts.reviewed_by, ts.reviewed_at, ts.review_comment,
         ts.created_at, ts.updated_at,
         u.name AS user_name,
         r.name AS reviewed_by_name,
         (SELECT COUNT(*) FROM time_entries te WHERE te.timesheet_id = ts.id) AS entry_count,
         (SELECT COALESCE(SUM(te.minutes), 0) FROM time_entries te WHERE te.timesheet_id = ts.id) AS total_minutes
    FROM timesheets ts
    JOIN users u       ON u.id = ts.user_id
    LEFT JOIN users r  ON r.id = ts.reviewed_by`;

const ENTRY_COLUMNS = {
  minutes: 'minutes',
  description: 'description',
  billable: 'billable',
  task_id: 'task_id',
  project_id: 'project_id',
  timesheet_id: 'timesheet_id',
};

const TIMESHEET_COLUMNS = {
  status: 'status',
  submitted_at: 'submitted_at',
  reviewed_by: 'reviewed_by',
  reviewed_at: 'reviewed_at',
  review_comment: 'review_comment',
};

// ── entries ─────────────────────────────────────────────────────────────────

async function findRunning(userId) {
  return db.queryOne(
    `${ENTRY_SELECT}
      WHERE te.user_id = ? AND te.started_at IS NOT NULL
        AND te.ended_at IS NULL AND te.minutes IS NULL
      ORDER BY te.started_at DESC
      LIMIT 1`,
    [userId]
  );
}

async function findEntry(id) {
  return db.queryOne(`${ENTRY_SELECT} WHERE te.id = ?`, [id]);
}

async function listEntries({ userId, taskId, projectId, from, to, status, billable, limit = 50, offset = 0 } = {}) {
  const conditions = [];
  const params = [];

  if (userId) { conditions.push('te.user_id = ?'); params.push(userId); }
  if (taskId) { conditions.push('te.task_id = ?'); params.push(taskId); }
  if (projectId) { conditions.push('te.project_id = ?'); params.push(projectId); }
  if (from) { conditions.push('te.entry_date >= ?'); params.push(from); }
  if (to) { conditions.push('te.entry_date <= ?'); params.push(to); }
  if (status) { conditions.push('te.status = ?'); params.push(status); }
  if (billable !== undefined && billable !== null) { conditions.push('te.billable = ?'); params.push(billable ? 1 : 0); }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = await db.query(
    `${ENTRY_SELECT} ${where}
      ORDER BY te.entry_date DESC, te.started_at DESC, te.id DESC
      LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );
  const total = await db.queryOne(
    `SELECT COUNT(*) AS n FROM time_entries te ${where}`,
    params
  );
  return { rows, total: Number(total?.n || 0) };
}

async function createEntry(fields) {
  const result = await db.execute(
    `INSERT INTO time_entries
       (user_id, task_id, project_id, timesheet_id, entry_date, started_at, ended_at,
        minutes, description, billable, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      fields.user_id,
      fields.task_id ?? null,
      fields.project_id ?? null,
      fields.timesheet_id ?? null,
      fields.entry_date,
      fields.started_at ?? null,
      fields.ended_at ?? null,
      fields.minutes ?? null,
      fields.description ?? null,
      fields.billable ? 1 : 0,
      fields.status || 'draft',
    ]
  );
  return result.insertId;
}

/**
 * Create an entry and its weekly timesheet atomically. A submitted or approved
 * timesheet is immutable: the transaction refuses new entries for that week.
 */
async function createEntryForWeek(fields, weekStart, weekEnd) {
  return db.transaction(async (handle) => {
    let sheet = handle.prepare(
      'SELECT * FROM timesheets WHERE user_id = ? AND week_start = ?'
    ).get(fields.user_id, weekStart);

    if (!sheet) {
      const inserted = handle.prepare(
        `INSERT INTO timesheets (user_id, week_start, week_end, status)
         VALUES (?, ?, ?, 'draft')`
      ).run(fields.user_id, weekStart, weekEnd);
      sheet = { id: Number(inserted.lastInsertRowid), status: 'draft' };
    }

    if (sheet.status === 'submitted' || sheet.status === 'approved') {
      const error = new Error('Timesheet is locked');
      error.code = 'TIMESHEET_LOCKED';
      throw error;
    }

    const result = handle.prepare(
      `INSERT INTO time_entries
         (user_id, task_id, project_id, timesheet_id, entry_date, started_at, ended_at,
          minutes, description, billable, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft')`
    ).run(
      fields.user_id,
      fields.task_id ?? null,
      fields.project_id ?? null,
      sheet.id,
      fields.entry_date,
      fields.started_at ?? null,
      fields.ended_at ?? null,
      fields.minutes ?? null,
      fields.description ?? null,
      fields.billable ? 1 : 0
    );

    return Number(result.lastInsertRowid);
  });
}

async function updateEntry(id, changes) {
  const sets = [];
  const params = [];
  for (const [key, value] of Object.entries(changes)) {
    const column = ENTRY_COLUMNS[key];
    if (!column) continue;
    sets.push(`${column} = ?`);
    params.push(key === 'billable' ? (value ? 1 : 0) : value);
  }
  if (!sets.length) return 0;
  const result = await db.execute(
    `UPDATE time_entries SET ${sets.join(', ')}, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`,
    [...params, id]
  );
  return result.affectedRows;
}

async function deleteEntry(id) {
  const result = await db.execute('DELETE FROM time_entries WHERE id = ?', [id]);
  return result.affectedRows;
}

async function stopTimer(userId, entryId, endedAt, minutes) {
  const result = await db.execute(
    `UPDATE time_entries
        SET ended_at = ?, minutes = ?, status = 'draft',
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE id = ? AND user_id = ? AND ended_at IS NULL AND minutes IS NULL`,
    [endedAt, minutes, entryId, userId]
  );
  return result.affectedRows;
}

// ── timesheets ──────────────────────────────────────────────────────────────

async function findTimesheet(id) {
  return db.queryOne(`${TIMESHEET_SELECT} WHERE ts.id = ?`, [id]);
}

async function findTimesheetByUserWeek(userId, weekStart) {
  return db.queryOne(
    `${TIMESHEET_SELECT} WHERE ts.user_id = ? AND ts.week_start = ?`,
    [userId, weekStart]
  );
}

async function createTimesheet({ userId, weekStart, weekEnd }) {
  const result = await db.execute(
    `INSERT INTO timesheets (user_id, week_start, week_end, status)
     VALUES (?, ?, ?, 'draft')`,
    [userId, weekStart, weekEnd]
  );
  return result.insertId;
}

async function ensureTimesheet(userId, weekStart, weekEnd) {
  const existing = await findTimesheetByUserWeek(userId, weekStart);
  if (existing) return existing;
  const id = await createTimesheet({ userId, weekStart, weekEnd });
  return findTimesheet(id);
}

async function listTimesheets({ userId, status, from, to, weekStart, limit = 50, offset = 0 } = {}) {
  const conditions = [];
  const params = [];

  if (userId) { conditions.push('ts.user_id = ?'); params.push(userId); }
  if (status) { conditions.push('ts.status = ?'); params.push(status); }
  if (weekStart) { conditions.push('ts.week_start = ?'); params.push(weekStart); }
  if (from) { conditions.push('ts.week_end >= ?'); params.push(from); }
  if (to) { conditions.push('ts.week_start <= ?'); params.push(to); }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = await db.query(
    `${TIMESHEET_SELECT} ${where}
      ORDER BY ts.week_start DESC, ts.user_id
      LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );
  const total = await db.queryOne(
    `SELECT COUNT(*) AS n FROM timesheets ts ${where}`,
    params
  );
  return { rows, total: Number(total?.n || 0) };
}

async function listTimesheetEntries(timesheetId) {
  return db.query(
    `${ENTRY_SELECT} WHERE te.timesheet_id = ? ORDER BY te.entry_date, te.id`,
    [timesheetId]
  );
}

async function submitTimesheet(timesheetId) {
  return db.transaction(async (handle) => {
    const now = new Date().toISOString();
    const updated = handle.prepare(
      `UPDATE timesheets
          SET status = 'submitted', submitted_at = ?, reviewed_by = NULL,
              reviewed_at = NULL, review_comment = NULL,
              updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE id = ? AND status IN ('draft','rejected')`
    ).run(now, timesheetId);

    if (!updated.changes) return 0;

    handle.prepare(
      `UPDATE time_entries
          SET status = 'submitted',
              updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE timesheet_id = ?`
    ).run(timesheetId);

    return updated.changes;
  });
}

async function reviewTimesheet(timesheetId, status, reviewerId, comment) {
  return db.transaction(async (handle) => {
    const now = new Date().toISOString();
    const updated = handle.prepare(
      `UPDATE timesheets
          SET status = ?, reviewed_by = ?, reviewed_at = ?, review_comment = ?,
              updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE id = ? AND status = 'submitted'`
    ).run(status, reviewerId, now, comment ?? null, timesheetId);

    if (!updated.changes) return 0;

    if (status === 'approved') {
      handle.prepare(
        `UPDATE time_entries
            SET status = 'approved', approved_by = ?, approved_at = ?,
                updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
          WHERE timesheet_id = ?`
      ).run(reviewerId, now, timesheetId);
    } else {
      handle.prepare(
        `UPDATE time_entries
            SET status = 'rejected', approved_by = NULL, approved_at = NULL,
                updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
          WHERE timesheet_id = ?`
      ).run(timesheetId);
    }

    return updated.changes;
  });
}

async function monthTotals(userId, from, to) {
  const conditions = ['entry_date BETWEEN ? AND ?'];
  const params = [from, to];
  if (userId) { conditions.push('user_id = ?'); params.push(userId); }
  const row = await db.queryOne(
    `SELECT COUNT(*) AS entry_count,
            COALESCE(SUM(minutes), 0) AS total_minutes,
            COUNT(DISTINCT entry_date) AS days_logged,
            COUNT(DISTINCT timesheet_id) AS weeks_logged
       FROM time_entries
      WHERE ${conditions.join(' AND ')}`,
    params
  );
  return row || { entry_count: 0, total_minutes: 0, days_logged: 0, weeks_logged: 0 };
}

// ── tasks / projects / users (read-only cross-module lookups) ───────────────

async function findTask(taskId) {
  return db.queryOne(
    `SELECT id, title, status, priority, assigned_to, created_by, project_id,
            archived_at, estimated_hours, start_date, due_date
       FROM tasks WHERE id = ?`,
    [taskId]
  );
}

async function findProject(projectId) {
  return db.queryOne(
    'SELECT id, name, status, archived_at FROM projects WHERE id = ?',
    [projectId]
  );
}

async function isProjectMember(userId, projectId) {
  const row = await db.queryOne(
    'SELECT 1 AS ok FROM project_members WHERE project_id = ? AND user_id = ?',
    [projectId, userId]
  );
  return Boolean(row);
}

async function findUser(userId) {
  return db.queryOne(
    'SELECT id, name, email, role, is_active, capacity_hours_per_week, department_id FROM users WHERE id = ?',
    [userId]
  );
}

async function listActiveUsers({ departmentId, teamId, projectId, userIds, userId } = {}) {
  const conditions = ['u.is_active = 1'];
  const params = [];

  if (userId) { conditions.push('u.id = ?'); params.push(userId); }
  if (departmentId) { conditions.push('u.department_id = ?'); params.push(departmentId); }
  if (teamId) {
    conditions.push('EXISTS (SELECT 1 FROM team_members tm WHERE tm.user_id = u.id AND tm.team_id = ?)');
    params.push(teamId);
  }
  if (projectId) {
    conditions.push('EXISTS (SELECT 1 FROM project_members pm WHERE pm.user_id = u.id AND pm.project_id = ?)');
    params.push(projectId);
  }
  if (Array.isArray(userIds)) {
    if (!userIds.length) return [];
    conditions.push(`u.id IN (${userIds.map(() => '?').join(',')})`);
    params.push(...userIds);
  }

  return db.query(
    `SELECT u.id, u.name, u.email, u.role, u.capacity_hours_per_week,
            u.department_id, d.name AS department_name
       FROM users u
       LEFT JOIN departments d ON d.id = u.department_id
      WHERE ${conditions.join(' AND ')}
      ORDER BY u.name`,
    params
  );
}

async function listOpenTasks(userIds) {
  if (!userIds.length) return [];
  return db.query(
    `SELECT t.id, t.title, t.status, t.priority, t.estimated_hours,
            t.start_date, t.due_date, t.project_id, t.assigned_to,
            p.name AS project_name
       FROM tasks t
       LEFT JOIN projects p ON p.id = t.project_id
      WHERE t.assigned_to IN (${userIds.map(() => '?').join(',')})
        AND t.status NOT IN ('completed','done','cancelled')
        AND t.archived_at IS NULL
      ORDER BY CASE t.priority
                 WHEN 'critical' THEN 0 WHEN 'high' THEN 1
                 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 ELSE 4 END,
               t.due_date IS NULL, t.due_date, t.id`,
    userIds
  );
}

async function minutesByUser(from, to, userIds) {
  if (!userIds.length) return [];
  return db.query(
    `SELECT user_id, COALESCE(SUM(minutes), 0) AS minutes, COUNT(*) AS entries
       FROM time_entries
      WHERE entry_date BETWEEN ? AND ?
        AND user_id IN (${userIds.map(() => '?').join(',')})
      GROUP BY user_id`,
    [from, to, ...userIds]
  );
}

async function minutesByUserDay(from, to, userIds) {
  if (!userIds.length) return [];
  return db.query(
    `SELECT user_id, entry_date, COALESCE(SUM(minutes), 0) AS minutes
       FROM time_entries
      WHERE entry_date BETWEEN ? AND ?
        AND user_id IN (${userIds.map(() => '?').join(',')})
      GROUP BY user_id, entry_date`,
    [from, to, ...userIds]
  );
}

async function minutesByWeek(from, to, userIds) {
  if (!userIds.length) return [];
  return db.query(
    `SELECT user_id,
            date(entry_date, '-' || ((CAST(strftime('%w', entry_date) AS INTEGER) + 6) % 7) || ' days') AS week_start,
            COALESCE(SUM(minutes), 0) AS minutes,
            COUNT(*) AS entries
       FROM time_entries
      WHERE entry_date BETWEEN ? AND ?
        AND user_id IN (${userIds.map(() => '?').join(',')})
      GROUP BY user_id, week_start`,
    [from, to, ...userIds]
  );
}

// ── reports ─────────────────────────────────────────────────────────────────

async function estimatedHoursByUser(from, to, userIds) {
  if (!userIds.length) return [];
  return db.query(
    `SELECT t.assigned_to AS user_id,
            COALESCE(SUM(t.estimated_hours), 0) AS estimated_hours,
            COUNT(*) AS task_count
       FROM tasks t
      WHERE t.assigned_to IN (${userIds.map(() => '?').join(',')})
        AND t.archived_at IS NULL
        AND t.status <> 'cancelled'
        AND t.due_date BETWEEN ? AND ?
      GROUP BY t.assigned_to`,
    [...userIds, from, to]
  );
}

async function estimatedHoursByWeek(from, to, userIds) {
  if (!userIds.length) return [];
  return db.query(
    `SELECT t.assigned_to AS user_id,
            date(t.due_date, '-' || ((CAST(strftime('%w', t.due_date) AS INTEGER) + 6) % 7) || ' days') AS week_start,
            COALESCE(SUM(t.estimated_hours), 0) AS estimated_hours
       FROM tasks t
      WHERE t.assigned_to IN (${userIds.map(() => '?').join(',')})
        AND t.archived_at IS NULL
        AND t.status <> 'cancelled'
        AND t.due_date BETWEEN ? AND ?
      GROUP BY t.assigned_to, week_start`,
    [...userIds, from, to]
  );
}

async function timeByProject(from, to, { userId, projectId } = {}) {  const conditions = ['te.entry_date BETWEEN ? AND ?'];
  const params = [from, to];
  if (userId) { conditions.push('te.user_id = ?'); params.push(userId); }
  if (projectId) { conditions.push('te.project_id = ?'); params.push(projectId); }

  return db.query(
    `SELECT te.project_id,
            COALESCE(p.name, 'No project') AS project_name,
            COALESCE(SUM(te.minutes), 0) AS minutes,
            COUNT(*) AS entries,
            COUNT(DISTINCT te.user_id) AS users
       FROM time_entries te
       LEFT JOIN projects p ON p.id = te.project_id
      WHERE ${conditions.join(' AND ')}
      GROUP BY te.project_id
      ORDER BY minutes DESC`,
    params
  );
}

async function timeByTask(from, to, { userId, projectId, limit = 100 } = {}) {
  const conditions = ['te.entry_date BETWEEN ? AND ?'];
  const params = [from, to];
  if (userId) { conditions.push('te.user_id = ?'); params.push(userId); }
  if (projectId) { conditions.push('te.project_id = ?'); params.push(projectId); }

  return db.query(
    `SELECT te.task_id,
            COALESCE(t.title, 'No task') AS task_title,
            t.estimated_hours,
            t.status AS task_status,
            COALESCE(p.name, 'No project') AS project_name,
            COALESCE(SUM(te.minutes), 0) AS minutes,
            COUNT(*) AS entries
       FROM time_entries te
       LEFT JOIN tasks t    ON t.id = te.task_id
       LEFT JOIN projects p ON p.id = te.project_id
      WHERE ${conditions.join(' AND ')}
      GROUP BY te.task_id
      ORDER BY minutes DESC
      LIMIT ?`,
    [...params, limit]
  );
}

module.exports = {
  findRunning,
  findEntry,
  listEntries,
  createEntry,
  createEntryForWeek,
  updateEntry,
  deleteEntry,
  stopTimer,
  findTimesheet,
  findTimesheetByUserWeek,
  createTimesheet,
  ensureTimesheet,
  listTimesheets,
  listTimesheetEntries,
  submitTimesheet,
  reviewTimesheet,
  monthTotals,
  findTask,
  findProject,
  isProjectMember,
  findUser,
  listActiveUsers,
  listOpenTasks,
  minutesByUser,
  minutesByUserDay,
  minutesByWeek,
  estimatedHoursByUser,
  estimatedHoursByWeek,
  timeByProject,
  timeByTask,
};
