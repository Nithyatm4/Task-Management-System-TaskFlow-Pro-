'use strict';

/** Data access for the tasks module. Every SQL statement about tasks lives here. */

const db = require('../../config/database');

const BASE_SELECT = `
  SELECT t.id, t.title, t.description, t.priority, t.status, t.due_date,
         t.start_date, t.estimated_hours, t.parent_task_id,
         t.recurrence_rule, t.template_id, t.completed_at, t.archived_at,
         t.created_by, t.assigned_to, t.team_id, t.project_id, t.tags,
         t.created_at, t.updated_at,
         u1.name AS creator_name,
         u2.name AS assignee_name,
         u2.avatar AS assignee_avatar,
         tm.name AS team_name,
         p.name AS project_name,
         oc.title AS parent_title,
         (SELECT COUNT(*) FROM attachments a WHERE a.task_id = t.id) AS attachment_count,
         (SELECT COUNT(*) FROM comments c WHERE c.task_id = t.id) AS comment_count,
         (SELECT COUNT(*) FROM tasks s WHERE s.parent_task_id = t.id AND s.archived_at IS NULL) AS subtask_total,
         (SELECT COUNT(*) FROM tasks s WHERE s.parent_task_id = t.id AND s.archived_at IS NULL AND s.status IN ('completed','done')) AS subtask_done
    FROM tasks t
    LEFT JOIN users u1 ON t.created_by = u1.id
    LEFT JOIN users u2 ON t.assigned_to = u2.id
    LEFT JOIN teams tm ON t.team_id = tm.id
    LEFT JOIN projects p ON t.project_id = p.id
    LEFT JOIN tasks oc ON t.parent_task_id = oc.id`;

