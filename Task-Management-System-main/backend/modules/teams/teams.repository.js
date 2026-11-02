'use strict';

/** Data access for the teams module. */

const db = require('../../config/database');

const SELECT = `
  SELECT t.id, t.name, t.description, t.created_by, t.department_id, t.leader_id,
         t.created_at,
         u.name AS creator_name,
         d.name AS department_name,
         l.name AS leader_name,
         (SELECT COUNT(*) FROM team_members tm WHERE tm.team_id = t.id) AS member_count
    FROM teams t
    JOIN users u ON t.created_by = u.id
    LEFT JOIN departments d ON t.department_id = d.id
    LEFT JOIN users l ON t.leader_id = l.id`;

/**
 * Team list with member counts.
 *
 * The member count is a correlated subquery rather than a join-and-group: it is
 * cheaper here, and it avoids relying on a database proving the functional
 * dependency of the selected columns on the primary key.
 */
async function list({
  limit = 20,
  offset = 0,
  search,
  departmentId,
  leaderId,
  memberId,
} = {}) {
  const conditions = [];
  const params = [];

  if (search) {
    conditions.push("t.name LIKE ? ESCAPE '\\'");
    params.push(`%${db.likeEscape(search)}%`);
  }
  if (departmentId !== undefined && departmentId !== null) {
    conditions.push('t.department_id = ?');
    params.push(departmentId);
  }
  if (leaderId !== undefined && leaderId !== null) {
    conditions.push('t.leader_id = ?');
    params.push(leaderId);
  }
  if (memberId !== undefined && memberId !== null) {
    conditions.push(
      'EXISTS (SELECT 1 FROM team_members tm WHERE tm.team_id = t.id AND tm.user_id = ?)'
    );
    params.push(memberId);
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

  const rows = await db.query(
    `${SELECT} ${where}
      ORDER BY t.created_at DESC, t.id DESC
      LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );

  const totalRow = await db.queryOne(`SELECT COUNT(*) AS total FROM teams t ${where}`, params);

  return { rows, total: Number(totalRow?.total || 0) };
}

async function findById(id) {
  return db.queryOne(`${SELECT} WHERE t.id = ? LIMIT 1`, [id]);
}

async function findRaw(id) {
  return db.queryOne('SELECT * FROM teams WHERE id = ? LIMIT 1', [id]);
}

async function nameExists(name, { excludeId = null } = {}) {
  const row = excludeId
    ? await db.queryOne('SELECT id FROM teams WHERE name = ? AND id <> ? LIMIT 1', [name, excludeId])
    : await db.queryOne('SELECT id FROM teams WHERE name = ? LIMIT 1', [name]);
  return Boolean(row);
}

async function create({ name, description, createdBy, departmentId = null, leaderId = null }) {
  const { insertId } = await db.execute(
    `INSERT INTO teams (name, description, created_by, department_id, leader_id)
     VALUES (?, ?, ?, ?, ?)`,
    [name, description ?? null, createdBy, departmentId, leaderId]
  );
  return insertId;
}

const COLUMN_BY_FIELD = {
  name: 'name',
  description: 'description',
  department_id: 'department_id',
  leader_id: 'leader_id',
};

async function update(id, changes) {
  const assignments = [];
  const params = [];

  for (const [field, column] of Object.entries(COLUMN_BY_FIELD)) {
    if (!Object.prototype.hasOwnProperty.call(changes, field)) continue;
    assignments.push(`${column} = ?`);
    params.push(changes[field]);
  }

  if (!assignments.length) return false;

  params.push(id);
  const { affectedRows } = await db.execute(
    `UPDATE teams SET ${assignments.join(', ')} WHERE id = ?`,
    params
  );
  return affectedRows > 0;
}

async function remove(id) {
  const { affectedRows } = await db.execute('DELETE FROM teams WHERE id = ?', [id]);
  return affectedRows > 0;
}

async function listMembers(teamId) {
  return db.query(
    `SELECT u.id, u.name, u.email, u.role, u.avatar, u.is_active, u.job_title,
            u.capacity_hours_per_week, u.department_id,
            d.name AS department_name,
            tm.joined_at,
            CASE WHEN u.id = (SELECT leader_id FROM teams WHERE id = ?) THEN 1 ELSE 0 END AS is_leader
       FROM team_members tm
       JOIN users u ON tm.user_id = u.id
       LEFT JOIN departments d ON u.department_id = d.id
      WHERE tm.team_id = ?
      ORDER BY is_leader DESC, u.name ASC`,
    [teamId, teamId]
  );
}

async function isMember(teamId, userId) {
  const row = await db.queryOne(
    'SELECT id FROM team_members WHERE team_id = ? AND user_id = ? LIMIT 1',
    [teamId, userId]
  );
  return Boolean(row);
}

async function addMember(teamId, userId) {
  const { affectedRows } = await db.execute(
    'INSERT OR IGNORE INTO team_members (team_id, user_id) VALUES (?, ?)',
    [teamId, userId]
  );
  return affectedRows > 0;
}

async function removeMember(teamId, userId) {
  const { affectedRows } = await db.execute(
    'DELETE FROM team_members WHERE team_id = ? AND user_id = ?',
    [teamId, userId]
  );
  return affectedRows > 0;
}

module.exports = {
  list,
  findById,
  findRaw,
  nameExists,
  create,
  update,
  remove,
  listMembers,
  isMember,
  addMember,
  removeMember,
};
