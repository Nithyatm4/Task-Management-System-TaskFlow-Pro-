'use strict';

/** HTTP layer for the notifications module. */

const asyncHandler = require('../../utils/asyncHandler');
const { send, noContent } = require('../../utils/respond');
const pagination = require('../../utils/pagination');
const service = require('../../services/notification.service');

const list = asyncHandler(async (req, res) => {
  const page = pagination.parse(req, { defaultLimit: 20, maxLimit: 100 });
  const rows = await service.listForUser(req.user.id, page);
  const unread = await service.unreadCount(req.user.id);

  const mapped = rows.map((row) => ({
    id: Number(row.id),
    taskId: row.task_id === null ? null : Number(row.task_id),
    taskTitle: row.task_title ?? null,
    message: row.message,
    type: row.type,
    isRead: Boolean(row.is_read),
    createdAt: row.created_at,
  }));

  return send(req, res, {
    data: mapped,
    meta: { ...pagination.meta(page, rows.length + page.offset), unread },
    // Legacy: the original GET /api/notifications returned
    // { success, notifications, unread } with raw columns.
    legacy: {
      success: true,
      notifications: rows.map((row) => ({
        id: Number(row.id),
        user_id: Number(row.user_id),
        task_id: row.task_id === null ? null : Number(row.task_id),
        task_title: row.task_title ?? null,
        message: row.message,
        type: row.type,
        is_read: Number(row.is_read),
        created_at: row.created_at,
      })),
      unread,
    },
  });
});

const unreadCount = asyncHandler(async (req, res) => {
  const total = await service.unreadCount(req.user.id);
  return send(req, res, { data: { unread: total }, legacy: { unread: total } });
});

const markRead = asyncHandler(async (req, res) => {
  const changed = await service.markRead(req.user.id, req.params.id);
  return send(req, res, {
    data: { id: Number(req.params.id), isRead: true, changed },
    legacy: { success: true },
  });
});

const markAllRead = asyncHandler(async (req, res) => {
  const changed = await service.markAllRead(req.user.id);
  return send(req, res, {
    data: { updated: changed },
    legacy: { success: true, message: 'All notifications marked as read' },
  });
});

const remove = asyncHandler(async (req, res) => noContent(req, res));

/**
 * Bare-array shape used by the legacy `/api/users/notifications/all` path.
 * frontend/assets/js/layout.js does `notifs.filter(...)` on the result and
 * checks `Array.isArray`, so the wrapper object would break it.
 */
const listLegacyArray = asyncHandler(async (req, res) => {
  const rows = await service.listForUser(req.user.id, { limit: 50, offset: 0 });
  return res.status(200).json(
    rows.map((row) => ({
      id: Number(row.id),
      user_id: Number(row.user_id),
      task_id: row.task_id === null ? null : Number(row.task_id),
      task_title: row.task_title ?? null,
      message: row.message,
      type: row.type,
      is_read: Number(row.is_read),
      created_at: row.created_at,
    }))
  );
});

module.exports = { list, listLegacyArray, unreadCount, markRead, markAllRead, remove };