const SORT_COLUMNS = {
  createdAt: 't.created_at',
  dueDate: 't.due_date',
  // SQLite has no FIELD() function, so the business ordering is expressed as an
  // explicit CASE. The ELSE branch puts anything unexpected last instead of NULL.
  priority:
    "CASE t.priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 ELSE 4 END",
  status:
    "CASE t.status WHEN 'backlog' THEN 1 WHEN 'todo' THEN 2 WHEN 'inprogress' THEN 3 WHEN 'in_review' THEN 4 WHEN 'blocked' THEN 5 WHEN 'completed' THEN 6 WHEN 'done' THEN 6 WHEN 'cancelled' THEN 7 ELSE 8 END",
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
    parentId,
    templateId,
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
  if (parentId) {
    conditions.push('t.parent_task_id = ?');
    params.push(parentId);
  }
  if (templateId) {
    conditions.push('t.template_id = ?');
    params.push(templateId);
  }
  if (search) {
    conditions.push("(t.title LIKE ? ESCAPE '\\' OR t.description LIKE ? ESCAPE '\\')");
    const term = `%${db.likeEscape(search)}%`;
    params.push(term, term);
  }
  if (overdue) {
    conditions.push(
      "t.due_date IS NOT NULL AND t.due_date < date('now') AND t.status NOT IN ('completed','done','cancelled')"
    );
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
        SUM(CASE WHEN t.status = 'backlog' THEN 1 ELSE 0 END) AS backlog,
        SUM(CASE WHEN t.status = 'todo' THEN 1 ELSE 0 END) AS todo,
        SUM(CASE WHEN t.status = 'inprogress' THEN 1 ELSE 0 END) AS inprogress,
        SUM(CASE WHEN t.status = 'in_review' THEN 1 ELSE 0 END) AS in_review,
        SUM(CASE WHEN t.status = 'blocked' THEN 1 ELSE 0 END) AS blocked,
        SUM(CASE WHEN t.status IN ('completed','done') THEN 1 ELSE 0 END) AS completed,
        SUM(CASE WHEN t.status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled,
        SUM(CASE WHEN t.due_date IS NOT NULL AND t.due_date < date('now') AND t.status NOT IN ('completed','done','cancelled') THEN 1 ELSE 0 END) AS overdue,
        SUM(CASE WHEN t.due_date = date('now') AND t.status NOT IN ('completed','done','cancelled') THEN 1 ELSE 0 END) AS dueToday,
        SUM(CASE WHEN t.assigned_to IS NULL THEN 1 ELSE 0 END) AS unassigned
     FROM tasks t ${where}`,
    visibilityParams
  );

  const completed = Number(row?.completed || 0);
  return {
    total: Number(row?.total || 0),
    backlog: Number(row?.backlog || 0),
    todo: Number(row?.todo || 0),
    inprogress: Number(row?.inprogress || 0),
    in_review: Number(row?.in_review || 0),
    blocked: Number(row?.blocked || 0),
    completed,
    cancelled: Number(row?.cancelled || 0),
    // Legacy alias: earlier dashboards render a "Done" card from `done`.
    done: completed,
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
       (title, description, priority, status, due_date, start_date, estimated_hours,
        created_by, assigned_to, team_id, project_id, parent_task_id, recurrence_rule,
        template_id, tags)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      fields.title,
      fields.description ?? null,
      fields.priority ?? 'medium',
      fields.status ?? 'todo',
      fields.due_date ?? null,
      fields.start_date ?? null,
      fields.estimated_hours ?? null,
      fields.created_by,
      fields.assigned_to ?? null,
      fields.team_id ?? null,
      fields.project_id ?? null,
      fields.parent_task_id ?? null,
      fields.recurrence_rule ?? null,
      fields.template_id ?? null,
      fields.tags ?? null,
    ]
  );
  return insertId;
}

const COLUMN_BY_FIELD = {
  title: 'title',
  description: 'description',
  priority: 'priority',
  due_date: 'due_date',
  start_date: 'start_date',
  estimated_hours: 'estimated_hours',
  assigned_to: 'assigned_to',
  team_id: 'team_id',
  project_id: 'project_id',
  recurrence_rule: 'recurrence_rule',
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
  // `completed_at` is part of the status write: entering a terminal-complete
  // state stamps it, moving anywhere else clears it.
  const enteringComplete = status === 'completed' || status === 'done';
  const { affectedRows } = await db.execute(
    `UPDATE tasks
        SET status = ?,
            completed_at = ${enteringComplete ? "strftime('%Y-%m-%dT%H:%M:%fZ','now')" : 'NULL'},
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
            c.parent_comment_id, c.edited_at, c.deleted_at,
            u.name AS author, u.avatar AS author_avatar,
            pu.name AS parent_author
       FROM comments c
       JOIN users u ON c.user_id = u.id
       LEFT JOIN comments pc ON c.parent_comment_id = pc.id
       LEFT JOIN users pu ON pc.user_id = pu.id
      WHERE c.task_id = ? AND c.deleted_at IS NULL
      ORDER BY c.created_at ASC, c.id ASC`,
    [taskId]
  );
}

async function findComment(commentId) {
  return db.queryOne(
    'SELECT * FROM comments WHERE id = ? AND deleted_at IS NULL LIMIT 1',
    [commentId]
  );
}

async function addComment({ taskId, userId, text, parentCommentId = null }) {
  const { insertId } = await db.execute(
    `INSERT INTO comments (task_id, user_id, comment_text, parent_comment_id)
     VALUES (?, ?, ?, ?)`,
    [taskId, userId, text, parentCommentId]
  );
  return insertId;
}

// ── approvals ───────────────────────────────────────────────────────────────

const APPROVAL_SELECT = `
  SELECT a.id, a.entity_type, a.entity_id, a.requested_by, a.approver_id,
         a.status, a.request_note, a.decision_note, a.decided_at,
         a.created_at, a.updated_at,
         requester.name AS requested_by_name,
         approver.name AS approver_name, approver.email AS approver_email
    FROM task_approvals a
    JOIN users requester ON a.requested_by = requester.id
    LEFT JOIN users approver ON a.approver_id = approver.id`;

async function listApprovals(taskId) {
  return db.query(
    `${APPROVAL_SELECT}
      WHERE a.entity_type = 'task' AND a.entity_id = ?
      ORDER BY CASE WHEN a.status = 'pending' THEN 0 ELSE 1 END,
               a.created_at DESC, a.id DESC`,
    [taskId]
  );
}

async function findApproval(taskId, approvalId) {
  return db.queryOne(
    `${APPROVAL_SELECT}
      WHERE a.id = ? AND a.entity_type = 'task' AND a.entity_id = ?
      LIMIT 1`,
    [approvalId, taskId]
  );
}

async function findPendingApproval(taskId) {
  return db.queryOne(
    `${APPROVAL_SELECT}
      WHERE a.entity_type = 'task' AND a.entity_id = ? AND a.status = 'pending'
      ORDER BY a.created_at DESC, a.id DESC
      LIMIT 1`,
    [taskId]
  );
}

async function createApproval({ taskId, requestedBy, approverId, note }) {
  const { insertId } = await db.execute(
    `INSERT INTO task_approvals
       (entity_type, entity_id, requested_by, approver_id, status, request_note)
     VALUES ('task', ?, ?, ?, 'pending', ?)`,
    [taskId, requestedBy, approverId, note ?? null]
  );
  return insertId;
}

async function decideApproval({ approvalId, status, decisionNote }) {
  const { affectedRows } = await db.execute(
    `UPDATE task_approvals
        SET status = ?,
            decision_note = ?,
            decided_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE id = ? AND status = 'pending'`,
    [status, decisionNote ?? null, approvalId]
  );
  return affectedRows > 0;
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

// ── subtasks ────────────────────────────────────────────────────────────────

async function listSubtasks(parentId) {
  return db.query(
    `${BASE_SELECT} WHERE t.parent_task_id = ? ORDER BY t.created_at ASC, t.id ASC`,
    [parentId]
  );
}

// ── dependencies ────────────────────────────────────────────────────────────

async function listDependencies(taskId) {
  return db.query(
    `SELECT d.id, d.task_id, d.depends_on_task_id, d.dependency_type, d.is_mandatory,
            d.lag_days, d.waived_by, d.waived_at, d.waiver_reason, d.created_by, d.created_at,
            dep.title AS depends_on_title, dep.status AS depends_on_status,
            dep.due_date AS depends_on_due_date
       FROM task_dependencies d
       JOIN tasks dep ON dep.id = d.depends_on_task_id
      WHERE d.task_id = ?
      ORDER BY d.id ASC`,
    [taskId]
  );
}

async function listDependents(taskId) {
  return db.query(
    `SELECT d.id, d.task_id, d.depends_on_task_id, d.dependency_type, d.is_mandatory,
            d.lag_days, d.waived_by, d.waived_at, d.waiver_reason,
            t.title AS task_title, t.status AS task_status
       FROM task_dependencies d
       JOIN tasks t ON t.id = d.task_id
      WHERE d.depends_on_task_id = ?
      ORDER BY d.id ASC`,
    [taskId]
  );
}

async function findDependency(taskId, dependencyId) {
  return db.queryOne(
    'SELECT * FROM task_dependencies WHERE id = ? AND task_id = ? LIMIT 1',
    [dependencyId, taskId]
  );
}

async function findDependencyPair(taskId, dependsOnTaskId) {
  return db.queryOne(
    'SELECT * FROM task_dependencies WHERE task_id = ? AND depends_on_task_id = ? LIMIT 1',
    [taskId, dependsOnTaskId]
  );
}

async function insertDependency({ taskId, dependsOnTaskId, dependencyType, isMandatory, lagDays, createdBy }) {
  const { insertId } = await db.execute(
    `INSERT INTO task_dependencies
       (task_id, depends_on_task_id, dependency_type, is_mandatory, lag_days, created_by)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [taskId, dependsOnTaskId, dependencyType, isMandatory ? 1 : 0, lagDays, createdBy]
  );
  return insertId;
}

async function removeDependency(id) {
  const { affectedRows } = await db.execute('DELETE FROM task_dependencies WHERE id = ?', [id]);
  return affectedRows > 0;
}

async function waiveDependency(id, { waivedBy, reason }) {
  const { affectedRows } = await db.execute(
    `UPDATE task_dependencies
        SET waived_by = ?, waived_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), waiver_reason = ?
      WHERE id = ?`,
    [waivedBy, reason, id]
  );
  return affectedRows > 0;
}

/** Mandatory, unwaived dependencies whose predecessor is not finished. */
async function unfinishedDependencies(taskId) {
  return db.query(
    `SELECT d.id, d.depends_on_task_id, dep.title, dep.status
       FROM task_dependencies d
       JOIN tasks dep ON dep.id = d.depends_on_task_id
      WHERE d.task_id = ?
        AND d.is_mandatory = 1
        AND d.waived_at IS NULL
        AND dep.status NOT IN ('completed','done','cancelled')
      ORDER BY d.id ASC`,
    [taskId]
  );
}

async function taskExists(id) {
  const row = await db.queryOne('SELECT id FROM tasks WHERE id = ? LIMIT 1', [id]);
  return Boolean(row);
}

// ── templates ───────────────────────────────────────────────────────────────

const TEMPLATE_SELECT = `
  SELECT tt.id, tt.name, tt.description, tt.default_priority, tt.default_estimated_hours,
         tt.created_by, tt.is_active, tt.created_at, tt.updated_at,
         u.name AS creator_name,
         (SELECT COUNT(*) FROM task_template_items i WHERE i.template_id = tt.id) AS item_count
    FROM task_templates tt
    JOIN users u ON tt.created_by = u.id`;

async function listTemplates({ includeInactive = false } = {}) {
  const where = includeInactive ? '' : 'WHERE tt.is_active = 1';
  return db.query(`${TEMPLATE_SELECT} ${where} ORDER BY tt.name ASC, tt.id ASC`);
}

async function findTemplate(id) {
  return db.queryOne(`${TEMPLATE_SELECT} WHERE tt.id = ? LIMIT 1`, [id]);
}

async function findTemplateByName(name) {
  return db.queryOne(
    'SELECT id FROM task_templates WHERE name = ? COLLATE NOCASE LIMIT 1',
    [name]
  );
}

async function createTemplate(fields) {
  const { insertId } = await db.execute(
    `INSERT INTO task_templates
       (name, description, default_priority, default_estimated_hours, created_by, is_active)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      fields.name,
      fields.description ?? null,
      fields.default_priority ?? 'medium',
      fields.default_estimated_hours ?? null,
      fields.created_by,
      fields.is_active === false ? 0 : 1,
    ]
  );
  return insertId;
}

const TEMPLATE_COLUMNS = {
  name: 'name',
  description: 'description',
  default_priority: 'default_priority',
  default_estimated_hours: 'default_estimated_hours',
  is_active: 'is_active',
};

async function updateTemplate(id, changes) {
  const assignments = [];
  const params = [];
  for (const [field, column] of Object.entries(TEMPLATE_COLUMNS)) {
    if (!Object.prototype.hasOwnProperty.call(changes, field)) continue;
    assignments.push(`${column} = ?`);
    params.push(field === 'is_active' ? (changes[field] ? 1 : 0) : changes[field]);
  }
  if (!assignments.length) return false;
  params.push(id);
  const { affectedRows } = await db.execute(
    `UPDATE task_templates
        SET ${assignments.join(', ')},
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE id = ?`,
    params
  );
  return affectedRows > 0;
}

async function removeTemplate(id) {
  const { affectedRows } = await db.execute('DELETE FROM task_templates WHERE id = ?', [id]);
  return affectedRows > 0;
}

async function listTemplateItems(templateId) {
  return db.query(
    `SELECT id, template_id, parent_item_id, title, description, priority,
            estimated_hours, offset_days, position, created_at
       FROM task_template_items
      WHERE template_id = ?
      ORDER BY position ASC, id ASC`,
    [templateId]
  );
}

/** Replace the whole item list atomically (the API treats items as a set). */
async function replaceTemplateItems(templateId, items) {
  return db.transaction(async (handle) => {
    handle.prepare('DELETE FROM task_template_items WHERE template_id = ?').run(templateId);
    const insert = handle.prepare(
      `INSERT INTO task_template_items
         (template_id, title, description, priority, estimated_hours, offset_days, position)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    items.forEach((item, index) => {
      insert.run(
        templateId,
        item.title,
        item.description ?? null,
        item.priority ?? 'medium',
        item.estimated_hours ?? null,
        item.offset_days ?? 0,
        item.position ?? index
      );
    });
    return items.length;
  });
}

