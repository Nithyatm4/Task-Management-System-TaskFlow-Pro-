'use strict';

/** HTTP layer for the tasks module. */

const asyncHandler = require('../../utils/asyncHandler');
const { send, created } = require('../../utils/respond');
const pagination = require('../../utils/pagination');
const audit = require('../../services/audit.service');
const permissionService = require('../../services/permission.service');
const storage = require('../../services/storage.service');
const service = require('./tasks.service');

const list = asyncHandler(async (req, res) => {
  const page = pagination.parse(req, { defaultLimit: 50, maxLimit: 100 });
  const { tasks, total } = await service.listTasks(req.user, { ...req.query, ...page });

  return send(req, res, {
    data: tasks.map(service.toTask),
    meta: pagination.meta(page, total),
    // Legacy: bare array, no pagination (frontend/pages/tasks.html iterates it).
    legacy: tasks.map(service.toLegacyTask),
  });
});

const stats = asyncHandler(async (req, res) => {
  const summary = await service.getStats(req.user);
  return send(req, res, { data: summary, legacy: summary });
});

const getOne = asyncHandler(async (req, res) => {
  const { row, comments, attachments, activity } = await service.getTaskDetail(req.params.id);

  return send(req, res, {
    data: {
      ...service.toTask(row),
      comments: comments.map((comment) => ({
        id: Number(comment.id),
        userId: Number(comment.user_id),
        text: comment.comment_text,
        author: comment.author,
        authorAvatar: comment.author_avatar ?? null,
        createdAt: comment.created_at,
      })),
      attachments: attachments.map((attachment) => ({
        id: Number(attachment.id),
        fileName: attachment.file_name,
        filePath: attachment.file_path,
        fileType: attachment.file_type,
        fileSize: attachment.file_size,
        uploader: attachment.uploader,
        uploadedAt: attachment.uploaded_at,
      })),
      activity: activity.map((entry) => ({
        id: Number(entry.id),
        action: entry.action,
        description: entry.description,
        userName: entry.user_name,
        createdAt: entry.created_at,
      })),
    },
    // Legacy: raw rows, exactly as frontend/pages/task-detail.html reads them.
    legacy: {
      ...service.toLegacyTask(row),
      comments,
      attachments,
      activity_logs: activity,
    },
  });
});

const create = asyncHandler(async (req, res) => {
  const row = await service.createTask(req.body, req.user);

  return created(req, res, {
    data: service.toTask(row),
    legacy: { message: 'Task created', taskId: Number(row.id) },
  });
});

const update = asyncHandler(async (req, res) => {
  const row = await service.updateTask(req.params.id, req.body, req.user);

  return send(req, res, {
    data: service.toTask(row),
    legacy: { message: 'Task updated' },
  });
});

const updateStatus = asyncHandler(async (req, res) => {
  const result = await service.changeStatus(req.params.id, req.body.status, req.user);

  return send(req, res, {
    data: { changed: result.changed, task: service.toTask(result.task) },
    legacy: { message: 'Status updated' },
  });
});

const remove = asyncHandler(async (req, res) => {
  const result = await service.deleteTask(req.params.id, req.user);

  return send(req, res, {
    data: result,
    legacy: { message: 'Task deleted' },
  });
});

const addComment = asyncHandler(async (req, res) => {
  const result = await service.addComment(req.params.id, req.body.comment_text, req.user);

  return created(req, res, {
    data: result,
    legacy: { message: 'Comment added' },
  });
});

const uploadAttachment = asyncHandler(async (req, res) => {
  const attachment = await service.addAttachment(req.params.id, req.savedFile, req.user);

  return created(req, res, {
    data: attachment,
    // Legacy: the multer file descriptor the original controller echoed back.
    legacy: {
      message: 'File uploaded',
      file: {
        originalname: attachment.fileName,
        path: attachment.filePath,
        mimetype: attachment.fileType,
        size: attachment.fileSize,
      },
    },
  });
});

const deleteAttachment = asyncHandler(async (req, res) => {
  const result = await service.deleteAttachment(req.params.id, req.params.attachmentId, req.user);

  // The DB row is already gone; unlinking the blob is best-effort.
  storage.remove(result.storagePath).catch(() => {});

  return send(req, res, {
    data: { id: result.id, deleted: true },
    legacy: { message: 'Attachment deleted' },
  });
});

/**
 * Activity feed. Viewers see only their own entries; managers and admins see
 * everything. Preserves the original `/api/tasks/logs` contract (bare array).
 */
const activityLogs = asyncHandler(async (req, res) => {
  const page = pagination.parse(req, { defaultLimit: 100, maxLimit: 100 });
  const userScoped = !permissionService.can(req.user, 'activity:read:any');

  const [logs, total] = await Promise.all([
    audit.list({
      userId: userScoped ? req.user.id : req.query.userId,
      taskId: req.query.taskId,
      limit: page.limit,
      offset: page.offset,
    }),
    audit.count({
      userId: userScoped ? req.user.id : req.query.userId,
      taskId: req.query.taskId,
    }),
  ]);

  return send(req, res, {
    data: logs.map((log) => ({
      id: Number(log.id),
      action: log.action,
      description: log.description,
      taskId: log.task_id === null ? null : Number(log.task_id),
      taskTitle: log.task_title ?? null,
      userId: Number(log.user_id),
      userName: log.user_name,
      userAvatar: log.user_avatar ?? null,
      createdAt: log.created_at,
    })),
    meta: pagination.meta(page, total),
    // Legacy: raw rows (`al.*` + user_name + task_title).
    legacy: logs,
  });
});

module.exports = {
  list,
  stats,
  getOne,
  create,
  update,
  updateStatus,
  remove,
  addComment,
  uploadAttachment,
  deleteAttachment,
  activityLogs,
};
