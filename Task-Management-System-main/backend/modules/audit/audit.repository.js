'use strict';

/**
 * Data access for the audit dashboard (Phase 9).
 *
 * The tamper-evident trail itself lives in `services/audit-trail.service.js`
 * (append-only writes + hash chain). This repository only reads: the audit log
 * is never modified through this module.
 */

const db = require('../../config/database');

/** Actions that represent privileged/administrative activity. */
const ADMIN_ACTIONS = [
  'user_created', 'user_updated', 'user_deactivated', 'user_role_changed',
  'password_reset_by_admin', 'register', 'login', 'logout', 'logout_all',
  'session_revoked', 'project_created', 'project_archived', 'project_restored',
  'milestone_created', 'milestone_updated', 'milestone_deleted',
  'milestone_approval_requested', 'milestone_approval_approved',
  'milestone_approval_rejected',
  'task_created', 'task_updated', 'task_deleted', 'task_assigned',
  'deadline_changed', 'task_approval_requested', 'task_approval_approved',
  'task_approval_rejected',
  'ai_recommendation_generated', 'ai_recommendation_reviewed',
  'ai_recommendation_applied',
];

const ADMIN_ACTION_PLACEHOLDERS = ADMIN_ACTIONS.map(() => '?').join(', ');

/** Entity types that may appear in the governance log. */
const ENTITY_TYPES = [
  'task', 'project', 'project_milestone', 'user', 'team', 'department',
  'timesheet', 'time_entry', 'session', 'comment', 'attachment',
  'ai_recommendation',
];

async function summary({ from, to } = {}) {
  const range = [];
  const params = [];
  if (from) { range.push('al.created_at >= ?'); params.push(`${from}T00:00:00.000Z`); }
  if (to) { range.push('al.created_at <= ?'); params.push(`${to}T23:59:59.999Z`); }
  const where = range.length ? `WHERE ${range.join(' AND ')}` : '';

  const byAction = await db.query(
    `SELECT al.action, COUNT(*) AS count
       FROM audit_logs al ${where}
      GROUP BY al.action
      ORDER BY count DESC, al.action ASC`,
    params
  );

  const byActor = await db.query(
    `SELECT u.id, u.name, u.email, u.role, COUNT(*) AS count
       FROM audit_logs al
       JOIN users u ON u.id = al.user_id ${where}
      GROUP BY al.user_id
      ORDER BY count DESC
      LIMIT 10`,
    params
  );

  const adminActions = await db.query(
    `SELECT al.action, COUNT(*) AS count
       FROM audit_logs al
      WHERE al.action IN (${ADMIN_ACTION_PLACEHOLDERS})
        ${range.length ? `AND ${range.join(' AND ')}` : ''}
      GROUP BY al.action
      ORDER BY count DESC`,
    [...ADMIN_ACTIONS, ...params]
  );

  const totalRow = await db.queryOne(
    `SELECT COUNT(*) AS total FROM audit_logs al ${where}`,
    params
  );

  return {
    total: Number(totalRow?.total || 0),
    byAction: byAction.map((row) => ({ action: row.action, count: Number(row.count) })),
    topActors: byActor.map((row) => ({
      id: Number(row.id),
      name: row.name,
      email: row.email,
      role: row.role,
      count: Number(row.count),
    })),
    adminActions: adminActions.map((row) => ({ action: row.action, count: Number(row.count) })),
  };
}

const APPROVAL_SELECT = `
  SELECT ta.id, ta.entity_type, ta.entity_id, ta.status,
         ta.request_note, ta.decision_note, ta.decided_at,
         ta.requested_by, ta.approver_id, ta.created_at, ta.updated_at,
         ru.name AS requested_by_name,
         au.name AS approver_name,
         CASE ta.entity_type
           WHEN 'task' THEN (SELECT t.title FROM tasks t WHERE t.id = ta.entity_id)
           WHEN 'project' THEN (SELECT p.name FROM projects p WHERE p.id = ta.entity_id)
           WHEN 'project_milestone' THEN
             (SELECT m.name FROM project_milestones m WHERE m.id = ta.entity_id)
           WHEN 'timesheet' THEN
             (SELECT ts.week_start || ' to ' || ts.week_end
                FROM timesheets ts WHERE ts.id = ta.entity_id)
         END AS entity_label
    FROM task_approvals ta
    JOIN users ru ON ru.id = ta.requested_by
    LEFT JOIN users au ON au.id = ta.approver_id`;

async function approvalHistory({ entityType, status, requestedBy, approverId, from, to, limit, offset } = {}) {
  const conditions = [];
  const params = [];

  if (entityType) { conditions.push('ta.entity_type = ?'); params.push(entityType); }
  if (status) { conditions.push('ta.status = ?'); params.push(status); }
  if (requestedBy) { conditions.push('ta.requested_by = ?'); params.push(requestedBy); }
  if (approverId) { conditions.push('ta.approver_id = ?'); params.push(approverId); }
  if (from) { conditions.push('ta.created_at >= ?'); params.push(`${from}T00:00:00.000Z`); }
  if (to) { conditions.push('ta.created_at <= ?'); params.push(`${to}T23:59:59.999Z`); }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

  const rows = await db.query(
    `${APPROVAL_SELECT}
      ${where}
      ORDER BY ta.created_at DESC, ta.id DESC
      LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );

  const total = await db.queryOne(
    `SELECT COUNT(*) AS total FROM task_approvals ta ${where}`,
    params
  );

  return { rows, total: Number(total?.total || 0) };
}

module.exports = { summary, approvalHistory, ADMIN_ACTIONS, ENTITY_TYPES };