/**
 * Atomic parent-task + subtask insert. Used by "create from template", where a
 * half-created task tree would be worse than none at all.
 */
async function createWithSubtasks(parent, subtasks = []) {
  return db.transaction(async (handle) => {
    const insert = handle.prepare(
      `INSERT INTO tasks
         (title, description, priority, status, due_date, start_date, estimated_hours,
          created_by, assigned_to, team_id, project_id, parent_task_id, recurrence_rule,
          template_id, tags)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    const parentResult = insert.run(
      parent.title,
      parent.description ?? null,
      parent.priority ?? 'medium',
      parent.status ?? 'todo',
      parent.due_date ?? null,
      parent.start_date ?? null,
      parent.estimated_hours ?? null,
      parent.created_by,
      parent.assigned_to ?? null,
      parent.team_id ?? null,
      parent.project_id ?? null,
      null,
      parent.recurrence_rule ?? null,
      parent.template_id ?? null,
      parent.tags ?? null
    );
    const parentId = Number(parentResult.lastInsertRowid);

    for (const sub of subtasks) {
      insert.run(
        sub.title,
        sub.description ?? null,
        sub.priority ?? 'medium',
        'todo',
        sub.due_date ?? null,
        sub.start_date ?? null,
        sub.estimated_hours ?? null,
        parent.created_by,
        sub.assigned_to ?? null,
        parent.team_id ?? null,
        parent.project_id ?? null,
        parentId,
        null,
        parent.template_id ?? null,
        null
      );
    }

    return parentId;
  });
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
  findComment,
  addComment,
  listApprovals,
  findApproval,
  findPendingApproval,
  createApproval,
  decideApproval,
  listAttachments,
  addAttachment,
  findAttachment,
  removeAttachment,
  listSubtasks,
  listDependencies,
  listDependents,
  findDependency,
  findDependencyPair,
  insertDependency,
  removeDependency,
  waiveDependency,
  unfinishedDependencies,
  taskExists,
  listTemplates,
  findTemplate,
  findTemplateByName,
  createTemplate,
  updateTemplate,
  removeTemplate,
  listTemplateItems,
  replaceTemplateItems,
  createWithSubtasks,
};
