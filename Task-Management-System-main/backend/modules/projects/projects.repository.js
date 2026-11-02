'use strict';

/** Data access for the projects module. */

const db = require('../../config/database');

/**
 * Row shape for one project. Task counts share ONE definition of "tasks in
 * the project": non-archived, and never cancelled. `completed` additionally
 * means status IN ('done','completed'); the legacy demo data still contains
 * both spellings, so both are accepted.
 */
const SELECT = `
  SELECT p.id, p.name, p.code, p.description, p.department_id, p.manager_id,
         p.status, p.priority, p.start_date, p.end_date, p.archived_at,
         p.created_by, p.created_at, p.updated_at,
         u.name AS manager_name,
         d.name AS department_name,
         c.name AS creator_name,
         (SELECT COUNT(*) FROM project_members pm WHERE pm.project_id = p.id)
           AS member_count,
         (SELECT COUNT(*) FROM tasks t
           WHERE t.project_id = p.id AND t.archived_at IS NULL
             AND t.status NOT IN ('done','completed','cancelled'))
           AS open_task_count,
         (SELECT COUNT(*) FROM tasks t
           WHERE t.project_id = p.id AND t.archived_at IS NULL
             AND t.status IN ('done','completed'))
           AS completed_task_count,
         (SELECT COUNT(*) FROM tasks t
           WHERE t.project_id = p.id AND t.archived_at IS NULL
             AND t.status NOT IN ('cancelled'))
           AS total_task_count`;

const SELECT_FROM = `
  FROM projects p
  LEFT JOIN users u ON p.manager_id = u.id
  LEFT JOIN departments d ON p.department_id = d.id
  LEFT JOIN users c ON p.created_by = c.id`;

/** Sort allow-list — client input never forms the ORDER BY. */
const SORT_COLUMNS = Object.freeze({ createdAt: 'p.created_at', name: 'p.name', endDate: 'p.end_date' });

async function list({
  limit = 20,
  offset = 0,
  search,
  status,
  priority,
  departmentId,
  managerId,
  memberId,
  archived = false,
  callerId,
  callerReadAny = false,
  sort = 'createdAt',
  direction = 'desc',
} = {}) {
  const conditions = [archived ? 'p.archived_at IS NOT NULL' : 'p.archived_at IS NULL'];
  const params = [];

  // Members without `project:read:any` only see projects they manage or
  // belong to. The scope predicate needs two member parameters and must sit
  // first, because the caller params have to stay ahead of every filter
  // parameter in the bound array.
  const buffer = [];
  function push(...values) { buffer.push(...values); }

  if (callerId && !callerReadAny) {
    conditions.push(
      '(p.manager_id = ? OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p.id AND pm.user_id = ?))'
    );
    push(callerId, callerId);
  }
  if (search) {
    conditions.push("(p.name LIKE ? ESCAPE '\\' OR COALESCE(p.code, '') LIKE ? ESCAPE '\\')");
    push(`%${db.likeEscape(search)}%`, `%${db.likeEscape(search)}%`);
  }
  if (status) {
    conditions.push('p.status = ?');
    push(status);
  }
  if (priority) {
    conditions.push('p.priority = ?');
    push(priority);
  }
  if (departmentId !== undefined && departmentId !== null) {
    conditions.push('p.department_id = ?');
    push(departmentId);
  }
  if (managerId !== undefined && managerId !== null) {
    conditions.push('p.manager_id = ?');
    push(managerId);
  }
  if (memberId !== undefined && memberId !== null) {
    conditions.push(
      'EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p.id AND pm.user_id = ?)'
    );
    push(memberId);
  }

  const where = `WHERE ${conditions.join(' AND ')}`;
  params.push(...buffer);

  const column = SORT_COLUMNS[sort] || SORT_COLUMNS.createdAt;
  const directionSql = /asc/i.test(String(direction)) ? 'ASC' : 'DESC';

  const rows = await db.query(
    `${SELECT} ${SELECT_FROM}
       ${where}
       ORDER BY ${column} ${directionSql}, p.id DESC
       LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );

  const totalRow = await db.queryOne(
    `SELECT COUNT(*) AS total FROM projects p ${where}`,
    params
  );

  return { rows, total: Number(totalRow?.total || 0) };
}

async function findById(id) {
  return db.queryOne(`${SELECT} ${SELECT_FROM} WHERE p.id = ?`, [id]);
}

async function findByName(name) {
  return db.queryOne(
    'SELECT id, name FROM projects WHERE name = ? COLLATE NOCASE LIMIT 1',
    [name]
  );
}

async function findByCode(code) {
  return db.queryOne(
    'SELECT id, name FROM projects WHERE code = ? COLLATE NOCASE LIMIT 1',
    [code]
  );
}

async function managerIsPerson(managerId) {
  return db.queryOne(
    'SELECT id, name, role, is_active FROM users WHERE id = ? LIMIT 1',
    [managerId]
  );
}

async function codeTaken(code, excludeId) {
  if (!code) return false;
  const row = await db.queryOne(
    'SELECT id FROM projects WHERE code = ? COLLATE NOCASE AND id <> ? LIMIT 1',
    [code, excludeId || 0]
  );
  return Boolean(row);
}

async function create(fields, createdBy) {
  const result = await db.execute(
    `INSERT INTO projects
       (name, code, description, department_id, manager_id, status, priority,
        start_date, end_date, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      fields.name,
      fields.code ?? null,
      fields.description ?? null,
      fields.department_id ?? null,
      fields.manager_id,
      fields.status ?? 'planning',
      fields.priority ?? 'medium',
      fields.start_date ?? null,
      fields.end_date ?? null,
      createdBy ?? null,
    ]
  );
  return Number(result.insertId);
}

