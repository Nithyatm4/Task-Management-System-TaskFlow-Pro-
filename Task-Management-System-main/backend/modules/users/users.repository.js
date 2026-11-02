'use strict';

/** Data access for the users module. */

const db = require('../../config/database');

const DETAIL_SELECT = `
  SELECT u.id, u.name, u.email, u.role, u.avatar, u.is_active,
         u.employee_code, u.job_title, u.phone, u.hire_date, u.timezone,
         u.capacity_hours_per_week, u.must_change_password, u.last_login_at,
         u.department_id, u.manager_id, u.created_at, u.updated_at,
         d.name AS department_name,
         m.name AS manager_name
    FROM users u
    LEFT JOIN departments d ON u.department_id = d.id
    LEFT JOIN users m ON u.manager_id = m.id`;

/**
 * @param {object} options
 * @param {number} options.limit
 * @param {number} [options.offset]
 * @param {string} [options.role]
 * @param {string} [options.search]
 * @param {boolean} [options.isActive]
 * @param {number} [options.departmentId]
 * @param {number} [options.managerId]
 */
async function list({
  limit = 20,
  offset = 0,
  role,
  search,
  isActive,
  departmentId,
  managerId,
} = {}) {
  const { where, params } = filters({ role, search, isActive, departmentId, managerId });

  const rows = await db.query(
    `${DETAIL_SELECT} ${where}
      ORDER BY u.created_at DESC, u.id DESC
      LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );

  const totalRow = await db.queryOne(`SELECT COUNT(*) AS total FROM users u ${where}`, params);

  return { rows, total: Number(totalRow?.total || 0) };
}

function filters({ role, search, isActive, departmentId, managerId }) {
  const conditions = [];
  const params = [];

  if (role) {
    // A filter for the canonical role also matches the legacy alias.
    if (role === 'system_admin') {
      conditions.push("u.role IN ('system_admin','admin')");
    } else if (role === 'project_manager') {
      conditions.push("u.role IN ('project_manager','task_manager')");
    } else {
      conditions.push('u.role = ?');
      params.push(role);
    }
  }
  if (typeof isActive === 'boolean') {
    conditions.push('u.is_active = ?');
    params.push(isActive ? 1 : 0);
  }
  if (departmentId !== undefined && departmentId !== null) {
    conditions.push('u.department_id = ?');
    params.push(departmentId);
  }
  if (managerId !== undefined && managerId !== null) {
    conditions.push('u.manager_id = ?');
    params.push(managerId);
  }
  if (search) {
    conditions.push(
      "(u.name LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\' OR u.employee_code LIKE ? ESCAPE '\\')"
    );
    const term = `%${db.likeEscape(search)}%`;
    params.push(term, term, term);
  }

  return {
    where: conditions.length ? `WHERE ${conditions.join(' AND ')}` : '',
    params,
  };
}

async function count(options = {}) {
  const { where, params } = filters(options);
  const row = await db.queryOne(`SELECT COUNT(*) AS total FROM users u ${where}`, params);
  return Number(row?.total || 0);
}

/**
 * Users that may be assigned to a task. Available to project managers as well as
 * administrators, because the original build restricted the only user list to
 * admins and left the assignment dropdown empty (BUG-04).
 */
async function listAssignable() {
  return db.query(
    `SELECT u.id, u.name, u.email, u.role, u.avatar, u.job_title,
            u.department_id, d.name AS department_name,
            u.capacity_hours_per_week
       FROM users u
       LEFT JOIN departments d ON u.department_id = d.id
      WHERE u.is_active = 1
      ORDER BY u.name ASC`
  );
}

async function findById(id) {
  return db.queryOne(`${DETAIL_SELECT} WHERE u.id = ? LIMIT 1`, [id]);
}

async function findByEmail(email) {
  return db.queryOne(`${DETAIL_SELECT} WHERE u.email = ? LIMIT 1`, [email]);
}

async function findActiveDepartment(id) {
  return db.queryOne('SELECT id, name, is_active FROM departments WHERE id = ? LIMIT 1', [id]);
}

async function create(input) {
  const { insertId } = await db.execute(
    `INSERT INTO users
       (name, email, password_hash, role, is_active, department_id, manager_id,
        employee_code, job_title, phone, hire_date, timezone,
        capacity_hours_per_week, must_change_password)
     VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.name,
      input.email,
      input.passwordHash,
      input.role,
      input.departmentId ?? null,
      input.managerId ?? null,
      input.employeeCode ?? null,
      input.jobTitle ?? null,
      input.phone ?? null,
      input.hireDate ?? null,
      input.timezone ?? 'UTC',
      input.capacityHoursPerWeek ?? 40,
      input.mustChangePassword === false ? 0 : 1,
    ]
  );
  return findById(insertId);
}

const COLUMN_BY_FIELD = {
  name: 'name',
  email: 'email',
  role: 'role',
  is_active: 'is_active',
  avatar: 'avatar',
  department_id: 'department_id',
  manager_id: 'manager_id',
  employee_code: 'employee_code',
  job_title: 'job_title',
  phone: 'phone',
  hire_date: 'hire_date',
  timezone: 'timezone',
  capacity_hours_per_week: 'capacity_hours_per_week',
  must_change_password: 'must_change_password',
};

/**
 * Apply a partial update. Only the columns present in `changes` are written, so
 * an omitted field can never be clobbered with NULL.
 */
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
    `UPDATE users
        SET ${assignments.join(', ')},
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE id = ?`,
    params
  );
  return findById(id);
}

async function deactivate(id) {
  const { affectedRows } = await db.execute(
    `UPDATE users
        SET is_active = 0,
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE id = ?`,
    [id]
  );
  return affectedRows > 0;
}

async function setPassword(id, passwordHash, { mustChangePassword = false } = {}) {
  const { affectedRows } = await db.execute(
    `UPDATE users
        SET password_hash = ?, must_change_password = ?,
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE id = ?`,
    [passwordHash, mustChangePassword ? 1 : 0, id]
  );
  return affectedRows > 0;
}

async function countActiveAdmins(excludeId = null) {
  const row = excludeId
    ? await db.queryOne(
        `SELECT COUNT(*) AS total FROM users
          WHERE role IN ('system_admin','admin') AND is_active = 1 AND id <> ?`,
        [excludeId]
      )
    : await db.queryOne(
        `SELECT COUNT(*) AS total FROM users
          WHERE role IN ('system_admin','admin') AND is_active = 1`
      );
  return Number(row?.total || 0);
}

/**
 * True when making `managerId` the manager of `userId` would create a cycle in
 * the reporting line. Walks up from the proposed manager.
 */
async function wouldCreateManagerCycle(userId, managerId) {
  if (Number(userId) === Number(managerId)) return true;

  const row = await db.queryOne(
    `WITH RECURSIVE chain(id, manager_id) AS (
       SELECT id, manager_id FROM users WHERE id = ?
       UNION ALL
       SELECT u.id, u.manager_id
         FROM users u
         JOIN chain c ON u.id = c.manager_id
        WHERE c.manager_id IS NOT NULL
     )
     SELECT 1 AS found FROM chain WHERE id = ? LIMIT 1`,
    [managerId, userId]
  );
  return Boolean(row);
}

module.exports = {
  DETAIL_SELECT,
  list,
  count,
  listAssignable,
  findById,
  findByEmail,
  findActiveDepartment,
  create,
  update,
  deactivate,
  setPassword,
  countActiveAdmins,
  wouldCreateManagerCycle,
};
