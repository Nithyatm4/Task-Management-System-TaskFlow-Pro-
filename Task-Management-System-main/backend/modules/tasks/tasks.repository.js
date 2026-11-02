'use strict';

/** Data access for the tasks module. Every SQL statement about tasks lives here. */

const db = require('../../config/database');

const BASE_SELECT = `
  SELECT t.id, t.title, t.description, t.priority, t.status, t.due_date,
         t.created_by, t.assigned_to, t.team_id, t.project_id, t.tags,
         t.created_at, t.updated_at,
         u1.name AS creator_name,
         u2.name AS assignee_name,
         u2.avatar AS assignee_avatar,
         tm.name AS team_name,
         p.name AS project_name,
         (SELECT COUNT(*) FROM attachments a WHERE a.task_id = t.id) AS attachment_count,
         (SELECT COUNT(*) FROM comments c WHERE c.task_id = t.id) AS comment_count
    FROM tasks t
    LEFT JOIN users u1 ON t.created_by = u1.id
    LEFT JOIN users u2 ON t.assigned_to = u2.id
    LEFT JOIN teams tm ON t.team_id = tm.id
    LEFT JOIN projects p ON t.project_id = p.id`;

const SORT_COLUMNS = {
  createdAt: 't.created_at',
  dueDate: 't.due_date',
  // SQLite has no FIELD() function, so the business ordering is expressed as an
  // explicit CASE. The ELSE branch puts anything unexpected last instead of NULL.
  priority:
    "CASE t.priority WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 ELSE 4 END",
  status:
    "CASE t.status WHEN 'todo' THEN 1 WHEN 'inprogress' THEN 2 WHEN 'done' THEN 3 ELSE 4 END",
  title: 't.title',
};

/**
 * @param {object} options
 * @param {string|null} options.visibilityClause  enforced row filter from the policy
 * @param {Array} options.visibilityParams
 */
async function list(options) {
  const {
    visibilityClause,
    visibilityParams = [],
    status,
    priority,
    assignedTo,
    teamId,
    projectId,
    search,
    overdue,
    limit = 20,
    offset = 0,
    sort = 'createdAt',
    order = 'desc',
  } = options;

  const conditions = [];
  const params = [];

  if (visibilityClause) {
    conditions.push(visibilityClause);
    params.push(...visibilityParams);
  }
  if (status) {
    conditions.push('t.status = ?');
    params.push(status);
  }
  if (priority) {
    conditions.push('t.priority = ?');
    params.push(priority);
  }
  if (assignedTo) {
    conditions.push('t.assigned_to = ?');
    params.push(assignedTo);
  }
  if (teamId) {
    conditions.push('t.team_id = ?');
    params.push(teamId);
  }
  if (projectId) {
    conditions.push('t.project_id = ?');
    params.push(projectId);
  }
  if (search) {
    conditions.push("(t.title LIKE ? ESCAPE '\\' OR t.description LIKE ? ESCAPE '\\')");
    const term = `%${db.likeEscape(search)}%`;
    params.push(term, term);
  }
  if (overdue) {
    conditions.push("t.due_date IS NOT NULL AND t.due_date < date('now') AND t.status <> 'done'");
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

  // Only a key from SORT_COLUMNS can become an ORDER BY fragment; anything else
  // falls back to the default. The interpolated value therefore comes from a
  // fixed map, never from the request.
  const sortColumn = SORT_COLUMNS[sort] || SORT_COLUMNS.createdAt;
  const sortDirection = String(order).toLowerCase() === 'asc' ? 'ASC' : 'DESC';

  const rows = await db.query(
    `${BASE_SELECT} ${where} ORDER BY ${sortColumn} ${sortDirection}, t.id DESC LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );

  const totalRow = await db.queryOne(`SELECT COUNT(*) AS total FROM tasks t ${where}`, params);

  return { rows, total: Number(totalRow?.total || 0) };
}

/** Aggregates for the dashboard, computed in SQL instead of in the browser. */
async function stats({ visibilityClause, visibilityParams = [] } = {}) {
  const where = visibilityClause ? `WHERE ${visibilityClause}` : '';
  const row = await db.queryOne(
    `SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN t.status = 'todo' THEN 1 ELSE 0 END) AS todo,
        SUM(CASE WHEN t.status = 'inprogress' THEN 1 ELSE 0 END) AS inprogress,
        SUM(CASE WHEN t.status = 'done' THEN 1 ELSE 0 END) AS done,
        SUM(CASE WHEN t.due_date IS NOT NULL AND t.due_date < date('now') AND t.status <> 'done' THEN 1 ELSE 0 END) AS overdue,
        SUM(CASE WHEN t.due_date = date('now') AND t.status <> 'done' THEN 1 ELSE 0 END) AS dueToday,
        SUM(CASE WHEN t.assigned_to IS NULL THEN 1 ELSE 0 END) AS unassigned
     FROM tasks t ${where}`,
    visibilityParams
  );

  return {
    total: Number(row?.total || 0),
    todo: Number(row?.todo || 0),
    inprogress: Number(row?.inprogress || 0),
    done: Number(row?.done || 0),
    overdue: Number(row?.overdue || 0),
    dueToday: Number(row?.dueToday || 0),
    unassigned: Number(row?.unassigned || 0),
  };
}

async function findById(id) {
  return db.queryOne(`${BASE_SELECT} WHERE t.id = ? LIMIT 1`, [id]);
}

async function findRaw(id) {
  return db.queryOne('SELECT * FROM tasks WHERE id = ? LIMIT 1', [id]);
}

async function teamExists(teamId) {
  const row = await db.queryOne('SELECT id FROM teams WHERE id = ? LIMIT 1', [teamId]);
  return Boolean(row);
}

async function create(fields) {
  const { insertId } = await db.execute(
    `INSERT INTO tasks
       (title, description, priority, status, due_date, created_by, assigned_to, team_id, project_id, tags)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      fields.title,
      fields.description ?? null,
      fields.priority ?? 'medium',
      fields.status ?? 'todo',
      fields.due_date ?? null,
      fields.created_by,
      fields.assigned_to ?? null,
      fields.team_id ?? null,
      fields.project_id ?? null,
      fields.tags ?? null,
    ]
  );
  return insertId;
}