async function update(id, fields) {
  const columns = [
    'name', 'code', 'description', 'department_id', 'manager_id',
    'status', 'priority', 'start_date', 'end_date',
  ];
  const sets = [];
  const params = [];
  for (const column of columns) {
    if (fields[column] !== undefined) {
      sets.push(`${column} = ?`);
      params.push(fields[column]);
    }
  }
  sets.push(`updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`);
  params.push(id);
  await db.execute(`UPDATE projects SET ${sets.join(', ')} WHERE id = ?`, params);
}

async function archive(id) {
  await db.execute(
    `UPDATE projects
        SET archived_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
            status = CASE WHEN status = 'completed' THEN status ELSE 'archived' END,
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE id = ?`,
    [id]
  );
}

async function restore(id) {
  await db.execute(
    `UPDATE projects
        SET archived_at = NULL,
            status = CASE WHEN status = 'archived' THEN 'planning' ELSE status END,
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE id = ?`,
    [id]
  );
}

const MEMBER_SELECT = `
  SELECT pm.project_id, pm.project_role, pm.user_id, pm.added_by, pm.joined_at,
         u.name, u.email, u.role, u.avatar, u.is_active,
         a.name AS added_by_name
    FROM project_members pm
    JOIN users u ON pm.user_id = u.id
    LEFT JOIN users a ON pm.added_by = a.id`;

async function listMembers(projectId) {
  return db.query(
    `${MEMBER_SELECT} WHERE pm.project_id = ? ORDER BY pm.joined_at ASC, pm.id ASC`,
    [projectId]
  );
}

async function findMember(projectId, userId) {
  return db.queryOne(
    `${MEMBER_SELECT} WHERE pm.project_id = ? AND pm.user_id = ?`,
    [projectId, userId]
  );
}

async function addMember(projectId, userId, projectRole, addedBy) {
  await db.execute(
    `INSERT OR IGNORE INTO project_members (project_id, user_id, project_role, added_by)
     VALUES (?, ?, ?, ?)`,
    [projectId, userId, projectRole, addedBy ?? null]
  );
}

async function removeMember(projectId, userId) {
  const result = await db.execute(
    'DELETE FROM project_members WHERE project_id = ? AND user_id = ?',
    [projectId, userId]
  );
  return result.affectedRows;
}

