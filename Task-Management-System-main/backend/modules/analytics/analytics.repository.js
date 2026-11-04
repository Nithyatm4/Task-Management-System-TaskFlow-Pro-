'use strict';

/**
 * Data access for management analytics (Phase 8).
 *
 * The queries deliberately exercise the SQL toolbox the phase asks for — JOINs,
 * GROUP BY, aggregate functions, scalar subqueries, the Phase 2 reporting views
 * and LIMIT/OFFSET pagination — and every list is bounded. Derived percentages
 * come from `v_project_progress` so they can never drift from the tasks table.
 */

const db = require('../../config/database');

// ── project analytics ───────────────────────────────────────────────────────

const PROJECT_SELECT = `
  SELECT p.id, p.name, p.code, p.status, p.priority, p.start_date, p.end_date,
         u.name  AS manager_name,
         d.name  AS department_name,
         vp.total_tasks, vp.completed_tasks, vp.active_tasks, vp.blocked_tasks,
         vp.overdue_tasks AS delayed_tasks,
         vp.estimated_hours, vp.progress_percent,
         (SELECT COUNT(*) FROM tasks pt
           WHERE pt.project_id = p.id AND pt.archived_at IS NULL
             AND pt.status NOT IN ('completed','done','cancelled')) AS pending_tasks,
         (SELECT ROUND(AVG(julianday(ct.completed_at)
                    - julianday(COALESCE(ct.start_date, substr(ct.created_at, 1, 10)))), 1)
            FROM tasks ct
           WHERE ct.project_id = p.id AND ct.archived_at IS NULL
             AND ct.status IN ('completed','done')
             AND ct.completed_at IS NOT NULL) AS avg_completion_days,
         (SELECT COUNT(*) FROM tasks ct
           WHERE ct.project_id = p.id AND ct.archived_at IS NULL
             AND ct.status IN ('completed','done')
             AND ct.completed_at >= date('now', '-30 day')) AS completed_last_30_days,
         (SELECT COUNT(*) FROM tasks ct
           WHERE ct.project_id = p.id AND ct.archived_at IS NULL
             AND ct.status IN ('completed','done')
             AND ct.completed_at >= date('now', '-60 day')
             AND ct.completed_at < date('now', '-30 day')) AS completed_prev_30_days
    FROM projects p
    JOIN users u ON u.id = p.manager_id
    LEFT JOIN departments d ON d.id = p.department_id
    JOIN v_project_progress vp ON vp.project_id = p.id`;

const PROJECT_SORTS = {
  name: 'p.name COLLATE NOCASE',
  status: 'p.status',
  priority: 'p.priority',
  progress: 'vp.progress_percent',
  tasks: 'vp.total_tasks',
  delayed: 'vp.overdue_tasks',
  end_date: 'p.end_date',
};

function projectFilters({ status, departmentId, managerId, search } = {}) {
  const conditions = [];
  const params = [];

  if (status) { conditions.push('p.status = ?'); params.push(status); }
  if (departmentId) { conditions.push('p.department_id = ?'); params.push(departmentId); }
  if (managerId) { conditions.push('p.manager_id = ?'); params.push(managerId); }
  if (search) {
    conditions.push('(p.name LIKE ? OR p.code LIKE ?)');
    params.push(`%${search}%`, `%${search}%`);
  }

  return { conditions, params };
}

async function listProjects({ scope, status, departmentId, managerId, search, sort, direction, limit, offset } = {}) {
  const { conditions, params } = projectFilters({ status, departmentId, managerId, search });
  const where = ['p.archived_at IS NULL', ...(scope && scope.clause ? [scope.clause] : []), ...conditions];
  const order = `${PROJECT_SORTS[sort] || PROJECT_SORTS.name} ${direction === 'desc' ? 'DESC' : 'ASC'}`;

  const rows = await db.query(
    `${PROJECT_SELECT}
      WHERE ${where.join(' AND ')}
      ORDER BY ${order}
      LIMIT ? OFFSET ?`,
    [...scope ? scope.params : [], ...params, limit, offset]
  );

  const total = await db.queryOne(
    `SELECT COUNT(*) AS total
       FROM projects p
      WHERE ${where.join(' AND ')}`,
    [...scope ? scope.params : [], ...params]
  );

  return { rows, total: Number(total?.total || 0) };
}

