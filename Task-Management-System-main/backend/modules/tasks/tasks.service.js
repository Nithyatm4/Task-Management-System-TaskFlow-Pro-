'use strict';

/**
 * Task business logic.
 *
 * Everything that is not HTTP and not SQL lives here: assignment side effects,
 * audit entries, notification fan-out and the mapping from rows to API shapes.
 */

const ApiError = require('../../utils/ApiError');
const db = require('../../config/database');
const logger = require('../../config/logger');
const audit = require('../../services/audit.service');
const notifications = require('../../services/notification.service');
const usersRepository = require('../users/users.repository');
const repository = require('./tasks.repository');
const { visibilityFilter } = require('./tasks.policy');

// ── serialisation ───────────────────────────────────────────────────────────

function toTask(row) {
  return {
    id: Number(row.id),
    title: row.title,
    description: row.description ?? null,
    priority: row.priority,
    status: row.status,
    dueDate: row.due_date ?? null,
    createdBy: Number(row.created_by),
    assignedTo: row.assigned_to === null ? null : Number(row.assigned_to),
    teamId: row.team_id === null ? null : Number(row.team_id),
    projectId: row.project_id === null ? null : Number(row.project_id),
    tags: row.tags ? row.tags.split(',').map((tag) => tag.trim()).filter(Boolean) : [],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    creatorName: row.creator_name ?? null,
    assigneeName: row.assignee_name ?? null,
    assigneeAvatar: row.assignee_avatar ?? null,
    teamName: row.team_name ?? null,
    projectName: row.project_name ?? null,
    counts: {
      attachments: Number(row.attachment_count || 0),
      comments: Number(row.comment_count || 0),
    },
  };
}

/** Column-for-column shape returned by the original task endpoints. */
function toLegacyTask(row) {
  return {
    id: Number(row.id),
    title: row.title,
    description: row.description ?? null,
    priority: row.priority,
    status: row.status,
    due_date: row.due_date ?? null,
    created_by: Number(row.created_by),
    assigned_to: row.assigned_to === null ? null : Number(row.assigned_to),
    team_id: row.team_id === null ? null : Number(row.team_id),
    project_id: row.project_id === null ? null : Number(row.project_id),
    tags: row.tags ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    creator_name: row.creator_name ?? null,
    assignee_name: row.assignee_name ?? null,
    team_name: row.team_name ?? null,
    project_name: row.project_name ?? null,
    attachment_count: Number(row.attachment_count || 0),
    comment_count: Number(row.comment_count || 0),
  };
}

// ── queries ─────────────────────────────────────────────────────────────────

async function listTasks(user, query) {
  const visibility = visibilityFilter(user);
  const { rows, total } = await repository.list({
    visibilityClause: visibility.clause,
    visibilityParams: visibility.params,
    status: query.status,
    priority: query.priority,
    assignedTo: query.assigned_to,
    teamId: query.team_id,
    projectId: query.project_id,
    search: query.search,
    overdue: query.overdue === true,
    limit: query.limit,
    offset: query.offset,
    sort: query.sort,
    order: query.order,
  });

  return { tasks: rows, total };
}

async function getStats(user) {
  const visibility = visibilityFilter(user);
  return repository.stats({
    visibilityClause: visibility.clause,
    visibilityParams: visibility.params,
  });
}

/** Task detail: the row plus its comments, attachments and activity. */
async function getTaskDetail(taskId) {
  const row = await repository.findById(taskId);
  if (!row) throw ApiError.notFound('Task', 'TASK_NOT_FOUND');

  const [comments, attachments, activity] = await Promise.all([
    repository.listComments(taskId),
    repository.listAttachments(taskId),
    audit.list({ taskId, limit: 50 }),
  ]);

  return { row, comments, attachments, activity };
}

// ── commands ────────────────────────────────────────────────────────────────

async function createTask(input, actor) {
  await assertAssigneeExists(input.assigned_to);
  await assertTeamExists(input.team_id);
  await assertProjectExists(input.project_id);

  const taskId = await repository.create({ ...input, created_by: actor.id });

  await audit.record({
    userId: actor.id,
    taskId,
    action: audit.ACTIONS.CREATED,
    description: `Task "${input.title}" was created`,
  });

  if (input.assigned_to && input.assigned_to !== actor.id) {
    const assignee = await usersRepository.findById(input.assigned_to);
    await notifications.notifyAssignment({
      task: { id: taskId, title: input.title, priority: input.priority, due_date: input.due_date },
      assignee,
      assigner: actor,
      isReassignment: false,
    });
  }

  logger.info('task.created', { taskId, by: actor.id, assignedTo: input.assigned_to ?? null });
  return repository.findById(taskId);
}

