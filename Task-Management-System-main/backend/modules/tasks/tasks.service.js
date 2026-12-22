'use strict';

/**
 * Task business logic.
 *
 * Everything that is not HTTP and not SQL lives here: lifecycle transitions,
 * subtask/dependency rules, recurring-task generation, template application,
 * assignment side effects, audit entries, notification fan-out and the mapping
 * from rows to API shapes.
 *
 * Phase 5 additions are additive: every pre-Phase-5 endpoint keeps its shape
 * and its legacy alias (`done` is normalised to `completed` on input).
 */

const ApiError = require('../../utils/ApiError');
const db = require('../../config/database');
const logger = require('../../config/logger');
const audit = require('../../services/audit.service');
const auditTrail = require('../../services/audit-trail.service');
const notifications = require('../../services/notification.service');
const realtime = require('../../services/realtime.service');
const permissionService = require('../../services/permission.service');
const usersRepository = require('../users/users.repository');
const repository = require('./tasks.repository');
const { visibilityFilter } = require('./tasks.policy');
const { STATUS_TRANSITIONS } = require('./tasks.validation');

const COMPLETE_STATUSES = ['completed', 'done'];
const INACTIVE_STATUSES = ['completed', 'done', 'cancelled'];

const normalizeStatus = (status) => (status === 'done' ? 'completed' : status);

// ── serialisation ───────────────────────────────────────────────────────────

/** Subtask completion ratio, or 0/100 for a leaf task. Documented in API.md. */
function taskProgress(row) {
  const total = Number(row.subtask_total || 0);
  const done = Number(row.subtask_done || 0);
  if (total > 0) return Math.round((done / total) * 100);
  return COMPLETE_STATUSES.includes(row.status) ? 100 : 0;
}

function toTask(row) {
  return {
    id: Number(row.id),
    title: row.title,
    description: row.description ?? null,
    priority: row.priority,
    status: row.status,
    dueDate: row.due_date ?? null,
    startDate: row.start_date ?? null,
    estimatedHours: row.estimated_hours === null || row.estimated_hours === undefined
      ? null
      : Number(row.estimated_hours),
    parentTaskId: row.parent_task_id === null ? null : Number(row.parent_task_id),
    parentTitle: row.parent_title ?? null,
    recurrenceRule: row.recurrence_rule ?? null,
    templateId: row.template_id === null || row.template_id === undefined ? null : Number(row.template_id),
    completedAt: row.completed_at ?? null,
    archivedAt: row.archived_at ?? null,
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
    progress: taskProgress(row),
    subtasks: {
      total: Number(row.subtask_total || 0),
      completed: Number(row.subtask_done || 0),
    },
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
    start_date: row.start_date ?? null,
    estimated_hours: row.estimated_hours ?? null,
    parent_task_id: row.parent_task_id === null ? null : Number(row.parent_task_id),
    recurrence_rule: row.recurrence_rule ?? null,
    completed_at: row.completed_at ?? null,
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
    progress: taskProgress(row),
    subtask_total: Number(row.subtask_total || 0),
    subtask_done: Number(row.subtask_done || 0),
    attachment_count: Number(row.attachment_count || 0),
    comment_count: Number(row.comment_count || 0),
  };
}