async function projectPerformance({ scope } = {}) {
  return db.queryOne(
    `SELECT ROUND(AVG(vp.progress_percent), 1) AS average_progress,
            COUNT(*) AS measured_projects,
            SUM(CASE WHEN vp.progress_percent >= 100 THEN 1 ELSE 0 END) AS fully_completed_projects,
            SUM(CASE WHEN vp.overdue_tasks > 0 THEN 1 ELSE 0 END) AS projects_with_overdue_tasks
       FROM v_project_progress vp
       JOIN projects p ON p.id = vp.project_id
      WHERE p.archived_at IS NULL ${scope && scope.clause ? `AND ${scope.clause}` : ''}`,
    scope ? scope.params : []
  );
}

/**
 * Organization dashboard counts. Project counts honour the project scope;
 * task counts honour the task visibility policy, so a user who can only see
 * their own tasks never sees someone else's numbers.
 */
async function overviewCounts({ projectScope, taskScope } = {}) {
  const pWhere = projectScope && projectScope.clause ? `AND ${projectScope.clause}` : '';
  const tWhere = taskScope && taskScope.clause ? `AND ${taskScope.clause}` : '';
  const tParams = taskScope ? taskScope.params : [];

  return db.queryOne(
    `WITH scoped_projects AS (
       SELECT p.id, p.status
         FROM projects p
        WHERE p.archived_at IS NULL ${pWhere}
     )
     SELECT
       (SELECT COUNT(*) FROM scoped_projects) AS total_projects,
       (SELECT COUNT(*) FROM scoped_projects WHERE status IN ('planning','active','on_hold')) AS active_projects,
       (SELECT COUNT(*) FROM scoped_projects WHERE status = 'completed') AS completed_projects,
       (SELECT COUNT(*) FROM scoped_projects WHERE status = 'cancelled') AS cancelled_projects,
       (SELECT COUNT(*) FROM tasks t WHERE t.archived_at IS NULL ${tWhere}) AS total_tasks,
       (SELECT COUNT(*) FROM tasks t WHERE t.archived_at IS NULL
          AND t.status NOT IN ('completed','done','cancelled') ${tWhere}) AS pending_tasks,
       (SELECT COUNT(*) FROM tasks t WHERE t.archived_at IS NULL
          AND t.status NOT IN ('completed','done','cancelled')
          AND t.due_date IS NOT NULL AND t.due_date < date('now') ${tWhere}) AS overdue_tasks,
       (SELECT COUNT(*) FROM tasks t WHERE t.archived_at IS NULL
          AND t.status IN ('completed','done') ${tWhere}) AS completed_tasks`,
    [...(projectScope ? projectScope.params : []), ...tParams, ...tParams, ...tParams, ...tParams]
  );
}

async function taskStatusDistribution({ taskScope } = {}) {
  return db.query(
    `SELECT t.status, COUNT(*) AS count
       FROM tasks t
      WHERE t.archived_at IS NULL ${taskScope && taskScope.clause ? `AND ${taskScope.clause}` : ''}
      GROUP BY t.status
      ORDER BY count DESC`,
    taskScope ? taskScope.params : []
  );
}

// ── employee analytics ──────────────────────────────────────────────────────

const EMPLOYEE_SELECT = `
  SELECT u.id, u.name, u.email, u.role, u.job_title, u.capacity_hours_per_week,
         d.name AS department_name,
         COUNT(t.id) AS total_tasks,
         SUM(CASE WHEN t.status IN ('completed','done') THEN 1 ELSE 0 END) AS completed_tasks,
         SUM(CASE WHEN t.status NOT IN ('completed','done','cancelled') THEN 1 ELSE 0 END) AS open_tasks,
         SUM(CASE WHEN t.status NOT IN ('completed','done','cancelled')
                    AND t.due_date IS NOT NULL AND t.due_date < date('now')
                  THEN 1 ELSE 0 END) AS overdue_tasks,
         COALESCE(SUM(CASE WHEN t.status <> 'cancelled'
                            THEN COALESCE(t.estimated_hours, 0) ELSE 0 END), 0) AS estimated_hours,
         COALESCE(SUM(CASE WHEN t.status NOT IN ('completed','done','cancelled')
                            THEN COALESCE(t.estimated_hours, 0) ELSE 0 END), 0) AS open_estimated_hours,
         ROUND(100.0 * SUM(CASE WHEN t.status IN ('completed','done') THEN 1 ELSE 0 END)
               / NULLIF(SUM(CASE WHEN t.status IN ('completed','done') THEN 1 ELSE 0 END)
                      + SUM(CASE WHEN t.status NOT IN ('completed','done','cancelled') THEN 1 ELSE 0 END), 0), 1)
               AS completion_rate,
         COALESCE(actuals.actual_minutes, 0) AS actual_minutes,
         (SELECT ROUND(AVG(julianday(ct.completed_at)
                    - julianday(COALESCE(ct.start_date, substr(ct.created_at, 1, 10)))), 1)
            FROM tasks ct
           WHERE ct.assigned_to = u.id AND ct.archived_at IS NULL
             AND ct.status IN ('completed','done')
             AND ct.completed_at IS NOT NULL) AS avg_completion_days
    FROM users u
    LEFT JOIN departments d ON d.id = u.department_id
    LEFT JOIN tasks t ON t.assigned_to = u.id AND t.archived_at IS NULL
    LEFT JOIN (
      SELECT te.user_id, SUM(te.minutes) AS actual_minutes
        FROM time_entries te
       WHERE te.status <> 'rejected' __ACTUAL_RANGE__
       GROUP BY te.user_id
    ) actuals ON actuals.user_id = u.id
   WHERE u.is_active = 1`;

