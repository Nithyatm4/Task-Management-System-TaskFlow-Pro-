'use strict';

/** Data access for the departments module. */

const db = require('../../config/database');

const SELECT = `
  SELECT d.id, d.name, d.code, d.description, d.manager_id, d.parent_id,
         d.is_active, d.created_at, d.updated_at,
         m.name AS manager_name,
         m.email AS manager_email,
         p.name AS parent_name,
         (SELECT COUNT(*) FROM users u WHERE u.department_id = d.id AND u.is_active = 1) AS member_count,
         (SELECT COUNT(*) FROM teams t WHERE t.department_id = d.id) AS team_count,
         (SELECT COUNT(*) FROM departments c WHERE c.parent_id = d.id) AS child_count
    FROM departments d
    LEFT JOIN users m ON d.manager_id = m.id
    LEFT JOIN departments p ON d.parent_id = p.id`;

async function list({ limit = 50, offset = 0, search, isActive, parentId } = {}) {
  const conditions = [];
  const params = [];

  if (search) {
    conditions.push("(d.name LIKE ? ESCAPE '\\' OR d.code LIKE ? ESCAPE '\\')");
    const term = `%${db.likeEscape(search)}%`;
    params.push(term, term);
  }
  if (typeof isActive === 'boolean') {
    conditions.push('d.is_active = ?');
    params.push(isActive ? 1 : 0);
  }
  if (parentId !== undefined && parentId !== null) {
    conditions.push('d.parent_id = ?');
    params.push(parentId);
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

  const rows = await db.query(
    `${SELECT} ${where}
      ORDER BY d.name COLLATE NOCASE ASC
      LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );

  const totalRow = await db.queryOne(
    `SELECT COUNT(*) AS total FROM departments d ${where}`,
    params
  );

  return { rows, total: Number(totalRow?.total || 0) };
}

async function findById(id) {
  return db.queryOne(`${SELECT} WHERE d.id = ? LIMIT 1`, [id]);
}

async function findRaw(id) {
  return db.queryOne('SELECT * FROM departments WHERE id = ? LIMIT 1', [id]);
}

async function nameExists(name, { excludeId = null } = {}) {
  const row = excludeId
    ? await db.queryOne(
        'SELECT id FROM departments WHERE name = ? COLLATE NOCASE AND id <> ? LIMIT 1',
        [name, excludeId]
      )
    : await db.queryOne(
        'SELECT id FROM departments WHERE name = ? COLLATE NOCASE LIMIT 1',
        [name]
      );
  return Boolean(row);
}

async function codeExists(code, { excludeId = null } = {}) {
  if (!code) return false;
  const row = excludeId
    ? await db.queryOne(
        'SELECT id FROM departments WHERE code = ? COLLATE NOCASE AND id <> ? LIMIT 1',
        [code, excludeId]
      )
    : await db.queryOne(
        'SELECT id FROM departments WHERE code = ? COLLATE NOCASE LIMIT 1',
        [code]
      );
  return Boolean(row);
}

async function create(input) {
  const { insertId } = await db.execute(
    `INSERT INTO departments (name, code, description, manager_id, parent_id, is_active)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      input.name,
      input.code ?? null,
      input.description ?? null,
      input.managerId ?? null,
      input.parentId ?? null,
      input.isActive === false ? 0 : 1,
    ]
  );
  return findById(insertId);
}

const COLUMN_BY_FIELD = {
  name: 'name',
  code: 'code',
  description: 'description',
  manager_id: 'manager_id',
  parent_id: 'parent_id',
  is_active: 'is_active',
};

async function update(id, changes) {
  const assignments = [];
  const params = [];

  for (const [field, column] of Object.entries(COLUMN_BY_FIELD)) {
    if (!Object.prototype.hasOwnProperty.call(changes, field)) continue;
    assignments.push(`${column} = ?`);
    params.push(changes[field]);
  }

  if (!assignments.length) return findById(id);

  params.push(id);
  await db.execute(
    `UPDATE departments
        SET ${assignments.join(', ')},
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE id = ?`,
    params
  );
  return findById(id);
}

async function deactivate(id) {
  const { affectedRows } = await db.execute(
    `UPDATE departments
        SET is_active = 0,
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE id = ?`,
    [id]
  );
  return affectedRows > 0;
}

async function listMembers(departmentId) {
  return db.query(
    `SELECT u.id, u.name, u.email, u.role, u.avatar, u.is_active,
            u.job_title, u.employee_code, u.capacity_hours_per_week
       FROM users u
      WHERE u.department_id = ?
      ORDER BY u.is_active DESC, u.name COLLATE NOCASE ASC`,
    [departmentId]
  );
}

async function listTeams(departmentId) {
  return db.query(
    `SELECT t.id, t.name, t.description, t.leader_id, l.name AS leader_name,
            (SELECT COUNT(*) FROM team_members tm WHERE tm.team_id = t.id) AS member_count
       FROM teams t
       LEFT JOIN users l ON t.leader_id = l.id
      WHERE t.department_id = ?
      ORDER BY t.name COLLATE NOCASE ASC`,
    [departmentId]
  );
}

async function setUserDepartment(userId, departmentId) {
  const { affectedRows } = await db.execute(
    `UPDATE users
        SET department_id = ?,
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE id = ?`,
    [departmentId, userId]
  );
  return affectedRows > 0;
}

/** True when `parentId` is `id` or a descendant of `id`. */
async function wouldCreateCycle(id, parentId) {
  if (Number(id) === Number(parentId)) return true;

  const row = await db.queryOne(
    `WITH RECURSIVE ancestors(id, parent_id) AS (
       SELECT id, parent_id FROM departments WHERE id = ?
       UNION ALL
       SELECT d.id, d.parent_id
         FROM departments d
         JOIN ancestors a ON d.id = a.parent_id
        WHERE a.parent_id IS NOT NULL
     )
     SELECT 1 AS found FROM ancestors WHERE id = ? LIMIT 1`,
    [parentId, id]
  );
  return Boolean(row);
}

async function countActiveChildren(id) {
  const row = await db.queryOne(
    'SELECT COUNT(*) AS total FROM departments WHERE parent_id = ? AND is_active = 1',
    [id]
  );
  return Number(row?.total || 0);
}

module.exports = {
  list,
  findById,
  findRaw,
  nameExists,
  codeExists,
  create,
  update,
  deactivate,
  listMembers,
  listTeams,
  setUserDepartment,
  wouldCreateCycle,
  countActiveChildren,
};
