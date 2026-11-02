'use strict';

/**
 * Resource-level authorisation for tasks.
 *
 * This is the layer that was entirely missing from the original build. Without
 * it, `GET /tasks/:id` and `PATCH /tasks/:id/status` let any authenticated user
 * act on any task by guessing an id (SEC-03, SEC-04).
 *
 * Rules
 * ┌───────────────┬──────────────┬──────────────┬──────────────────────────────┐
 * │ role          │ read         │ update       │ delete                       │
 * ├───────────────┼──────────────┼──────────────┼──────────────────────────────┤
 * │ admin         │ any          │ any          │ any                          │
 * │ task_manager  │ any          │ any          │ own creations                │
 * │ viewer        │ own*         │ own*         │ never                        │
 * └───────────────┴──────────────┴──────────────┴──────────────────────────────┘
 * * "own" = the user is the creator or the current assignee.
 *
 * Attachment/comment writes require read access to the parent task, so the same
 * predicate covers them.
 */

const db = require('../../config/database');
const ApiError = require('../../utils/ApiError');
const permissionService = require('../../services/permission.service');

function isOwnTask(user, task) {
  return Number(task.created_by) === Number(user.id) || Number(task.assigned_to) === Number(user.id);
}

const ACTIONS = {
  read: {
    any: (user) => permissionService.can(user, 'task:read:any'),
    own: (user, task) =>
      permissionService.can(user, 'task:read:own') && isOwnTask(user, task),
  },
  update: {
    any: (user) => permissionService.can(user, 'task:update:any'),
    own: (user, task) =>
      permissionService.can(user, 'task:update:own') && isOwnTask(user, task),
  },
  delete: {
    any: (user) => permissionService.can(user, 'task:delete'),
    own: (user, task) =>
      permissionService.can(user, 'task:delete') && Number(task.created_by) === Number(user.id),
  },
};

/**
 * Load the task named by `req.params.id` and assert the caller may act on it.
 * Attaches the row to `req.task` for the controller to reuse.
 *
 * @param {'read'|'update'|'delete'} action
 */
function requireTaskAccess(action) {
  return async function guard(req, res, next) {
    try {
      if (!req.user) throw ApiError.unauthorized();

      const taskId = Number(req.params.id);
      if (!Number.isFinite(taskId) || taskId <= 0) {
        throw ApiError.badRequest('A numeric task id is required', undefined, 'INVALID_ID');
      }

      const task = await db.queryOne('SELECT * FROM tasks WHERE id = ? LIMIT 1', [taskId]);
      if (!task) throw ApiError.notFound('Task', 'TASK_NOT_FOUND');

      const rules = ACTIONS[action];
      const allowed =
        rules && (rules.any(req.user) || rules.own(req.user, task));

      if (!allowed) {
        // 404 rather than 403 for a resource the caller may not see, so task ids
        // cannot be enumerated by probing for 403s.
        if (action === 'read') throw ApiError.notFound('Task', 'TASK_NOT_FOUND');
        throw ApiError.forbidden(
          'You do not have permission to modify this task',
          'TASK_ACCESS_DENIED'
        );
      }

      req.task = task;
      return next();
    } catch (error) {
      return next(error);
    }
  };
}

/** Pure predicate, used by the list query to build its WHERE clause. */
function visibilityFilter(user) {
  if (!user) return { clause: '1 = 0', params: [] };
  if (permissionService.can(user, 'task:read:any')) {
    return { clause: null, params: [] };
  }
  return { clause: '(t.assigned_to = ? OR t.created_by = ?)', params: [user.id, user.id] };
}

module.exports = { requireTaskAccess, visibilityFilter, isOwnTask };