async function isMember(projectId, userId) {
  if (!userId) return false;
  const row = await db.queryOne(
    'SELECT 1 AS one FROM project_members WHERE project_id = ? AND user_id = ? LIMIT 1',
    [projectId, userId]
  );
  return Boolean(row);
}

/** Dashboard aggregates, matching the documented progress definition. */
async function stats() {
  const today = new Date().toISOString().slice(0, 10);

  const counts = await db.queryOne(
    `SELECT COUNT(*) AS totalProjects,
            SUM(CASE WHEN archived_at IS NULL AND status IN ('planning','active','on_hold') THEN 1 ELSE 0 END)
              AS activeProjects,
            SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END)
              AS completedProjects,
            SUM(CASE WHEN archived_at IS NULL AND status IN ('planning','active','on_hold')
                       AND end_date IS NOT NULL AND end_date < ? THEN 1 ELSE 0 END)
              AS delayedProjects,
            SUM(CASE WHEN archived_at IS NOT NULL THEN 1 ELSE 0 END)
              AS archivedProjects,
            (SELECT COUNT(*) FROM project_members pm
               JOIN projects p ON p.id = pm.project_id AND p.archived_at IS NULL)
              AS memberAssignments
       FROM projects`,
    [today]
  );

  const progress = await db.queryOne(
    `SELECT 100.0 * SUM(CASE WHEN t.status IN ('done','completed') THEN 1 ELSE 0 END)
             / MAX(SUM(CASE WHEN t.status <> 'cancelled' THEN 1 ELSE 0 END), 1) AS progress
        FROM tasks t
        JOIN projects p ON p.id = t.project_id
       WHERE t.archived_at IS NULL
         AND p.archived_at IS NULL
         AND t.status <> 'cancelled'`
  );

  /** progress = completed / (all non-cancelled tasks in non-archived
   *  projects); see PROJECTS.md of the phase docs for the derivation. */
  const sumCounts = await db.queryOne(
    `SELECT SUM(CASE WHEN t.status IN ('done','completed') THEN 1 ELSE 0 END) AS done,
            COUNT(*) AS total
       FROM tasks t
       JOIN projects p ON p.id = t.project_id
      WHERE t.archived_at IS NULL AND p.archived_at IS NULL AND t.status <> 'cancelled'`
  );

  return {
    totalProjects: Number(counts?.totalProjects || 0),
    activeProjects: Number(counts?.activeProjects || 0),
    completedProjects: Number(counts?.completedProjects || 0),
    delayedProjects: Number(counts?.delayedProjects || 0),
    archivedProjects: Number(counts?.archivedProjects || 0),
    memberAssignments: Number(counts?.memberAssignments || 0),
    overallProgress: Math.round(Number(progress?.progress || 0)),
    taskCounts: {
      done: Number(sumCounts?.done || 0),
      total: Number(sumCounts?.total || 0),
    },
  };
}

async function upcomingDeadlines(days = 45, limit = 5) {
  const from = new Date().toISOString().slice(0, 10);
  const to = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  return db.query(
    `SELECT p.id, p.name, p.status, p.end_date, p.priority, p.manager_id,
            u.name AS manager_name,
            (SELECT COUNT(*) FROM project_members pm WHERE pm.project_id = p.id)
              AS member_count
       FROM projects p
       LEFT JOIN users u ON p.manager_id = u.id
      WHERE p.archived_at IS NULL AND p.end_date IS NOT NULL AND p.end_date BETWEEN ? AND ?
      ORDER BY p.end_date ASC
      LIMIT ?`,
    [from, to, limit]
  );
}

module.exports = {
  SELECT,
  list,
  findById,
  findByName,
  findByCode,
  managerIsPerson,
  codeTaken,
  create,
  update,
  archive,
  restore,
  listMembers,
  findMember,
  addMember,
  removeMember,
  isMember,
  stats,
  upcomingDeadlines,
};
