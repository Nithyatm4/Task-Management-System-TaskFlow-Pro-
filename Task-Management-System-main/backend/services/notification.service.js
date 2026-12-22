'use strict';

/**
 * Notification fan-out and preference handling.
 *
 * One module owns "something happened, tell the right people". It is also the
 * deduplication boundary: every repeated event (deadline day, mention on one
 * comment, approval decision) carries a deterministic `dedupe_key`, so retries
 * and overlapping jobs cannot create duplicate in-app or e-mail notifications.
 *
 * Channel preferences are stored in `notification_preferences`; a missing row
 * means "enabled", so existing users keep all notifications after an upgrade.
 */

const db = require('../config/database');
const logger = require('../config/logger');
const emailService = require('./email.service');
const permissionService = require('./permission.service');
const realtime = require('./realtime.service');

const TYPES = Object.freeze({
  DEADLINE: 'deadline',
  ASSIGNED: 'assigned',
  UPDATED: 'updated',
  COMPLETED: 'completed',
  COMMENT: 'comment',
  REASSIGNED: 'reassigned',
  DEADLINE_CHANGED: 'deadline_changed',
  DEADLINE_APPROACHING: 'deadline_approaching',
  MENTION: 'mention',
  APPROVAL_REQUEST: 'approval_request',
  APPROVAL_RESULT: 'approval_result',
  PROJECT_UPDATE: 'project_update',
});

const CHANNELS = Object.freeze(['in_app', 'email']);

const EVENT_TYPES = Object.freeze([
  { type: TYPES.ASSIGNED, label: 'Task assigned to me' },
  { type: TYPES.REASSIGNED, label: 'Task reassigned to me' },
  { type: TYPES.DEADLINE, label: 'Deadline reminder' },
  { type: TYPES.DEADLINE_CHANGED, label: 'Deadline changed' },
  { type: TYPES.COMMENT, label: 'New comment on my task' },
  { type: TYPES.MENTION, label: 'I am mentioned in a comment' },
  { type: TYPES.APPROVAL_REQUEST, label: 'Task approval requested' },
  { type: TYPES.APPROVAL_RESULT, label: 'My approval request was decided' },
  { type: TYPES.PROJECT_UPDATE, label: 'Important project update' },
  { type: TYPES.UPDATED, label: 'Task status updated' },
  { type: TYPES.COMPLETED, label: 'Task completed' },
]);

const STATUS_LABELS = {
  backlog: 'Backlog',
  todo: 'To Do',
  inprogress: 'In Progress',
  in_review: 'In Review',
  blocked: 'Blocked',
  completed: 'Completed',
  done: 'Completed',
  cancelled: 'Cancelled',
};

const MENTION_PATTERN = /@([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;

function mapRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    userId: Number(row.user_id),
    taskId: row.task_id === null ? null : Number(row.task_id),
    taskTitle: row.task_title ?? null,
    entityType: row.entity_type ?? null,
    entityId: row.entity_id === null || row.entity_id === undefined
      ? null
      : Number(row.entity_id),
    message: row.message,
    type: row.type,
    isRead: Boolean(row.is_read),
    readAt: row.read_at ?? null,
    createdAt: row.created_at,
  };
}

// ── preferences ────────────────────────────────────────────────────────────

function defaultPreferences() {
  return EVENT_TYPES.map((event) => ({
    eventType: event.type,
    label: event.label,
    inApp: true,
    email: true,
  }));
}

async function getPreferences(userId) {
  const rows = await db.query(
    `SELECT channel, event_type, enabled
       FROM notification_preferences
      WHERE user_id = ?`,
    [userId]
  );
  const stored = new Map();
  for (const row of rows) {
    stored.set(`${row.channel}:${row.event_type}`, Boolean(row.enabled));
  }

  return defaultPreferences().map((event) => ({
    ...event,
    inApp: stored.has(`in_app:${event.eventType}`)
      ? stored.get(`in_app:${event.eventType}`)
      : true,
    email: stored.has(`email:${event.eventType}`)
      ? stored.get(`email:${event.eventType}`)
      : true,
  }));
}

async function isEnabled(userId, channel, eventType) {
  if (!CHANNELS.includes(channel)) return false;
  const row = await db.queryOne(
    `SELECT enabled FROM notification_preferences
      WHERE user_id = ? AND channel = ? AND event_type = ?`,
    [userId, channel, eventType]
  );
  return row ? Boolean(row.enabled) : true;
}

