'use strict';

/**
 * Notification fan-out.
 *
 * One module owns "something happened, tell the right people". The original code
 * duplicated this between controllers and the cron job, and could not tell a
 * repeated event from a new one.
 */

const db = require('../config/database');
const logger = require('../config/logger');
const emailService = require('./email.service');

const TYPES = Object.freeze({
  DEADLINE: 'deadline',
  ASSIGNED: 'assigned',
  UPDATED: 'updated',
  COMPLETED: 'completed',
  COMMENT: 'comment',
});

const STATUS_LABELS = {
  todo: 'To Do',
  inprogress: 'In Progress',
  done: 'Done',
};

/**
 * Insert one in-app notification.
 *
 * @param {object} entry
 * @param {number} entry.userId
 * @param {number|null} entry.taskId
 * @param {string} entry.message
 * @param {string} entry.type
 */
async function create({ userId, taskId = null, message, type = TYPES.UPDATED }) {
  try {
    const { insertId } = await db.execute(
      'INSERT INTO notifications (user_id, task_id, message, type) VALUES (?, ?, ?, ?)',
      [userId, taskId, message, type]
    );
    return insertId;
  } catch (error) {
    logger.error('notification.create.failed', { message: error.message, userId, taskId, type });
    return null;
  }
}

/**
 * Insert a notification at most once per user, task and day.
 * Used by the deadline job so re-running it (or running two instances) does not
 * spam or duplicate rows.
 */
async function createDailyOnce({ userId, taskId, message, type = TYPES.DEADLINE }) {
  try {
    const existing = await db.queryOne(
      `SELECT id FROM notifications
        WHERE user_id = ? AND task_id = ? AND type = ? AND date(created_at) = date('now')
        LIMIT 1`,
      [userId, taskId, type]
    );
    if (existing) return { created: false, id: existing.id };

    const id = await create({ userId, taskId, message, type });
    return { created: Boolean(id), id };
  } catch (error) {
    logger.error('notification.daily.failed', { message: error.message, userId, taskId });
    return { created: false, id: null };
  }
}

async function listForUser(userId, { limit = 50, offset = 0 } = {}) {
  return db.query(
    `SELECT n.id, n.user_id, n.task_id, n.message, n.type, n.is_read, n.created_at,
            t.title AS task_title
       FROM notifications n
       LEFT JOIN tasks t ON n.task_id = t.id
      WHERE n.user_id = ?
      ORDER BY n.created_at DESC, n.id DESC
      LIMIT ? OFFSET ?`,
    [userId, limit, offset]
  );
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
    'UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ? AND is_read = 0',
    [notificationId, userId]
  );
  return affectedRows > 0;
}

async function markAllRead(userId) {
  const { affectedRows } = await db.execute(
    'UPDATE notifications SET is_read = 1 WHERE user_id = ? AND is_read = 0',
    [userId]
  );
  return affectedRows;
}

/**
 * Notify an assignee of a new or changed assignment:
 * in-app row immediately, e-mail as a best-effort side effect.
 */
async function notifyAssignment({ task, assignee, assigner, isReassignment }) {
  if (!assignee || assignee.id === assigner.id) return;

  const verb = isReassignment ? 'reassigned to' : 'assigned to';
  await create({
    userId: assignee.id,
    taskId: task.id,
    message: `"${task.title}" has been ${verb} you by ${assigner.name}.`,
    type: TYPES.ASSIGNED,
  });

  emailService
    .sendAssignmentEmail({
      to: assignee.email,
      assigneeName: assignee.name,
      assignerName: assigner.name,
      task,
      isReassignment,
    })
    .catch((error) => logger.error('notification.assignment.email', { message: error.message }));
}

/** Notify the assignee that a task moved between columns. */
async function notifyStatusChange({ task, actor }) {
  if (!task.assigned_to || task.assigned_to === actor.id) return;

  const label = STATUS_LABELS[task.status] || task.status;
  await create({
    userId: task.assigned_to,
    taskId: task.id,
    message: `"${task.title}" moved to ${label}.`,
    type: task.status === 'done' ? TYPES.COMPLETED : TYPES.UPDATED,
  });
}

/** Notify assignee and creator that someone commented, excluding the author. */
async function notifyComment({ task, actor, commentText }) {
  const snippet = commentText.length > 60 ? `${commentText.slice(0, 60)}…` : commentText;
  const message = `${actor.name} commented on "${task.title}": "${snippet}"`;

  const recipients = new Set();
  if (task.assigned_to && task.assigned_to !== actor.id) recipients.add(task.assigned_to);
  if (task.created_by && task.created_by !== actor.id) recipients.add(task.created_by);

  for (const userId of recipients) {
    await create({ userId, taskId: task.id, message, type: TYPES.COMMENT });
  }
}

/** Tell the previous assignee they were removed from a task. */
async function notifyUnassigned({ userId, task, actor }) {
  if (!userId || userId === actor.id) return;
  await create({
    userId,
    taskId: task.id,
    message: `You have been unassigned from "${task.title}".`,
    type: TYPES.UPDATED,
  });
}

module.exports = {
  TYPES,
  STATUS_LABELS,
  create,
  createDailyOnce,
  listForUser,
  unreadCount,
  markRead,
  markAllRead,
  notifyAssignment,
  notifyStatusChange,
  notifyComment,
  notifyUnassigned,
};