const COLUMN_BY_FIELD = {
  title: 'title',
  description: 'description',
  priority: 'priority',
  status: 'status',
  due_date: 'due_date',
  assigned_to: 'assigned_to',
  team_id: 'team_id',
  project_id: 'project_id',
  tags: 'tags',
};

/** Partial update: only supplied columns are written. */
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
    `UPDATE tasks
        SET ${assignments.join(', ')},
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE id = ?`,
    params
  );
  return affectedRows > 0;
}

async function updateStatus(id, status) {
  const { affectedRows } = await db.execute(
    `UPDATE tasks
        SET status = ?,
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE id = ?`,
    [status, id]
  );
  return affectedRows > 0;
}

async function remove(id) {
  const { affectedRows } = await db.execute('DELETE FROM tasks WHERE id = ?', [id]);
  return affectedRows > 0;
}

// ── comments ────────────────────────────────────────────────────────────────

async function listComments(taskId) {
  return db.query(
    `SELECT c.id, c.task_id, c.user_id, c.comment_text, c.created_at,
            u.name AS author, u.avatar AS author_avatar
       FROM comments c
       JOIN users u ON c.user_id = u.id
      WHERE c.task_id = ?
      ORDER BY c.created_at ASC, c.id ASC`,
    [taskId]
  );
}

async function addComment({ taskId, userId, text }) {
  const { insertId } = await db.execute(
    'INSERT INTO comments (task_id, user_id, comment_text) VALUES (?, ?, ?)',
    [taskId, userId, text]
  );
  return insertId;
}

// ── attachments ─────────────────────────────────────────────────────────────

async function listAttachments(taskId) {
  return db.query(
    `SELECT a.id, a.task_id, a.uploaded_by, a.file_name, a.file_path,
            a.file_type, a.file_size, a.uploaded_at,
            u.name AS uploader
       FROM attachments a
       JOIN users u ON a.uploaded_by = u.id
      WHERE a.task_id = ?
      ORDER BY a.uploaded_at DESC, a.id DESC`,
    [taskId]
  );
}

async function addAttachment({ taskId, uploadedBy, fileName, filePath, fileType, fileSize }) {
  const { insertId } = await db.execute(
    `INSERT INTO attachments (task_id, uploaded_by, file_name, file_path, file_type, file_size)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [taskId, uploadedBy, fileName, filePath, fileType, fileSize]
  );
  return insertId;
}

async function findAttachment(taskId, attachmentId) {
  return db.queryOne(
    'SELECT * FROM attachments WHERE id = ? AND task_id = ? LIMIT 1',
    [attachmentId, taskId]
  );
}

async function removeAttachment(attachmentId) {
  const { affectedRows } = await db.execute('DELETE FROM attachments WHERE id = ?', [attachmentId]);
  return affectedRows > 0;
}

module.exports = {
  SORT_COLUMNS,
  list,
  stats,
  findById,
  findRaw,
  teamExists,
  create,
  update,
  updateStatus,
  remove,
  listComments,
  addComment,
  listAttachments,
  addAttachment,
  findAttachment,
  removeAttachment,
};
