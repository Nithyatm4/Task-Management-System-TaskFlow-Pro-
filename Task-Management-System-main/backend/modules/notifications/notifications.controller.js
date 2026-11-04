'use strict';

/** HTTP layer for the notifications module. */

const asyncHandler = require('../../utils/asyncHandler');
const ApiError = require('../../utils/ApiError');
const { send, noContent } = require('../../utils/respond');
const pagination = require('../../utils/pagination');
const service = require('../../services/notification.service');

function mapOne(row) {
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

const list = asyncHandler(async (req, res) => {
  const page = pagination.parse(req, { defaultLimit: 20, maxLimit: 100 });
  const filters = {
    ...page,
    unreadOnly: Boolean(req.query.unreadOnly),
    type: req.query.type || null,
  };
  const [rows, total, unread] = await Promise.all([
    service.listForUser(req.user.id, filters),
    service.countForUser(req.user.id, filters),
    service.unreadCount(req.user.id),
  ]);

  return send(req, res, {
    data: rows.map(mapOne),
    meta: { ...pagination.meta(page, total), unread },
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

const remove = asyncHandler(async (req, res) => {
  const removed = await service.deleteForUser(req.user.id, req.params.id);
  if (!removed) throw ApiError.notFound('Notification', 'NOTIFICATION_NOT_FOUND');
  return noContent(req, res);
});

const getPreferences = asyncHandler(async (req, res) => {
  const preferences = await service.getPreferences(req.user.id);
  return send(req, res, {
    data: { channels: service.CHANNELS, preferences },
    legacy: { success: true, preferences },
  });
});

const updatePreferences = asyncHandler(async (req, res) => {
  const preferences = await service.updatePreferences(req.user.id, req.body.preferences);
  return send(req, res, {
    data: { channels: service.CHANNELS, preferences },
    legacy: { success: true, message: 'Preferences updated', preferences },
  });
});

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

module.exports = {
  list,
  listLegacyArray,
  unreadCount,
  markRead,
  markAllRead,
  remove,
  getPreferences,
  updatePreferences,
};