const EMPLOYEE_SORTS = {
  name: 'u.name COLLATE NOCASE',
  open_tasks: 'open_tasks',
  completed_tasks: 'completed_tasks',
  overdue_tasks: 'overdue_tasks',
  estimated_hours: 'open_estimated_hours',
  actual_hours: 'actual_minutes',
  completion_rate: 'completion_rate',
};

function employeeFilters({ departmentId, teamId, search, userIds } = {}) {
  const conditions = [];
  const params = [];

  if (departmentId) { conditions.push('u.department_id = ?'); params.push(departmentId); }
  if (teamId) {
    conditions.push('EXISTS (SELECT 1 FROM team_members tf WHERE tf.user_id = u.id AND tf.team_id = ?)');
    params.push(teamId);
  }
  if (search) {
    conditions.push('(u.name LIKE ? OR u.email LIKE ?)');
    params.push(`%${search}%`, `%${search}%`);
  }
  if (userIds) {
    conditions.push(`u.id IN (${userIds.map(() => '?').join(',')})`);
    params.push(...userIds);
  }

  return { conditions, params };
}

async function listEmployees({ departmentId, teamId, search, from, to, userIds, sort, direction, limit, offset } = {}) {
  const { conditions, params } = employeeFilters({ departmentId, teamId, search, userIds });
  const actualRangeWhere = from && to
    ? 'AND te.entry_date BETWEEN ? AND ?'
    : from
      ? 'AND te.entry_date >= ?'
      : to
        ? 'AND te.entry_date <= ?'
        : '';
  const rangeParams = [from, to].filter(Boolean);
  const order = `${EMPLOYEE_SORTS[sort] || EMPLOYEE_SORTS.open_tasks} ${direction === 'asc' ? 'ASC' : 'DESC'}`;

  const rows = await db.query(
    `${EMPLOYEE_SELECT.replace('__ACTUAL_RANGE__', actualRangeWhere)}
      ${conditions.length ? `AND ${conditions.join(' AND ')}` : ''}
      GROUP BY u.id
      ORDER BY ${order}
      LIMIT ? OFFSET ?`,
    [...rangeParams, ...params, limit, offset]
  );

  const total = await db.queryOne(
    `SELECT COUNT(*) AS total
       FROM users u
      WHERE u.is_active = 1 ${conditions.length ? `AND ${conditions.join(' AND ')}` : ''}`,
    params
  );

  return { rows, total: Number(total?.total || 0) };
}

// ── team analytics ──────────────────────────────────────────────────────────

const TEAM_SELECT = `
  SELECT tm.id, tm.name, tm.description,
         d.name  AS department_name,
         lu.name AS leader_name,
         (SELECT COUNT(*) FROM team_members x WHERE x.team_id = tm.id) AS member_count,
         COUNT(t.id) AS total_tasks,
         SUM(CASE WHEN t.status IN ('completed','done') THEN 1 ELSE 0 END) AS completed_tasks,
         SUM(CASE WHEN t.status NOT IN ('completed','done','cancelled') THEN 1 ELSE 0 END) AS open_tasks,
         SUM(CASE WHEN t.status NOT IN ('completed','done','cancelled')
                    AND t.due_date IS NOT NULL AND t.due_date < date('now')
                  THEN 1 ELSE 0 END) AS overdue_tasks,
         COALESCE(SUM(CASE WHEN t.status NOT IN ('completed','done','cancelled')
                            THEN COALESCE(t.estimated_hours, 0) ELSE 0 END), 0) AS open_estimated_hours,
         COUNT(DISTINCT t.project_id) AS project_count,
         ROUND(100.0 * SUM(CASE WHEN t.status IN ('completed','done') THEN 1 ELSE 0 END)
               / NULLIF(SUM(CASE WHEN t.status <> 'cancelled' THEN 1 ELSE 0 END), 0), 1) AS completion_rate
    FROM teams tm
    LEFT JOIN departments d ON d.id = tm.department_id
    LEFT JOIN users lu ON lu.id = tm.leader_id
    LEFT JOIN tasks t ON t.team_id = tm.id AND t.archived_at IS NULL
   WHERE 1 = 1`;