/**
 * Upsert one row per channel/event supplied. Omitted channels are untouched.
 * @param {number} userId
 * @param {Array<{event_type:string,in_app?:boolean,email?:boolean}>} entries
 */
async function updatePreferences(userId, entries) {
  const allowed = new Set(EVENT_TYPES.map((event) => event.type));
  const clean = entries.filter((entry) => allowed.has(entry.event_type));

  if (clean.length) {
    await db.transaction(async (conn) => {
      const statement = conn.prepare(
        `INSERT INTO notification_preferences (user_id, channel, event_type, enabled)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id, channel, event_type)
         DO UPDATE SET enabled = excluded.enabled,
                       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`
      );
      for (const entry of clean) {
        if (entry.in_app !== undefined) {
          statement.run(userId, 'in_app', entry.event_type, entry.in_app ? 1 : 0);
        }
        if (entry.email !== undefined) {
          statement.run(userId, 'email', entry.event_type, entry.email ? 1 : 0);
        }
      }
    });
  }

  return getPreferences(userId);
}

// ── create / read / update ─────────────────────────────────────────────────

/**
 * Insert one in-app notification (unless the user disabled that event) and push
 * it to any connected sockets.
 *
 * @returns {Promise<number|null>} notification id, or null when skipped
 */
async function create({
  userId,
  taskId = null,
  message,
  type = TYPES.UPDATED,
  entityType = null,
  entityId = null,
  dedupeKey = null,
  respectPreferences = true,
}) {
  try {
    if (respectPreferences && !(await isEnabled(userId, 'in_app', type))) {
      logger.debug('notification.in_app_disabled', { userId, type });
      return null;
    }

    let insertId = 0;
    let affectedRows = 0;

    if (dedupeKey) {
      const result = await db.execute(
        `INSERT INTO notifications
           (user_id, task_id, entity_type, entity_id, message, type, dedupe_key)
         SELECT ?, ?, ?, ?, ?, ?, ?
          WHERE NOT EXISTS (
            SELECT 1 FROM notifications
             WHERE user_id = ? AND dedupe_key = ?
          )`,
        [userId, taskId, entityType, entityId, message, type, dedupeKey, userId, dedupeKey]
      );
      insertId = Number(result.insertId || 0);
      affectedRows = Number(result.affectedRows || 0);
    } else {
      const result = await db.execute(
        `INSERT INTO notifications
           (user_id, task_id, entity_type, entity_id, message, type)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [userId, taskId, entityType, entityId, message, type]
      );
      insertId = Number(result.insertId || 0);
      affectedRows = Number(result.affectedRows || 0);
    }

    if (!affectedRows || !insertId) return null;

    const row = await db.queryOne(
      `SELECT n.*, t.title AS task_title
         FROM notifications n
         LEFT JOIN tasks t ON n.task_id = t.id
        WHERE n.id = ?`,
      [insertId]
    );
    realtime.emitToUser(userId, 'notification:new', mapRow(row));
    return insertId;
  } catch (error) {
    logger.error('notification.create.failed', { message: error.message, userId, taskId, type });
    return null;
  }
}

/**
 * Insert a notification at most once per user, task and day. Used by the
 * deadline job so re-running it (or running two instances) does not spam.
 */
async function createDailyOnce({ userId, taskId, message, type = TYPES.DEADLINE }) {
  try {
    const day = await db.queryOne("SELECT date('now') AS day");
    const dedupeKey = `deadline:${userId}:${taskId}:${day.day}`;
    const id = await create({
      userId,
      taskId,
      message,
      type,
      entityType: 'task',
      entityId: taskId,
      dedupeKey,
    });
    return { created: Boolean(id), id, dedupeKey };
  } catch (error) {
    logger.error('notification.daily.failed', { message: error.message, userId, taskId });
    return { created: false, id: null };
  }
}

async function listForUser(userId, { limit = 50, offset = 0, unreadOnly = false, type = null } = {}) {
  const conditions = ['n.user_id = ?'];
  const params = [userId];

  if (unreadOnly) conditions.push('n.is_read = 0');
  if (type) {
    conditions.push('n.type = ?');
    params.push(type);
  }

  params.push(limit, offset);
  return db.query(
    `SELECT n.*, t.title AS task_title
       FROM notifications n
       LEFT JOIN tasks t ON n.task_id = t.id
      WHERE ${conditions.join(' AND ')}
      ORDER BY n.created_at DESC, n.id DESC
      LIMIT ? OFFSET ?`,
    params
  );
}

async function countForUser(userId, { unreadOnly = false, type = null } = {}) {
  const conditions = ['user_id = ?'];
  const params = [userId];
  if (unreadOnly) conditions.push('is_read = 0');
  if (type) {
    conditions.push('type = ?');
    params.push(type);
  }
  const row = await db.queryOne(
    `SELECT COUNT(*) AS total FROM notifications WHERE ${conditions.join(' AND ')}`,
    params
  );
  return Number(row?.total || 0);
}

async function unreadCount(userId) {
  const row = await db.queryOne(
    'SELECT COUNT(*) AS total FROM notifications WHERE user_id = ? AND is_read = 0',
    [userId]
  );
  return Number(row?.total || 0);
}

async function markRead(userId, notificationId) {
  const { affectedRows } = await db.execute(
    `UPDATE notifications
        SET is_read = 1,
            read_at = COALESCE(read_at, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      WHERE id = ? AND user_id = ? AND is_read = 0`,
    [notificationId, userId]
  );
  return affectedRows > 0;
}

async function markAllRead(userId) {
  const { affectedRows } = await db.execute(
    `UPDATE notifications
        SET is_read = 1,
            read_at = COALESCE(read_at, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      WHERE user_id = ? AND is_read = 0`,
    [userId]
  );
  return affectedRows;
}

async function deleteForUser(userId, notificationId) {
  const { affectedRows } = await db.execute(
    'DELETE FROM notifications WHERE id = ? AND user_id = ?',
    [notificationId, userId]
  );
  return affectedRows > 0;
}

// ── event fan-out ──────────────────────────────────────────────────────────

async function emailAllowed(userId, type) {
  return isEnabled(userId, 'email', type);
}

function sendEmail(promise, label) {
  promise.catch((error) => logger.error(`notification.${label}.email`, { message: error.message }));
}

/**
 * Notify an assignee of a new or changed assignment:
 * in-app row immediately, e-mail as a best-effort side effect.
 */
async function notifyAssignment({ task, assignee, assigner, isReassignment }) {
  if (!assignee || Number(assignee.id) === Number(assigner.id)) return;

  const verb = isReassignment ? 'reassigned to' : 'assigned to';
  const type = isReassignment ? TYPES.REASSIGNED : TYPES.ASSIGNED;

  await create({
    userId: assignee.id,
    taskId: task.id,
    message: `"${task.title}" has been ${verb} you by ${assigner.name}.`,
    type,
    entityType: 'task',
    entityId: task.id,
  });

  if (await emailAllowed(assignee.id, type)) {
    sendEmail(
      emailService.sendAssignmentEmail({
        to: assignee.email,
        assigneeName: assignee.name,
        assignerName: assigner.name,
        task,
        isReassignment,
      }),
      'assignment'
    );
  }
}

/** Notify the assignee that a task moved between columns. */
async function notifyStatusChange({ task, actor }) {
  if (!task.assigned_to || Number(task.assigned_to) === Number(actor.id)) return;

  const label = STATUS_LABELS[task.status] || task.status;
  await create({
    userId: task.assigned_to,
    taskId: task.id,
    message: `"${task.title}" moved to ${label}.`,
    type: ['completed', 'done'].includes(task.status) ? TYPES.COMPLETED : TYPES.UPDATED,
    entityType: 'task',
    entityId: task.id,
  });
}

/** Extract unique e-mail mentions from a comment body. */
function extractMentionEmails(text) {
  const found = new Set();
  let match;
  MENTION_PATTERN.lastIndex = 0;
  while ((match = MENTION_PATTERN.exec(String(text || '')))) {
    found.add(match[1].toLowerCase());
  }
  return [...found];
}

async function usersByEmails(emails) {
  if (!emails.length) return [];
  const placeholders = emails.map(() => '?').join(', ');
  return db.query(
    `SELECT id, name, email, role, is_active
       FROM users
      WHERE lower(email) IN (${placeholders})
        AND is_active = 1`,
    emails
  );
}

function canReadTask(user, task) {
  if (Number(user.id) === Number(task.assigned_to)) return true;
  if (Number(user.id) === Number(task.created_by)) return true;
  return permissionService.can(user, 'task:read:any');
}

/**
 * Notify users mentioned with `@email` in a comment. Mentions never leak a task
 * to someone who cannot already read it.
 */
async function notifyMentions({ task, actor, commentText, commentId, excludeUserIds = [] }) {
  const emails = extractMentionEmails(commentText);
  if (!emails.length) return [];

  const users = await usersByEmails(emails);
  const excluded = new Set(excludeUserIds.map(Number));
  const notified = [];

  for (const user of users) {
    if (Number(user.id) === Number(actor.id) || excluded.has(Number(user.id))) continue;
    if (!canReadTask(user, task)) continue;

    const id = await create({
      userId: user.id,
      taskId: task.id,
      message: `${actor.name} mentioned you in "${task.title}".`,
      type: TYPES.MENTION,
      entityType: 'task',
      entityId: task.id,
      dedupeKey: `mention:${commentId}:${user.id}`,
    });

    if (id) {
      notified.push(Number(user.id));
      if (await emailAllowed(user.id, TYPES.MENTION)) {
        sendEmail(
          emailService.sendMentionEmail({
            to: user.email,
            userName: user.name,
            actorName: actor.name,
            task,
            commentText,
          }),
          'mention'
        );
      }
    }
  }

  return notified;
}

/**
 * Notify assignee, creator and (for a reply) the parent author, excluding the
 * author and users who already received a mention notification.
 */
async function notifyComment({
  task,
  actor,
  commentText,
  commentId = null,
  parentAuthorId = null,
  excludeUserIds = [],
}) {
  const snippet = commentText.length > 60 ? `${commentText.slice(0, 60)}…` : commentText;
  const message = `${actor.name} commented on "${task.title}": "${snippet}"`;

  const recipients = new Set();
  if (task.assigned_to && Number(task.assigned_to) !== Number(actor.id)) {
    recipients.add(Number(task.assigned_to));
  }
  if (task.created_by && Number(task.created_by) !== Number(actor.id)) {
    recipients.add(Number(task.created_by));
  }
  if (parentAuthorId && Number(parentAuthorId) !== Number(actor.id)) {
    recipients.add(Number(parentAuthorId));
  }
  for (const excluded of excludeUserIds) recipients.delete(Number(excluded));

  for (const userId of recipients) {
    await create({
      userId,
      taskId: task.id,
      message,
      type: TYPES.COMMENT,
      entityType: 'task',
      entityId: task.id,
      dedupeKey: commentId ? `comment:${commentId}:${userId}` : null,
    });
  }

  return [...recipients];
}

/** Tell the previous assignee they were removed from a task. */
async function notifyUnassigned({ userId, task, actor }) {
  if (!userId || Number(userId) === Number(actor.id)) return;
  await create({
    userId,
    taskId: task.id,
    message: `You have been unassigned from "${task.title}".`,
    type: TYPES.UPDATED,
    entityType: 'task',
    entityId: task.id,
  });
}

/** Tell the assignee and creator that the deadline moved. */
async function notifyDeadlineChanged({ task, actor, oldDue, newDue }) {
  const recipients = new Set();
  if (task.assigned_to && Number(task.assigned_to) !== Number(actor.id)) {
    recipients.add(Number(task.assigned_to));
  }
  if (task.created_by && Number(task.created_by) !== Number(actor.id)) {
    recipients.add(Number(task.created_by));
  }

  for (const userId of recipients) {
    await create({
      userId,
      taskId: task.id,
      message: `The deadline for "${task.title}" changed from ${oldDue || 'none'} to ${newDue || 'none'}.`,
      type: TYPES.DEADLINE_CHANGED,
      entityType: 'task',
      entityId: task.id,
      dedupeKey: `deadline_changed:${task.id}:${newDue || 'none'}:${userId}`,
    });

    if (await emailAllowed(userId, TYPES.DEADLINE_CHANGED)) {
      const recipient = await db.queryOne(
        'SELECT id, name, email FROM users WHERE id = ?',
        [userId]
      );
      if (recipient) {
        sendEmail(
          emailService.sendDeadlineChangedEmail({
            to: recipient.email,
            userName: recipient.name,
            task,
            oldDue,
            newDue,
            actorName: actor.name,
          }),
          'deadline_changed'
        );
      }
    }
  }
}

/** A task was sent to an approver. */
async function notifyApprovalRequest({ task, requester, approver, note, approvalId }) {
  if (!approver || Number(approver.id) === Number(requester.id)) return;

  await create({
    userId: approver.id,
    taskId: task.id,
    message: `${requester.name} requested your approval for "${task.title}".`,
    type: TYPES.APPROVAL_REQUEST,
    entityType: 'approval',
    entityId: approvalId,
    dedupeKey: `approval_request:${approvalId}`,
  });

  if (await emailAllowed(approver.id, TYPES.APPROVAL_REQUEST)) {
    sendEmail(
      emailService.sendApprovalRequestEmail({
        to: approver.email,
        approverName: approver.name,
        requesterName: requester.name,
        task,
        note,
      }),
      'approval_request'
    );
  }
}

/** The approver accepted or rejected a request. */
async function notifyApprovalResult({ task, requester, approver, approved, note, approvalId }) {
  if (!requester) return;

  await create({
    userId: requester.id,
    taskId: task.id,
    message: `${approver.name} ${approved ? 'approved' : 'rejected'} your approval request for "${task.title}".`,
    type: TYPES.APPROVAL_RESULT,
    entityType: 'approval',
    entityId: approvalId,
    dedupeKey: `approval_result:${approvalId}`,
  });

  if (await emailAllowed(requester.id, TYPES.APPROVAL_RESULT)) {
    sendEmail(
      emailService.sendApprovalResultEmail({
        to: requester.email,
        userName: requester.name,
        task,
        approved,
        note,
        decidedByName: approver.name,
      }),
      'approval_result'
    );
  }
}

/** A project milestone completion was requested for approval (Phase 9). */
async function notifyMilestoneApprovalRequest({ milestone, project, requester, approver, note, approvalId }) {
  if (!approver || Number(approver.id) === Number(requester.id)) return;

  await create({
    userId: approver.id,
    message: `${requester.name} requested your approval for milestone "${milestone.name}" on "${project.name}".`,
    type: TYPES.APPROVAL_REQUEST,
    entityType: 'approval',
    entityId: approvalId,
    dedupeKey: `approval_request:${approvalId}`,
  });

  if (await emailAllowed(approver.id, TYPES.APPROVAL_REQUEST)) {
    sendEmail(
      emailService.sendApprovalRequestEmail({
        to: approver.email,
        approverName: approver.name,
        requesterName: requester.name,
        task: { id: `milestone-${milestone.id}`, title: `Milestone: ${milestone.name} (${project.name})` },
        note,
      }),
      'approval_request'
    );
  }
}

/** The milestone approval was decided (Phase 9). */
async function notifyMilestoneApprovalResult({ milestone, project, requester, approver, approved, note, approvalId }) {
  if (!requester) return;

  await create({
    userId: requester.id,
    message: `${approver.name} ${approved ? 'approved' : 'rejected'} the completion of milestone "${milestone.name}" on "${project.name}".`,
    type: TYPES.APPROVAL_RESULT,
    entityType: 'approval',
    entityId: approvalId,
    dedupeKey: `approval_result:${approvalId}`,
  });

  if (await emailAllowed(requester.id, TYPES.APPROVAL_RESULT)) {
    sendEmail(
      emailService.sendApprovalResultEmail({
        to: requester.email,
        userName: requester.name,
        task: { id: `milestone-${milestone.id}`, title: `Milestone: ${milestone.name} (${project.name})` },
        approved,
        note,
        decidedByName: approver.name,
      }),
      'approval_result'
    );
  }
}

/**
 * Notify project members (or an explicit recipient list) about an important
 * project update. Called only for changes worth an interruption: status,
 * manager, dates or member changes.
 */
async function notifyProjectUpdate({ project, actor, recipients, summary, emailImportant = false }) {
  const unique = new Map();
  for (const user of recipients || []) {
    if (!user || Number(user.id) === Number(actor.id)) continue;
    unique.set(Number(user.id), user);
  }

  for (const user of unique.values()) {
    await create({
      userId: user.id,
      message: `${actor.name} updated project "${project.name}": ${summary}`,
      type: TYPES.PROJECT_UPDATE,
      entityType: 'project',
      entityId: project.id,
    });

    if (emailImportant && user.email && (await emailAllowed(user.id, TYPES.PROJECT_UPDATE))) {
      sendEmail(
        emailService.sendProjectUpdateEmail({
          to: user.email,
          userName: user.name,
          project,
          summary,
          actorName: actor.name,
        }),
        'project_update'
      );
    }
  }
}

module.exports = {
  TYPES,
  CHANNELS,
  EVENT_TYPES,
  STATUS_LABELS,
  create,
  createDailyOnce,
  listForUser,
  countForUser,
  unreadCount,
  markRead,
  markAllRead,
  deleteForUser,
  getPreferences,
  updatePreferences,
  isEnabled,
  extractMentionEmails,
  notifyAssignment,
  notifyStatusChange,
  notifyComment,
  notifyMentions,
  notifyUnassigned,
  notifyDeadlineChanged,
  notifyApprovalRequest,
  notifyApprovalResult,
  notifyMilestoneApprovalRequest,
  notifyMilestoneApprovalResult,
  notifyProjectUpdate,
};
