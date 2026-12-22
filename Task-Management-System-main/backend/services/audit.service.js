'use strict';

/**
 * Activity log (audit trail) writes.
 *
 * The original code built these rows inline from seven different places with
 * hand-written prose. Centralising them means the vocabulary of `action` is
 * controlled and the failure mode is uniform: an audit write never breaks the
 * business operation that triggered it.
 */

const db = require('../config/database');
const logger = require('../config/logger');

const ACTIONS = Object.freeze({
  CREATED: 'created',
  UPDATED: 'updated',
  STATUS_CHANGED: 'status_changed',
  DELETED: 'deleted',
  COMMENTED: 'commented',
  ATTACHMENT_ADDED: 'attachment_added',
  ATTACHMENT_REMOVED: 'attachment_removed',
  ASSIGNED: 'assigned',
  UNASSIGNED: 'unassigned',
  TEAM_CREATED: 'team_created',
  TEAM_MEMBER_ADDED: 'team_member_added',
  TEAM_MEMBER_REMOVED: 'team_member_removed',
  USER_UPDATED: 'user_updated',
  USER_DELETED: 'user_deleted',
  APPROVAL_REQUESTED: 'approval_requested',
  APPROVAL_APPROVED: 'approval_approved',
  APPROVAL_REJECTED: 'approval_rejected',
  TIME_ENTRY_CREATED: 'time_entry_created',
  TIME_ENTRY_UPDATED: 'time_entry_updated',
  TIME_ENTRY_DELETED: 'time_entry_deleted',
  TIMESHEET_SUBMITTED: 'timesheet_submitted',
  TIMESHEET_APPROVED: 'timesheet_approved',
  TIMESHEET_REJECTED: 'timesheet_rejected',
  MILESTONE_CREATED: 'milestone_created',
  MILESTONE_UPDATED: 'milestone_updated',
  MILESTONE_DELETED: 'milestone_deleted',
});

/**
 * Append an audit entry.
 *
 * @param {object} entry
 * @param {number} entry.userId     actor
 * @param {number|null} entry.taskId
 * @param {string} entry.action     one of ACTIONS
 * @param {string} entry.description human-readable summary
 * @param {object} [options]
 * @param {boolean} [options.strict]  propagate failure (default false)
 */
async function record(entry, options = {}) {
  const { userId, taskId = null, action, description } = entry;

  try {
    await db.execute(
      'INSERT INTO activity_logs (user_id, task_id, action, description) VALUES (?, ?, ?, ?)',
      [userId, taskId, action, description]
    );
  } catch (error) {
    logger.error('audit.write.failed', {
      message: error.message,
      action,
      taskId,
      userId,
    });
    if (options.strict) throw error;
  }
}

/**
 * @param {object} query
 * @param {number} [query.userId]
 * @param {number} [query.taskId]
 * @param {number} [query.limit]
 */
async function list({ userId, taskId, limit = 100, offset = 0 } = {}) {
  const conditions = [];
  const params = [];

  if (userId) {
    conditions.push('al.user_id = ?');
    params.push(userId);
  }
  if (taskId) {
    conditions.push('al.task_id = ?');
    params.push(taskId);
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  params.push(limit, offset);

  return db.query(
    `SELECT al.id, al.user_id, al.task_id, al.action, al.description, al.created_at,
            u.name AS user_name, u.avatar AS user_avatar,
            t.title AS task_title
       FROM activity_logs al
       JOIN users u ON al.user_id = u.id
       LEFT JOIN tasks t ON al.task_id = t.id
       ${where}
      ORDER BY al.created_at DESC, al.id DESC
      LIMIT ? OFFSET ?`,
    params
  );
}

async function count({ userId, taskId } = {}) {
  const conditions = [];
  const params = [];
  if (userId) {
    conditions.push('user_id = ?');
    params.push(userId);
  }
  if (taskId) {
    conditions.push('task_id = ?');
    params.push(taskId);
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const row = await db.queryOne(`SELECT COUNT(*) AS total FROM activity_logs ${where}`, params);
  return Number(row?.total || 0);
}

module.exports = { ACTIONS, record, list, count };