const TEAM_SORTS = {
  name: 'tm.name COLLATE NOCASE',
  members: 'member_count',
  open_tasks: 'open_tasks',
  completed_tasks: 'completed_tasks',
  overdue_tasks: 'overdue_tasks',
  completion_rate: 'completion_rate',
  projects: 'project_count',
};

function teamFilters({ departmentId, search } = {}) {
  const conditions = [];
  const params = [];

  if (departmentId) { conditions.push('tm.department_id = ?'); params.push(departmentId); }
  if (search) { conditions.push('tm.name LIKE ?'); params.push(`%${search}%`); }

  return { conditions, params };
}

async function listTeams({ departmentId, search, sort, direction, limit, offset } = {}) {
  const { conditions, params } = teamFilters({ departmentId, search });
  const order = `${TEAM_SORTS[sort] || TEAM_SORTS.open_tasks} ${direction === 'asc' ? 'ASC' : 'DESC'}`;

  const rows = await db.query(
    `${TEAM_SELECT}
      ${conditions.length ? `AND ${conditions.join(' AND ')}` : ''}
      GROUP BY tm.id
      ORDER BY ${order}
      LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );

  const total = await db.queryOne(
    `SELECT COUNT(*) AS total FROM teams tm
      ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''}`,
    params
  );

  return { rows, total: Number(total?.total || 0) };
}

/** Per-team task status distribution for the teams currently listed. */
async function teamStatusDistribution({ departmentId, search } = {}) {
  const { conditions, params } = teamFilters({ departmentId, search });
  const rows = await db.query(
    `SELECT t.team_id, t.status, COUNT(*) AS count
       FROM tasks t
       JOIN teams tm ON tm.id = t.team_id
      WHERE t.archived_at IS NULL
        ${conditions.length ? `AND ${conditions.join(' AND ')}` : ''}
      GROUP BY t.team_id, t.status`,
    params
  );
  return rows;
}

// ── reports ─────────────────────────────────────────────────────────────────

const REPORT_ROW_LIMIT = 1000;

async function timesheetRows({ userId, status, from, to, selfId } = {}) {
  const conditions = [];
  const params = [];

  if (userId || selfId) { conditions.push('vs.user_id = ?'); params.push(userId || selfId); }
  if (status) { conditions.push('vs.status = ?'); params.push(status); }
  if (from) { conditions.push('vs.week_start >= ?'); params.push(from); }
  if (to) { conditions.push('vs.week_start <= ?'); params.push(to); }

  return db.query(
    `SELECT vs.id, vs.user_id, vs.user_name, vs.week_start, vs.week_end, vs.status,
            vs.entry_count, vs.total_minutes, vs.total_hours
       FROM v_timesheet_summary vs
      WHERE ${conditions.length ? conditions.join(' AND ') : '1 = 1'}
      ORDER BY vs.week_start DESC, vs.user_name COLLATE NOCASE
      LIMIT ${REPORT_ROW_LIMIT}`,
    params
  );
}

async function overdueRows({ taskScope } = {}) {
  const where = [
    't.archived_at IS NULL',
    "t.status NOT IN ('completed','done','cancelled')",
    't.due_date IS NOT NULL',
    "t.due_date < date('now')",
    ...(taskScope && taskScope.clause ? [taskScope.clause] : []),
  ];

  return db.query(
    `SELECT t.id, t.title, p.name AS project_name, u.name AS assignee_name,
            t.priority, t.status, t.due_date,
            CAST(julianday('now') - julianday(t.due_date) AS INTEGER) AS days_late,
            t.estimated_hours
       FROM tasks t
       LEFT JOIN projects p ON p.id = t.project_id
       LEFT JOIN users u ON u.id = t.assigned_to
      WHERE ${where.join(' AND ')}
      ORDER BY t.due_date ASC, t.priority DESC
      LIMIT ${REPORT_ROW_LIMIT}`,
    taskScope ? taskScope.params : []
  );
}

module.exports = {
  overviewCounts,
  taskStatusDistribution,
  listProjects,
  projectPerformance,
  listEmployees,
  listTeams,
  teamStatusDistribution,
  timesheetRows,
  overdueRows,
  REPORT_ROW_LIMIT,
};