function toApproval(row) {
  return {
    id: Number(row.id),
    entityType: row.entity_type,
    entityId: Number(row.entity_id),
    requestedBy: Number(row.requested_by),
    requestedByName: row.requested_by_name ?? null,
    approverId: row.approver_id === null ? null : Number(row.approver_id),
    approverName: row.approver_name ?? null,
    status: row.status,
    requestNote: row.request_note ?? null,
    decisionNote: row.decision_note ?? null,
    decidedAt: row.decided_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toDependency(row) {
  return {
    id: Number(row.id),
    taskId: Number(row.task_id),
    dependsOnTaskId: Number(row.depends_on_task_id),
    dependencyType: row.dependency_type,
    isMandatory: Boolean(row.is_mandatory),
    lagDays: Number(row.lag_days || 0),
    waived: Boolean(row.waived_at),
    waivedAt: row.waived_at ?? null,
    waiverReason: row.waiver_reason ?? null,
    dependsOnTitle: row.depends_on_title ?? null,
    dependsOnStatus: row.depends_on_status ?? null,
    dependsOnDueDate: row.depends_on_due_date ?? null,
    createdAt: row.created_at ?? null,
  };
}

function toDependent(row) {
  return {
    id: Number(row.id),
    taskId: Number(row.task_id),
    dependsOnTaskId: Number(row.depends_on_task_id),
    dependencyType: row.dependency_type,
    isMandatory: Boolean(row.is_mandatory),
    lagDays: Number(row.lag_days || 0),
    waived: Boolean(row.waived_at),
    taskTitle: row.task_title ?? null,
    taskStatus: row.task_status ?? null,
  };
}

function toTemplate(row) {
  return {
    id: Number(row.id),
    name: row.name,
    description: row.description ?? null,
    defaultPriority: row.default_priority,
    defaultEstimatedHours: row.default_estimated_hours === null ? null : Number(row.default_estimated_hours),
    isActive: Boolean(row.is_active),
    createdBy: Number(row.created_by),
    creatorName: row.creator_name ?? null,
    itemCount: Number(row.item_count || 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toTemplateItem(row) {
  return {
    id: Number(row.id),
    templateId: Number(row.template_id),
    title: row.title,
    description: row.description ?? null,
    priority: row.priority,
    estimatedHours: row.estimated_hours === null ? null : Number(row.estimated_hours),
    offsetDays: Number(row.offset_days || 0),
    position: Number(row.position || 0),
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
    parentId: query.parent_id,
    templateId: query.template_id,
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

/** Task detail: the row plus its comments, attachments, activity, subtasks and dependencies. */
async function getTaskDetail(taskId) {
  const row = await repository.findById(taskId);
  if (!row) throw ApiError.notFound('Task', 'TASK_NOT_FOUND');

  const [comments, attachments, activity, subtasks, dependencies, dependents, approvals] =
    await Promise.all([
      repository.listComments(taskId),
      repository.listAttachments(taskId),
      audit.list({ taskId, limit: 50 }),
      repository.listSubtasks(taskId),
      repository.listDependencies(taskId),
      repository.listDependents(taskId),
      repository.listApprovals(taskId),
    ]);

  return { row, comments, attachments, activity, subtasks, dependencies, dependents, approvals };
}

async function getSubtasks(taskId) {
  const task = await repository.findRaw(taskId);
  if (!task) throw ApiError.notFound('Task', 'TASK_NOT_FOUND');

  const rows = await repository.listSubtasks(taskId);
  const total = rows.length;
  const completed = rows.filter((row) => COMPLETE_STATUSES.includes(row.status)).length;

  return {
    subtasks: rows.map(toTask),
    progress: {
      total,
      completed,
      percent: total ? Math.round((completed / total) * 100) : 0,
    },
  };
}

async function getDependencies(taskId) {
  const task = await repository.findRaw(taskId);
  if (!task) throw ApiError.notFound('Task', 'TASK_NOT_FOUND');

  const [dependencies, dependents] = await Promise.all([
    repository.listDependencies(taskId),
    repository.listDependents(taskId),
  ]);

  return {
    dependencies: dependencies.map(toDependency),
    dependents: dependents.map(toDependent),
  };
}

async function listTemplates(query = {}) {
  const rows = await repository.listTemplates({ includeInactive: query.includeInactive === true });
  return rows.map(toTemplate);
}

async function getTemplate(templateId) {
  const template = await repository.findTemplate(templateId);
  if (!template) throw ApiError.notFound('Task template', 'TEMPLATE_NOT_FOUND');

  const items = await repository.listTemplateItems(templateId);
  return { ...toTemplate(template), items: items.map(toTemplateItem) };
}

// ── lifecycle ───────────────────────────────────────────────────────────────

/** Reject a status move that the workflow does not allow. */
function assertTransition(fromStatus, toStatus) {
  const from = normalizeStatus(fromStatus);
  const to = normalizeStatus(toStatus);
  const allowed = STATUS_TRANSITIONS[from] || [];
  if (!allowed.includes(to)) {
    throw ApiError.badRequest(
      `A task cannot move from "${from}" to "${to}"`,
      { from, to, allowed },
      'INVALID_TRANSITION'
    );
  }
}

function assertCanOverrideDependencies(actor) {
  if (!permissionService.can(actor, 'task:approve')) {
    throw ApiError.forbidden(
      'Completing a task with unfinished dependencies requires override permission',
      'OVERRIDE_NOT_ALLOWED'
    );
  }
}

/**
 * Apply one status move: transition guard, dependency completion guard,
 * completed_at bookkeeping, audit/notification and recurring-instance creation.
 */
async function applyStatusChange(taskId, requestedStatus, actor, options = {}) {
  const before = await repository.findRaw(taskId);
  if (!before) throw ApiError.notFound('Task', 'TASK_NOT_FOUND');

  const toStatus = normalizeStatus(requestedStatus);
  const fromStatus = normalizeStatus(before.status);

  if (fromStatus === toStatus) {
    return { changed: false, task: await repository.findById(taskId), status: toStatus };
  }

  assertTransition(fromStatus, toStatus);

  let overridden = [];
  if (toStatus === 'completed') {
    const blocking = await repository.unfinishedDependencies(taskId);
    if (blocking.length) {
      if (!options.overrideReason) {
        throw ApiError.badRequest(
          `Cannot complete this task: ${blocking.length} mandatory dependency(ies) are unfinished`,
          {
            blocking: blocking.map((row) => ({
              id: Number(row.id),
              dependsOnTaskId: Number(row.depends_on_task_id),
              title: row.title,
              status: row.status,
            })),
          },
          'BLOCKED_BY_DEPENDENCIES'
        );
      }
      assertCanOverrideDependencies(actor);
      for (const dependency of blocking) {
        await repository.waiveDependency(dependency.id, {
          waivedBy: actor.id,
          reason: options.overrideReason,
        });
      }
      overridden = blocking;
    }
  }

  await repository.updateStatus(taskId, toStatus);
  const updated = await repository.findRaw(taskId);

  await audit.record({
    userId: actor.id,
    taskId,
    action: audit.ACTIONS.STATUS_CHANGED,
    description:
      `Status changed from "${before.status}" to "${toStatus}"` +
      (overridden.length ? ` (dependency override: ${options.overrideReason})` : ''),
  });

  await notifications.notifyStatusChange({ task: updated, actor });
  realtime.emitTask(updated, 'task:updated', {
    action: 'status_changed',
    status: toStatus,
    actorId: actor.id,
  });

  await auditTrail.record({
    actorId: Number(actor.id),
    action: 'task_status_changed',
    entityType: 'task',
    entityId: Number(taskId),
    oldValues: { status: fromStatus },
    newValues: { status: toStatus },
    req: options.req,
  });

  if (overridden.length) {
    await audit.record({
      userId: actor.id,
      taskId,
      action: audit.ACTIONS.UPDATED,
      description: `Dependency override recorded for ${overridden.length} dependency(ies): ${options.overrideReason}`,
    });
  }

  if (toStatus === 'completed' && before.recurrence_rule) {
    await spawnNextOccurrence(before, actor);
  }

  return {
    changed: true,
    task: await repository.findById(taskId),
    status: toStatus,
    overriddenDependencies: overridden.map((row) => Number(row.depends_on_task_id)),
  };
}

// ── commands ────────────────────────────────────────────────────────────────

async function createTask(input, actor, req) {
  await assertAssigneeExists(input.assigned_to);
  await assertTeamExists(input.team_id);
  await assertProjectExists(input.project_id);

  const fields = { ...input, status: normalizeStatus(input.status || 'todo') };

  if (input.parent_task_id !== undefined && input.parent_task_id !== null) {
    const parent = await assertParentTask(input.parent_task_id, input.project_id);
    // Subtasks live where the parent lives; this also keeps project progress
    // consistent (the parent's project counts the subtask once).
    fields.project_id = parent.project_id ?? null;
    fields.team_id = fields.team_id ?? parent.team_id ?? null;
  }

  const taskId = await repository.create({ ...fields, created_by: actor.id });

  await audit.record({
    userId: actor.id,
    taskId,
    action: audit.ACTIONS.CREATED,
    description: fields.parent_task_id
      ? `Subtask "${fields.title}" was created`
      : `Task "${fields.title}" was created`,
  });

  await auditTrail.record({
    actorId: Number(actor.id),
    action: 'task_created',
    entityType: 'task',
    entityId: Number(taskId),
    newValues: {
      title: fields.title,
      status: fields.status,
      priority: fields.priority ?? null,
      assignedTo: fields.assigned_to ?? null,
      projectId: fields.project_id ?? null,
      teamId: fields.team_id ?? null,
      dueDate: fields.due_date ?? null,
      parentTaskId: fields.parent_task_id ?? null,
    },
    req,
  });

  if (fields.assigned_to && fields.assigned_to !== actor.id) {
    const assignee = await usersRepository.findById(fields.assigned_to);
    await notifications.notifyAssignment({
      task: { id: taskId, title: fields.title, priority: fields.priority, due_date: fields.due_date },
      assignee,
      assigner: actor,
      isReassignment: false,
    });
  }

  logger.info('task.created', {
    taskId,
    by: actor.id,
    assignedTo: fields.assigned_to ?? null,
    parentTaskId: fields.parent_task_id ?? null,
  });

  const created = await repository.findById(taskId);
  realtime.emitTask(created, 'task:created', { action: 'created', actorId: actor.id });
  return created;
}

async function updateTask(taskId, changes, actor, req) {
  const before = await repository.findRaw(taskId);
  if (!before) throw ApiError.notFound('Task', 'TASK_NOT_FOUND');

  const patch = { ...changes };
  let requestedStatus;
  if (patch.status !== undefined) {
    requestedStatus = normalizeStatus(patch.status);
    delete patch.status;
  }

  if (patch.assigned_to !== undefined) await assertAssigneeExists(patch.assigned_to);
  if (patch.team_id !== undefined) await assertTeamExists(patch.team_id);
  if (patch.project_id !== undefined) await assertProjectExists(patch.project_id);

  // Cross-field date order against the stored counterpart.
  if (patch.start_date !== undefined || patch.due_date !== undefined) {
    const startDate = patch.start_date !== undefined ? patch.start_date : before.start_date;
    const dueDate = patch.due_date !== undefined ? patch.due_date : before.due_date;
    if (startDate && dueDate && dueDate < startDate) {
      throw ApiError.badRequest(
        'The due date cannot precede the start date',
        undefined,
        'BAD_DATE_RANGE'
      );
    }
  }

  const assigneeChanged =
    patch.assigned_to !== undefined && Number(patch.assigned_to) !== Number(before.assigned_to ?? 0);

  if (Object.keys(patch).length) {
    await repository.update(taskId, patch);
  }

  let statusResult = null;
  if (requestedStatus !== undefined) {
    statusResult = await applyStatusChange(taskId, requestedStatus, actor, { req });
  }

  const updated = await repository.findRaw(taskId);

  if (Object.keys(patch).length) {
    await audit.record({
      userId: actor.id,
      taskId,
      action: audit.ACTIONS.UPDATED,
      description: `Task "${updated.title}" was updated (${Object.keys(patch).join(', ')})`,
    });

    const oldValues = {};
    const newValues = {};
    for (const key of Object.keys(patch)) {
      oldValues[key] = before[key] ?? null;
      newValues[key] = updated[key] ?? null;
    }
    await auditTrail.record({
      actorId: Number(actor.id),
      action: 'task_updated',
      entityType: 'task',
      entityId: Number(taskId),
      oldValues,
      newValues,
      req,
    });
  }

  if (assigneeChanged) {
    await auditTrail.record({
      actorId: Number(actor.id),
      action: 'task_assigned',
      entityType: 'task',
      entityId: Number(taskId),
      oldValues: { assignedTo: before.assigned_to ?? null },
      newValues: { assignedTo: updated.assigned_to ?? null },
      req,
    });
  }

  if (
    patch.due_date !== undefined &&
    String(before.due_date ?? '') !== String(updated.due_date ?? '')
  ) {
    await auditTrail.record({
      actorId: Number(actor.id),
      action: 'deadline_changed',
      entityType: 'task',
      entityId: Number(taskId),
      oldValues: { dueDate: before.due_date ?? null },
      newValues: { dueDate: updated.due_date ?? null },
      req,
    });
  }

  if (assigneeChanged && updated.assigned_to && Number(updated.assigned_to) !== Number(actor.id)) {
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

  if (
    patch.due_date !== undefined &&
    String(before.due_date ?? '') !== String(updated.due_date ?? '')
  ) {
    await notifications.notifyDeadlineChanged({
      task: updated,
      actor,
      oldDue: before.due_date,
      newDue: updated.due_date,
    });
  }

  realtime.emitTask(updated, 'task:updated', { action: 'updated', actorId: actor.id });
  return repository.findById(taskId);
}

async function changeStatus(taskId, status, actor, overrideReason, req) {
  const result = await applyStatusChange(taskId, status, actor, { overrideReason, req });
  return {
    changed: result.changed,
    task: result.task,
    overriddenDependencies: result.overriddenDependencies || [],
  };
}

async function deleteTask(taskId, actor, req) {
  const existing = await repository.findRaw(taskId);
  if (!existing) throw ApiError.notFound('Task', 'TASK_NOT_FOUND');

  await repository.remove(taskId);

  await audit.record({
    userId: actor.id,
    taskId: null,
    action: audit.ACTIONS.DELETED,
    description: `Task "${existing.title}" was deleted`,
  });

  await auditTrail.record({
    actorId: Number(actor.id),
    action: 'task_deleted',
    entityType: 'task',
    entityId: Number(taskId),
    oldValues: {
      title: existing.title,
      status: existing.status,
      priority: existing.priority,
      assignedTo: existing.assigned_to ?? null,
      projectId: existing.project_id ?? null,
    },
    req,
  });

  realtime.emitTask(existing, 'task:deleted', { action: 'deleted', actorId: actor.id });
  return { id: taskId, deleted: true };
}

async function addComment(taskId, text, actor, parentCommentId = null) {
  const task = await repository.findRaw(taskId);
  if (!task) throw ApiError.notFound('Task', 'TASK_NOT_FOUND');

  let parent = null;
  if (parentCommentId !== null && parentCommentId !== undefined) {
    parent = await repository.findComment(parentCommentId);
    if (!parent || Number(parent.task_id) !== Number(taskId)) {
      throw ApiError.notFound('Comment', 'COMMENT_NOT_FOUND');
    }
    if (parent.parent_comment_id) {
      throw ApiError.badRequest(
        'Replies are limited to one level',
        undefined,
        'REPLY_DEPTH_EXCEEDED'
      );
    }
  }

  const commentId = await repository.addComment({
    taskId,
    userId: actor.id,
    text,
    parentCommentId: parent ? parent.id : null,
  });

  await audit.record({
    userId: actor.id,
    taskId,
    action: audit.ACTIONS.COMMENTED,
    description: parent
      ? `Reply added by ${actor.name}`
      : `Comment added by ${actor.name}`,
  });

  const mentioned = await notifications.notifyMentions({
    task,
    actor,
    commentText: text,
    commentId,
  });

  await notifications.notifyComment({
    task,
    actor,
    commentText: text,
    commentId,
    parentAuthorId: parent ? Number(parent.user_id) : null,
    excludeUserIds: mentioned,
  });

  realtime.emitTask(task, 'comment:new', {
    action: 'comment',
    commentId,
    parentCommentId: parent ? Number(parent.id) : null,
    actorId: actor.id,
  });

  return {
    id: commentId,
    taskId,
    parentCommentId: parent ? Number(parent.id) : null,
  };
}

async function resolveApprover(task, requestedBy, approverId) {
  let candidate = null;

  if (approverId !== null && approverId !== undefined) {
    candidate = await usersRepository.findById(approverId);
  } else if (task.project_id) {
    const project = await db.queryOne(
      'SELECT manager_id FROM projects WHERE id = ? LIMIT 1',
      [task.project_id]
    );
    if (project && project.manager_id) {
      candidate = await usersRepository.findById(project.manager_id);
    }
  }

  if (!candidate && task.created_by) {
    candidate = await usersRepository.findById(task.created_by);
  }

  if (!candidate) {
    candidate = await db.queryOne(
      `SELECT id, name, email, role, is_active
         FROM users
        WHERE is_active = 1
          AND role IN ('system_admin', 'admin')
          AND id <> ?
        ORDER BY id ASC
        LIMIT 1`,
      [requestedBy.id]
    );
  }

  if (!candidate || !Number(candidate.is_active)) {
    throw ApiError.badRequest(
      'No active approver is available; provide approver_id',
      undefined,
      'APPROVER_REQUIRED'
    );
  }

  if (Number(candidate.id) === Number(requestedBy.id)) {
    throw ApiError.badRequest(
      'You cannot request approval from yourself',
      undefined,
      'SELF_APPROVAL_NOT_ALLOWED'
    );
  }

  if (!(await permissionService.check(candidate, 'task:approve'))) {
    throw ApiError.badRequest(
      'The selected approver does not have task:approve permission',
      undefined,
      'APPROVER_NOT_AUTHORIZED'
    );
  }

  return candidate;
}

async function listTaskApprovals(taskId) {
  const task = await repository.findRaw(taskId);
  if (!task) throw ApiError.notFound('Task', 'TASK_NOT_FOUND');
  const rows = await repository.listApprovals(taskId);
  return rows.map(toApproval);
}

async function requestTaskApproval(taskId, input, actor, req) {
  const task = await repository.findRaw(taskId);
  if (!task) throw ApiError.notFound('Task', 'TASK_NOT_FOUND');

  const pending = await repository.findPendingApproval(taskId);
  if (pending) {
    throw ApiError.conflict(
      'This task already has a pending approval request',
      'APPROVAL_PENDING'
    );
  }

  const approver = await resolveApprover(task, actor, input.approver_id);
  const approvalId = await repository.createApproval({
    taskId,
    requestedBy: actor.id,
    approverId: approver.id,
    note: input.request_note ?? null,
  });

  const approval = await repository.findApproval(taskId, approvalId);
  await notifications.notifyApprovalRequest({
    task,
    requester: actor,
    approver,
    note: input.request_note ?? null,
    approvalId,
  });

  await audit.record({
    userId: actor.id,
    taskId,
    action: audit.ACTIONS.APPROVAL_REQUESTED,
    description: `Approval requested from ${approver.name}`,
  });

  await auditTrail.record({
    actorId: Number(actor.id),
    action: 'task_approval_requested',
    entityType: 'task',
    entityId: Number(taskId),
    newValues: {
      approvalId: Number(approvalId),
      approverId: Number(approver.id),
      requestNote: input.request_note ?? null,
    },
    req,
  });

  realtime.emitTask(task, 'task:updated', {
    action: 'approval_requested',
    approvalId: Number(approvalId),
    actorId: actor.id,
  });

  return toApproval(approval);
}

async function decideTaskApproval(taskId, approvalId, decision, note, actor, req) {
  const task = await repository.findRaw(taskId);
  if (!task) throw ApiError.notFound('Task', 'TASK_NOT_FOUND');

  const approval = await repository.findApproval(taskId, approvalId);
  if (!approval) throw ApiError.notFound('Approval', 'APPROVAL_NOT_FOUND');
  if (approval.status !== 'pending') {
    throw ApiError.conflict(
      'This approval has already been decided',
      'INVALID_APPROVAL_STATE'
    );
  }
  if (Number(approval.approver_id) !== Number(actor.id)) {
    throw ApiError.forbidden(
      'Only the nominated approver can decide this request',
      'NOT_APPROVER'
    );
  }

  const status = decision === 'approve' ? 'approved' : 'rejected';
  const changed = await repository.decideApproval({
    approvalId,
    status,
    decisionNote: note ?? null,
  });
  if (!changed) {
    throw ApiError.conflict('This approval has already been decided', 'INVALID_APPROVAL_STATE');
  }

  const requester = await usersRepository.findById(approval.requested_by);
  if (requester) {
    await notifications.notifyApprovalResult({
      task,
      requester,
      approver: actor,
      approved: status === 'approved',
      note: note ?? null,
      approvalId,
    });
  }

  await audit.record({
    userId: actor.id,
    taskId,
    action: status === 'approved'
      ? audit.ACTIONS.APPROVAL_APPROVED
      : audit.ACTIONS.APPROVAL_REJECTED,
    description: `Approval ${status} for ${approval.requested_by_name || 'requester'}`,
  });

  await auditTrail.record({
    actorId: Number(actor.id),
    action: status === 'approved' ? 'task_approval_approved' : 'task_approval_rejected',
    entityType: 'task',
    entityId: Number(taskId),
    oldValues: { approvalStatus: 'pending' },
    newValues: {
      approvalId: Number(approvalId),
      approvalStatus: status,
      decisionNote: note ?? null,
    },
    req,
  });

  realtime.emitTask(task, 'task:updated', {
    action: 'approval_decided',
    approvalId: Number(approvalId),
    status,
    actorId: actor.id,
  });

  return toApproval(await repository.findApproval(taskId, approvalId));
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

// ── subtasks ────────────────────────────────────────────────────────────────

async function createSubtask(parentId, input, actor) {
  const parent = await repository.findRaw(parentId);
  if (!parent) throw ApiError.notFound('Task', 'TASK_NOT_FOUND');

  if (parent.parent_task_id) {
    throw ApiError.badRequest(
      'Subtasks cannot be nested more than one level deep',
      undefined,
      'SUBTASK_NESTING_NOT_ALLOWED'
    );
  }
  if (parent.archived_at) {
    throw ApiError.badRequest('The parent task is archived', undefined, 'PARENT_TASK_ARCHIVED');
  }

  await assertAssigneeExists(input.assigned_to);

  const subtaskId = await repository.create({
    ...input,
    status: 'todo',
    parent_task_id: parentId,
    project_id: parent.project_id ?? null,
    team_id: parent.team_id ?? null,
    created_by: actor.id,
  });

  await audit.record({
    userId: actor.id,
    taskId: subtaskId,
    action: audit.ACTIONS.CREATED,
    description: `Subtask "${input.title}" was created under "${parent.title}"`,
  });

  if (input.assigned_to && input.assigned_to !== actor.id) {
    const assignee = await usersRepository.findById(input.assigned_to);
    await notifications.notifyAssignment({
      task: { id: subtaskId, title: input.title, priority: input.priority, due_date: input.due_date },
      assignee,
      assigner: actor,
      isReassignment: false,
    });
  }

  return repository.findById(subtaskId);
}

// ── dependencies ────────────────────────────────────────────────────────────

async function addDependency(taskId, input, actor) {
  const task = await repository.findRaw(taskId);
  if (!task) throw ApiError.notFound('Task', 'TASK_NOT_FOUND');

  const dependsOnTaskId = Number(input.depends_on_task_id);
  if (dependsOnTaskId === Number(taskId)) {
    throw ApiError.badRequest('A task cannot depend on itself', undefined, 'CANNOT_DEPEND_ON_SELF');
  }

  if (!(await repository.taskExists(dependsOnTaskId))) {
    throw ApiError.badRequest(
      'The task being depended on does not exist',
      undefined,
      'INVALID_DEPENDENCY_TASK'
    );
  }

  const existing = await repository.findDependencyPair(taskId, dependsOnTaskId);
  if (existing) {
    throw ApiError.conflict('That dependency already exists', 'DEPENDENCY_EXISTS');
  }

  let dependencyId;
  try {
    dependencyId = await repository.insertDependency({
      taskId,
      dependsOnTaskId,
      dependencyType: input.dependency_type ?? 'finish_to_start',
      isMandatory: input.is_mandatory !== false,
      lagDays: input.lag_days ?? 0,
      createdBy: actor.id,
    });
  } catch (error) {
    // The Phase 2 trigger is the ultimate guard; surface it as a clean 409.
    if (/circular task dependency/i.test(error.message)) {
      throw ApiError.conflict(
        'That dependency would create a circular dependency chain',
        'CYCLIC_DEPENDENCY'
      );
    }
    throw error;
  }

  await audit.record({
    userId: actor.id,
    taskId,
    action: audit.ACTIONS.UPDATED,
    description: `Dependency added: this task now depends on task #${dependsOnTaskId}`,
  });

  const rows = await repository.listDependencies(taskId);
  return toDependency(rows.find((row) => Number(row.id) === Number(dependencyId)));
}

async function removeDependency(taskId, dependencyId, actor) {
  const dependency = await repository.findDependency(taskId, dependencyId);
  if (!dependency) throw ApiError.notFound('Dependency', 'DEPENDENCY_NOT_FOUND');

  await repository.removeDependency(dependencyId);

  await audit.record({
    userId: actor.id,
    taskId,
    action: audit.ACTIONS.UPDATED,
    description: `Dependency removed (depended on task #${dependency.depends_on_task_id})`,
  });

  return { id: Number(dependencyId), deleted: true };
}

async function waiveDependency(taskId, dependencyId, reason, actor) {
  const dependency = await repository.findDependency(taskId, dependencyId);
  if (!dependency) throw ApiError.notFound('Dependency', 'DEPENDENCY_NOT_FOUND');

  if (dependency.waived_at) {
    throw ApiError.conflict('That dependency is already waived', 'ALREADY_WAIVED');
  }

  assertCanOverrideDependencies(actor);

  await repository.waiveDependency(dependencyId, { waivedBy: actor.id, reason });

  await audit.record({
    userId: actor.id,
    taskId,
    action: audit.ACTIONS.UPDATED,
    description: `Dependency waiver recorded (depended on task #${dependency.depends_on_task_id}): ${reason}`,
  });

  const rows = await repository.listDependencies(taskId);
  return rows.map(toDependency).find((row) => row.id === Number(dependencyId));
}

// ── templates ───────────────────────────────────────────────────────────────

function assertTemplateManageable(template, actor) {
  const isOwner = Number(template.created_by) === Number(actor.id);
  if (!isOwner && !permissionService.can(actor, 'task:update:any')) {
    throw ApiError.forbidden(
      'Only the template creator or a task administrator can change this template',
      'TEMPLATE_ACCESS_DENIED'
    );
  }
}

async function createTemplate(input, actor) {
  const duplicate = await repository.findTemplateByName(input.name);
  if (duplicate) {
    throw ApiError.conflict('A task template with that name already exists', 'TEMPLATE_NAME_TAKEN');
  }

  const templateId = await repository.createTemplate({ ...input, created_by: actor.id });
  if (input.items && input.items.length) {
    await repository.replaceTemplateItems(templateId, input.items);
  }

  await audit.record({
    userId: actor.id,
    taskId: null,
    action: audit.ACTIONS.CREATED,
    description: `Task template "${input.name}" was created`,
  });

  return getTemplate(templateId);
}

async function updateTemplate(templateId, input, actor) {
  const existing = await repository.findTemplate(templateId);
  if (!existing) throw ApiError.notFound('Task template', 'TEMPLATE_NOT_FOUND');
  assertTemplateManageable(existing, actor);

  if (input.name && input.name.toLowerCase() !== String(existing.name).toLowerCase()) {
    const duplicate = await repository.findTemplateByName(input.name);
    if (duplicate && Number(duplicate.id) !== Number(templateId)) {
      throw ApiError.conflict('A task template with that name already exists', 'TEMPLATE_NAME_TAKEN');
    }
  }

  const patch = { ...input };
  delete patch.items;
  if (Object.keys(patch).length) await repository.updateTemplate(templateId, patch);
  if (input.items !== undefined) await repository.replaceTemplateItems(templateId, input.items);

  await audit.record({
    userId: actor.id,
    taskId: null,
    action: audit.ACTIONS.UPDATED,
    description: `Task template "${existing.name}" was updated`,
  });

  return getTemplate(templateId);
}

async function deleteTemplate(templateId, actor) {
  const existing = await repository.findTemplate(templateId);
  if (!existing) throw ApiError.notFound('Task template', 'TEMPLATE_NOT_FOUND');
  assertTemplateManageable(existing, actor);

  await repository.removeTemplate(templateId);

  await audit.record({
    userId: actor.id,
    taskId: null,
    action: audit.ACTIONS.DELETED,
    description: `Task template "${existing.name}" was deleted`,
  });

  return { id: Number(templateId), deleted: true };
}

async function applyTemplate(input, actor) {
  const template = await repository.findTemplate(input.template_id);
  if (!template) throw ApiError.badRequest('The selected template does not exist', undefined, 'INVALID_TEMPLATE');
  if (!Number(template.is_active)) {
    throw ApiError.badRequest('The selected template is inactive', undefined, 'TEMPLATE_INACTIVE');
  }

  await assertAssigneeExists(input.assigned_to);
  await assertTeamExists(input.team_id);
  await assertProjectExists(input.project_id);

  const items = await repository.listTemplateItems(input.template_id);
  const startDate = input.start_date || todayIso();
  const maxOffset = items.reduce((max, item) => Math.max(max, Number(item.offset_days || 0)), 0);
  const dueDate = input.due_date || (items.length ? shiftDate(startDate, 'DAILY', maxOffset) : null);

  const subtasks = items.map((item) => ({
    title: item.title,
    description: item.description,
    priority: item.priority,
    estimated_hours: item.estimated_hours,
    start_date: null,
    due_date: Number(item.offset_days || 0)
      ? shiftDate(startDate, 'DAILY', Number(item.offset_days))
      : null,
    assigned_to: input.assigned_to ?? null,
  }));

  const taskId = await repository.createWithSubtasks(
    {
      title: template.name,
      description: template.description,
      priority: template.default_priority,
      status: 'todo',
      start_date: startDate,
      due_date: dueDate,
      estimated_hours: template.default_estimated_hours,
      created_by: actor.id,
      assigned_to: input.assigned_to ?? null,
      team_id: input.team_id ?? null,
      project_id: input.project_id ?? null,
      template_id: Number(template.id),
    },
    subtasks
  );

  await audit.record({
    userId: actor.id,
    taskId,
    action: audit.ACTIONS.CREATED,
    description: `Task created from template "${template.name}" (${subtasks.length} subtasks)`,
  });

  if (input.assigned_to && input.assigned_to !== actor.id) {
    const assignee = await usersRepository.findById(input.assigned_to);
    await notifications.notifyAssignment({
      task: { id: taskId, title: template.name, priority: template.default_priority, due_date: dueDate },
      assignee,
      assigner: actor,
      isReassignment: false,
    });
  }

  return repository.findById(taskId);
}

// ── recurrence ──────────────────────────────────────────────────────────────

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

/** Shift a YYYY-MM-DD date by an iCalendar-ish FREQ/INTERVAL. */
function shiftDate(dateStr, freq, interval) {
  const date = new Date(`${dateStr}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return dateStr;

  if (freq === 'DAILY') date.setUTCDate(date.getUTCDate() + interval);
  else if (freq === 'WEEKLY') date.setUTCDate(date.getUTCDate() + 7 * interval);
  else if (freq === 'MONTHLY') date.setUTCMonth(date.getUTCMonth() + interval);
  else return dateStr;

  return date.toISOString().slice(0, 10);
}

function parseRecurrence(rule) {
  const match = /^FREQ=(DAILY|WEEKLY|MONTHLY)(?:;INTERVAL=(\d+))?$/.exec(String(rule || ''));
  if (!match) return null;
  return { freq: match[1], interval: Number(match[2] || 1) };
}

/**
 * When a recurring task completes, create its next occurrence. The new row is a
 * normal task (status `todo`) linked back to the series origin through
 * `recurrence_parent_id`; dates advance until they are in the future.
 */
async function spawnNextOccurrence(completedTask, actor) {
  const recurrence = parseRecurrence(completedTask.recurrence_rule);
  if (!recurrence) {
    logger.warn('task.recurrence.invalid', { taskId: completedTask.id, rule: completedTask.recurrence_rule });
    return null;
  }

  const today = todayIso();
  const base = completedTask.due_date || completedTask.start_date || today;

  let steps = 1;
  let nextDue = shiftDate(base, recurrence.freq, recurrence.interval * steps);
  // Never generate an occurrence that is already overdue on creation.
  while (nextDue <= today && steps < 60) {
    steps += 1;
    nextDue = shiftDate(base, recurrence.freq, recurrence.interval * steps);
  }

  const nextStart = completedTask.start_date
    ? shiftDate(completedTask.start_date, recurrence.freq, recurrence.interval * steps)
    : null;

  const newTaskId = await repository.create({
    title: completedTask.title,
    description: completedTask.description,
    priority: completedTask.priority,
    status: 'todo',
    due_date: nextDue,
    start_date: nextStart,
    estimated_hours: completedTask.estimated_hours,
    created_by: completedTask.created_by,
    assigned_to: completedTask.assigned_to,
    team_id: completedTask.team_id,
    project_id: completedTask.project_id,
    recurrence_rule: completedTask.recurrence_rule,
    tags: completedTask.tags,
  });

  // Link the new occurrence to the series origin.
  await db.execute(
    'UPDATE tasks SET recurrence_parent_id = ? WHERE id = ?',
    [completedTask.recurrence_parent_id || completedTask.id, newTaskId]
  );

  await audit.record({
    userId: actor.id,
    taskId: newTaskId,
    action: audit.ACTIONS.CREATED,
    description: `Recurring occurrence of task "${completedTask.title}" created (due ${nextDue})`,
  });

  logger.info('task.recurrence.spawned', { fromTaskId: completedTask.id, newTaskId, nextDue });
  return newTaskId;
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

async function assertParentTask(parentId, projectId) {
  const parent = await repository.findRaw(parentId);
  if (!parent) {
    throw ApiError.badRequest('The parent task does not exist', undefined, 'INVALID_PARENT_TASK');
  }
  if (parent.parent_task_id) {
    throw ApiError.badRequest(
      'Subtasks cannot be nested more than one level deep',
      undefined,
      'SUBTASK_NESTING_NOT_ALLOWED'
    );
  }
  if (parent.archived_at) {
    throw ApiError.badRequest('The parent task is archived', undefined, 'PARENT_TASK_ARCHIVED');
  }
  if (
    projectId !== undefined &&
    projectId !== null &&
    parent.project_id !== null &&
    Number(projectId) !== Number(parent.project_id)
  ) {
    throw ApiError.badRequest(
      'A subtask must belong to the same project as its parent',
      undefined,
      'SUBTASK_PROJECT_MISMATCH'
    );
  }
  return parent;
}

module.exports = {
  toTask,
  toLegacyTask,
  toDependency,
  toDependent,
  toApproval,
  toTemplate,
  toTemplateItem,
  listTasks,
  getStats,
  getTaskDetail,
  getSubtasks,
  getDependencies,
  listTemplates,
  getTemplate,
  createTask,
  updateTask,
  changeStatus,
  deleteTask,
  addComment,
  listTaskApprovals,
  requestTaskApproval,
  decideTaskApproval,
  addAttachment,
  deleteAttachment,
  createSubtask,
  addDependency,
  removeDependency,
  waiveDependency,
  createTemplate,
  updateTemplate,
  deleteTemplate,
  applyTemplate,
};