async function updateTask(taskId, changes, actor) {
  const before = await repository.findRaw(taskId);
  if (!before) throw ApiError.notFound('Task', 'TASK_NOT_FOUND');

  if (changes.assigned_to !== undefined) await assertAssigneeExists(changes.assigned_to);
  if (changes.team_id !== undefined) await assertTeamExists(changes.team_id);
  if (changes.project_id !== undefined) await assertProjectExists(changes.project_id);

  const statusChanged = changes.status !== undefined && changes.status !== before.status;
  const assigneeChanged =
    changes.assigned_to !== undefined && Number(changes.assigned_to) !== Number(before.assigned_to ?? 0);

  await repository.update(taskId, changes);

  const updated = await repository.findRaw(taskId);

  const described = Object.keys(changes).join(', ');
  await audit.record({
    userId: actor.id,
    taskId,
    action: audit.ACTIONS.UPDATED,
    description: `Task "${updated.title}" was updated (${described})`,
  });

  if (statusChanged) {
    await audit.record({
      userId: actor.id,
      taskId,
      action: audit.ACTIONS.STATUS_CHANGED,
      description: `Status changed from "${before.status}" to "${updated.status}"`,
    });
    await notifications.notifyStatusChange({ task: updated, actor });
  }

  if (assigneeChanged && updated.assigned_to && updated.assigned_to !== actor.id) {
    const assignee = await usersRepository.findById(updated.assigned_to);
    await notifications.notifyAssignment({
      task: updated,
      assignee,
      assigner: actor,
      isReassignment: Boolean(before.assigned_to),
    });
  }

  if (assigneeChanged && before.assigned_to && Number(before.assigned_to) !== Number(updated.assigned_to)) {
    await notifications.notifyUnassigned({
      userId: Number(before.assigned_to),
      task: updated,
      actor,
    });
  }

  return repository.findById(taskId);
}

async function changeStatus(taskId, status, actor) {
  const before = await repository.findRaw(taskId);
  if (!before) throw ApiError.notFound('Task', 'TASK_NOT_FOUND');

  if (before.status === status) {
    return { changed: false, task: await repository.findById(taskId) };
  }

  await repository.updateStatus(taskId, status);
  const updated = await repository.findRaw(taskId);

  await audit.record({
    userId: actor.id,
    taskId,
    action: audit.ACTIONS.STATUS_CHANGED,
    description: `Status changed from "${before.status}" to "${status}"`,
  });

  await notifications.notifyStatusChange({ task: updated, actor });

  return { changed: true, task: await repository.findById(taskId) };
}

async function deleteTask(taskId, actor) {
  const existing = await repository.findRaw(taskId);
  if (!existing) throw ApiError.notFound('Task', 'TASK_NOT_FOUND');

  await repository.remove(taskId);

  await audit.record({
    userId: actor.id,
    taskId: null,
    action: audit.ACTIONS.DELETED,
    description: `Task "${existing.title}" was deleted`,
  });

  return { id: taskId, deleted: true };
}

async function addComment(taskId, text, actor) {
  const task = await repository.findRaw(taskId);
  if (!task) throw ApiError.notFound('Task', 'TASK_NOT_FOUND');

  const commentId = await repository.addComment({ taskId, userId: actor.id, text });

  await audit.record({
    userId: actor.id,
    taskId,
    action: audit.ACTIONS.COMMENTED,
    description: `Comment added by ${actor.name}`,
  });

  await notifications.notifyComment({ task, actor, commentText: text });

  return { id: commentId, taskId };
}

async function addAttachment(taskId, savedFile, actor) {
  const task = await repository.findRaw(taskId);
  if (!task) throw ApiError.notFound('Task', 'TASK_NOT_FOUND');

  const attachmentId = await repository.addAttachment({
    taskId,
    uploadedBy: actor.id,
    fileName: savedFile.displayName,
    filePath: savedFile.relativePath,
    fileType: savedFile.mimeType,
    fileSize: savedFile.size,
  });

  await audit.record({
    userId: actor.id,
    taskId,
    action: audit.ACTIONS.ATTACHMENT_ADDED,
    description: `File "${savedFile.displayName}" attached`,
  });

  return {
    id: attachmentId,
    fileName: savedFile.displayName,
    filePath: savedFile.relativePath,
    fileType: savedFile.mimeType,
    fileSize: savedFile.size,
  };
}

async function deleteAttachment(taskId, attachmentId, actor) {
  const attachment = await repository.findAttachment(taskId, attachmentId);
  if (!attachment) throw ApiError.notFound('Attachment', 'ATTACHMENT_NOT_FOUND');

  await repository.removeAttachment(attachmentId);

  await audit.record({
    userId: actor.id,
    taskId,
    action: audit.ACTIONS.ATTACHMENT_REMOVED,
    description: `File "${attachment.file_name}" removed`,
  });

  return { id: attachmentId, deleted: true, storagePath: attachment.file_path };
}

// ── guards ──────────────────────────────────────────────────────────────────

async function assertAssigneeExists(assignedTo) {
  if (assignedTo === undefined || assignedTo === null) return;

  const user = await usersRepository.findById(assignedTo);
  if (!user) {
    throw ApiError.badRequest('The assignee does not exist', undefined, 'INVALID_ASSIGNEE');
  }
  if (!Number(user.is_active)) {
    throw ApiError.badRequest('The assignee is deactivated', undefined, 'INACTIVE_ASSIGNEE');
  }
}

async function assertTeamExists(teamId) {
  if (teamId === undefined || teamId === null) return;

  if (!(await repository.teamExists(teamId))) {
    throw ApiError.badRequest('The selected team does not exist', undefined, 'INVALID_TEAM');
  }
}

async function assertProjectExists(projectId) {
  if (projectId === undefined || projectId === null) return;

  const row = await db.queryOne('SELECT id, archived_at FROM projects WHERE id = ? LIMIT 1', [projectId]);
  if (!row) {
    throw ApiError.badRequest('The selected project does not exist', undefined, 'INVALID_PROJECT');
  }
  if (row.archived_at) {
    throw ApiError.badRequest('That project is archived', undefined, 'PROJECT_ARCHIVED');
  }
}

module.exports = {
  toTask,
  toLegacyTask,
  listTasks,
  getStats,
  getTaskDetail,
  createTask,
  updateTask,
  changeStatus,
  deleteTask,
  addComment,
  addAttachment,
  deleteAttachment,
};
