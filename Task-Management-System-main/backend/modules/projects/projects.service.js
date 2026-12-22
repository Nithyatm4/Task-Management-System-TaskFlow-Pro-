'use strict';

/**
 * Project business logic.
 *
 * Progress calculation (documented, used by both the list and the dashboard):
 *
 *   progress = completed_task_count / total_task_count * 100   (rounded)
 *
 * where, for a project,
 *   - total_task_count     counts the project's non-archived tasks whose
 *                          status is not `cancelled`
 *   - completed_task_count counts those whose status is `done` or
 *                          `completed` (both spellings occur in legacy data)
 * and, when total_task_count is 0, progress is 0.
 */

const db = require('../../config/database');
const ApiError = require('../../utils/ApiError');
const logger = require('../../config/logger');
const audit = require('../../services/audit.service');
const auditTrail = require('../../services/audit-trail.service');
const notifications = require('../../services/notification.service');
const permissionService = require('../../services/permission.service');
const realtime = require('../../services/realtime.service');
const repository = require('./projects.repository');

const STATUSES = ['planning', 'active', 'on_hold', 'completed', 'cancelled'];
const PRIORITIES = ['low', 'medium', 'high', 'critical'];
const PROJECT_ROLES = ['manager', 'lead', 'member', 'viewer'];

function toProject(row) {
  if (!row) return null;
  const total = Number(row.total_task_count || 0);
  const completed = Number(row.completed_task_count || 0);
  const progress = total > 0 ? Math.round((completed / total) * 100) : 0;
  return {
    id: Number(row.id),
    name: row.name,
    code: row.code ?? null,
    description: row.description ?? null,
    departmentId: row.department_id == null ? null : Number(row.department_id),
    departmentName: row.department_name ?? null,
    managerId: row.manager_id == null ? null : Number(row.manager_id),
    managerName: row.manager_name ?? null,
    status: row.status,
    priority: row.priority,
    startDate: row.start_date ?? null,
    endDate: row.end_date ?? null,
    archived: row.archived_at != null,
    archivedAt: row.archived_at ?? null,
    createdBy: row.created_by == null ? null : Number(row.created_by),
    creatorName: row.creator_name ?? null,
    memberCount: Number(row.member_count || 0),
    openTaskCount: Number(row.open_task_count || 0),
    completedTaskCount: completed,
    totalTaskCount: total,
    progress,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toMember(row) {
  return {
    userId: Number(row.user_id),
    name: row.name,
    email: row.email,
    role: row.role,
    avatar: row.avatar ?? null,
    isActive: Number(row.is_active) === 1,
    projectRole: row.project_role,
    addedBy: row.added_by == null ? null : Number(row.added_by),
    addedByName: row.added_by_name ?? null,
    joinedAt: row.joined_at,
  };
}

function toLegacyProject(row) {
  const project = toProject(row);
  if (!project) return null;
  return {
    id: project.id,
    name: project.name,
    code: project.code,
    description: project.description,
    department_id: project.departmentId,
    department_name: project.departmentName,
    manager_id: project.managerId,
    manager_name: project.managerName,
    status: project.status,
    priority: project.priority,
    start_date: project.startDate,
    end_date: project.endDate,
    archived_at: project.archivedAt,
    member_count: project.memberCount,
    open_task_count: project.openTaskCount,
    completed_task_count: project.completedTaskCount,
    total_task_count: project.totalTaskCount,
    progress: project.progress,
    created_at: project.createdAt,
  };
}

async function assertActiveUsers(ids) {
  const unique = [...new Set(ids.map(Number))];
  if (!unique.length) return [];
  const placeholders = unique.map(() => '?').join(',');
  const rows = await db.query(
    `SELECT id, name, is_active FROM users WHERE id IN (${placeholders})`,
    unique
  );
  const byId = new Map(rows.map((row) => [Number(row.id), row]));
  for (const id of unique) {
    const row = byId.get(id);
    if (!row) throw ApiError.badRequest(`User ${id} does not exist`, undefined, 'INVALID_USER');
    if (!Number(row.is_active)) {
      throw ApiError.badRequest(`User ${id} is deactivated`, undefined, 'INACTIVE_USER');
    }
  }
  return unique;
}

async function resolveManager(managerId, actor) {
  const row = await repository.managerIsPerson(managerId);
  if (!row) throw ApiError.badRequest('The project manager does not exist', undefined, 'INVALID_USER');
  if (!Number(row.is_active)) {
    throw ApiError.badRequest('The project manager must be an active user', undefined, 'INACTIVE_USER');
  }

  // Privilege guard: a caller may not appoint a manager of a role that the
  // caller could not manage. system_admin and organization_manager are
  // unrestricted here; a project_manager therefore cannot make an
  // organization manager or administrator the project manager.
  if (actor && permissionService.canonicalRole(actor.role) !== 'system_admin') {
    if (!permissionService.canManageUser(actor.role, row.role)) {
      throw ApiError.forbidden('You cannot appoint a manager more privileged than you', 'ROLE_ESCALATION');
    }
  }
  return row;
}

async function assertDepartment(departmentId) {
  if (departmentId == null) return;
  const row = await db.queryOne(
    'SELECT id, is_active FROM departments WHERE id = ? LIMIT 1',
    [departmentId]
  );
  if (!row) throw ApiError.badRequest('Department not found', undefined, 'DEPARTMENT_NOT_FOUND');
  if (!Number(row.is_active)) {
    throw ApiError.badRequest('That department is inactive', undefined, 'DEPARTMENT_INACTIVE');
  }
}

function assertDateOrder({ start_date: start, end_date: end }) {
  if (start && end && String(end) < String(start)) {
    throw ApiError.badRequest('Project end date must not precede the start date', undefined, 'BAD_DATE_RANGE');
  }
}

async function readScope(args, caller) {
  // Members and callers without project:read:any are scoped to their own
  // projects (or clear the filter when they have read:any).
  let callerId = null;
  let callerReadAny = false;
  if (caller) {
    callerReadAny = await permissionService.check(caller, 'project:read:any');
    if (!callerReadAny) callerId = Number(caller.id);
  }
  return { ...args, callerId, callerReadAny };
}

async function listProjects(query, caller) {
  const { rows, total } = await repository.list(
    await readScope(
      {
        limit: query.limit,
        offset: query.offset,
        search: query.search,
        status: query.status,
        priority: query.priority,
        departmentId: query.departmentId,
        managerId: query.managerId,
        memberId: query.memberId,
        archived: query.archived,
      },
      caller
    )
  );
  return { rows, total };
}

async function getProject(id, caller) {
  const row = await repository.findById(id);
  if (!row) throw ApiError.notFound('Project', 'PROJECT_NOT_FOUND');

  if (caller) {
    const readAny = await permissionService.check(caller, 'project:read:any');
    if (!readAny) {
      const allowed = Number(row.manager_id) === Number(caller.id)
        || (await repository.isMember(id, Number(caller.id)));
      if (!allowed) throw ApiError.notFound('Project', 'PROJECT_NOT_FOUND');
    }
  }
  return row;
}

async function createProject(fields, caller, req) {
  const nameTaken = await repository.findByName(fields.name);
  if (nameTaken) {
    throw ApiError.conflict('A project with that name already exists', 'PROJECT_NAME_TAKEN');
  }
  if (fields.code) {
    const codeTaken = await repository.findByCode(fields.code);
    if (codeTaken) {
      throw ApiError.conflict('A project with that code already exists', 'PROJECT_CODE_TAKEN');
    }
  }

  await resolveManager(fields.manager_id, caller);
  await assertDepartment(fields.department_id);
  assertDateOrder(fields);

  const initialMembers = (fields.memberIds || []).filter(
    (id) => Number(id) !== Number(fields.manager_id)
  );
  await assertActiveUsers(initialMembers);

  const id = await db.transaction(async (handle) => {
    const newId = await repository.create(fields, caller.id);
    // The manager is always the first membership row.
    handle
      .prepare('INSERT OR IGNORE INTO project_members (project_id, user_id, project_role, added_by) VALUES (?, ?, ?, ?)')
      .run(newId, fields.manager_id, 'manager', caller.id);
    for (const userId of initialMembers) {
      handle
        .prepare('INSERT OR IGNORE INTO project_members (project_id, user_id, project_role, added_by) VALUES (?, ?, ?, ?)')
        .run(newId, userId, 'member', caller.id);
    }
    return newId;
  });

  await auditTrail.record({
    actorId: Number(caller.id),
    action: 'project_created',
    entityType: 'project',
    entityId: id,
    newValues: { name: fields.name, manager_id: fields.manager_id, status: fields.status || 'planning' },
    req,
  });

  logger.info('project.created', { projectId: id, name: fields.name });
  return repository.findById(id);
}

async function assertProjectUpdateAccess(project, caller) {
  if (await permissionService.check(caller, 'project:update:any')) return;
  const isManager = Number(project.manager_id) === Number(caller.id);
  if (isManager && (await permissionService.check(caller, 'project:update:own'))) return;
  throw ApiError.forbidden('Only an authorized manager can modify this project', 'PERMISSION_DENIED');
}

async function updateProject(id, fields, caller, req) {
  const row = await repository.findById(id);
  if (!row) throw ApiError.notFound('Project', 'PROJECT_NOT_FOUND');
  await assertProjectUpdateAccess(row, caller);

  if (fields.manager_id && Number(fields.manager_id) !== Number(row.manager_id)) {
    await resolveManager(fields.manager_id, caller);
    // The new manager receives a `manager` membership row as well.
    const existing = await repository.findMember(id, Number(fields.manager_id));
    if (!existing) {
      await repository.addMember(id, Number(fields.manager_id), 'manager', caller.id);
    }
  }
  if (fields.department_id !== undefined) {
    await assertDepartment(fields.department_id);
  }

  const merged = {
    start_date: fields.start_date ?? row.start_date,
    end_date: fields.end_date ?? row.end_date,
  };
  assertDateOrder(merged);

  if (fields.name && String(fields.name).toLowerCase() !== String(row.name).toLowerCase()) {
    const nameTaken = await repository.findByName(fields.name);
    if (nameTaken && Number(nameTaken.id) !== Number(id)) {
      throw ApiError.conflict('A project with that name already exists', 'PROJECT_NAME_TAKEN');
    }
  }
  if (fields.code !== undefined && fields.code) {
    if (await repository.codeTaken(fields.code, id)) {
      throw ApiError.conflict('A project with that code already exists', 'PROJECT_CODE_TAKEN');
    }
  }

  await repository.update(id, fields);

  await auditTrail.record({
    actorId: Number(caller.id),
    action: 'project_updated',
    entityType: 'project',
    entityId: Number(id),
    oldValues: { status: row.status, manager_id: row.manager_id, end_date: row.end_date },
    newValues: { status: fields.status ?? row.status, manager_id: fields.manager_id ?? row.manager_id, end_date: merged.end_date },
    req,
  });

  if (fields.status !== undefined && fields.status !== row.status) {
    await audit.record({
      userId: caller.id,
      action: audit.ACTIONS.STATUS_CHANGED,
      description: `Project "${row.name}" status changed from ${row.status} to ${fields.status}`,
    });
  }

  const changes = [];
  if (fields.status !== undefined && fields.status !== row.status) {
    changes.push(`status ${row.status} → ${fields.status}`);
  }
  if (fields.manager_id !== undefined && Number(fields.manager_id) !== Number(row.manager_id)) {
    changes.push('project manager changed');
  }
  if (fields.name !== undefined && fields.name !== row.name) {
    changes.push('name changed');
  }
  if (fields.end_date !== undefined && fields.end_date !== row.end_date) {
    changes.push(`end date ${row.end_date || 'none'} → ${fields.end_date || 'none'}`);
  }

  if (changes.length) {
    const summary = changes.join('; ');
    const updated = await repository.findById(id);
    const members = await repository.listMembers(id);
    const recipients = members.map((member) => ({
      id: Number(member.user_id),
      name: member.name,
      email: member.email,
    }));
    await notifications.notifyProjectUpdate({
      project: updated,
      actor: caller,
      recipients,
      summary,
      emailImportant: true,
    });
    realtime.emitToProject(id, 'project:updated', {
      projectId: Number(id),
      action: 'updated',
      changes,
      actorId: Number(caller.id),
    });
  }

  return repository.findById(id);
}

async function archiveProject(id, caller, req) {
  const row = await repository.findById(id);
  if (!row) throw ApiError.notFound('Project', 'PROJECT_NOT_FOUND');
  await assertProjectUpdateAccess(row, caller);
  if (row.archived_at) return row;

  await repository.archive(id);
  await auditTrail.record({
    actorId: Number(caller.id),
    action: 'project_archived',
    entityType: 'project',
    entityId: Number(id),
    oldValues: { status: row.status },
    newValues: { archived: true },
    req,
  });
  return repository.findById(id);
}

async function restoreProject(id, caller, req) {
  const row = await repository.findById(id);
  if (!row) throw ApiError.notFound('Project', 'PROJECT_NOT_FOUND');
  await assertProjectUpdateAccess(row, caller);

  await repository.restore(id);
  await auditTrail.record({
    actorId: Number(caller.id),
    action: 'project_restored',
    entityType: 'project',
    entityId: Number(id),
    newValues: { archived: false },
    req,
  });
  return repository.findById(id);
}

async function listMembers(id, caller) {
  await getProject(id, caller);
  const rows = await repository.listMembers(id);
  return rows.map(toMember);
}

async function addMember(id, body, caller, req) {
  const row = await repository.findById(id);
  if (!row) throw ApiError.notFound('Project', 'PROJECT_NOT_FOUND');

  // `project:manage_members` itself is checked by the route; the business
  // rule "members must come from the organization" is enforced here.
  const existing = await repository.findMember(id, Number(body.user_id));
  if (existing) {
    throw ApiError.conflict('That user is already a project member', 'ALREADY_MEMBER');
  }

  await assertActiveUsers([body.user_id]);
  const projectRole = body.project_role || 'member';
  if (!PROJECT_ROLES.includes(projectRole)) {
    throw ApiError.badRequest(`Project role must be one of: ${PROJECT_ROLES.join(', ')}`);
  }
  // Cannot create a second manager while the manager row exists.
  if (projectRole === 'manager' && row.manager_id !== Number(body.user_id)) {
    throw ApiError.badRequest('Use project settings to change the project manager', undefined, 'BAD_REQUEST');
  }

  await repository.addMember(id, Number(body.user_id), projectRole, caller.id);

  await auditTrail.record({
    actorId: Number(caller.id),
    action: 'project_member_added',
    entityType: 'project',
    entityId: Number(id),
    newValues: { user_id: Number(body.user_id), project_role: projectRole },
    req,
  });

  const member = await repository.findMember(id, Number(body.user_id));
  await notifications.notifyProjectUpdate({
    project: row,
    actor: caller,
    recipients: [{ id: member.user_id, name: member.name, email: member.email }],
    summary: `you were added as ${projectRole}`,
    emailImportant: true,
  });
  realtime.emitToProject(id, 'project:updated', {
    projectId: Number(id),
    action: 'member_added',
    userId: Number(body.user_id),
    actorId: Number(caller.id),
  });
  realtime.emitToUser(Number(body.user_id), 'project:updated', {
    projectId: Number(id),
    action: 'added',
  });

  return member;
}

async function removeMember(id, userId, caller, req) {
  const row = await repository.findById(id);
  if (!row) throw ApiError.notFound('Project', 'PROJECT_NOT_FOUND');

  const member = await repository.findMember(id, Number(userId));
  if (!member) {
    throw ApiError.notFound('Project member', 'MEMBER_NOT_FOUND');
  }
  if (Number(row.manager_id) === Number(userId)) {
    throw ApiError.badRequest('Reassign the project manager before removing them', undefined, 'CANNOT_REMOVE_MANAGER');
  }

  const removed = await repository.removeMember(id, Number(userId));
  if (!removed) {
    throw ApiError.notFound('Project member', 'MEMBER_NOT_FOUND');
  }

  await auditTrail.record({
    actorId: Number(caller.id),
    action: 'project_member_removed',
    entityType: 'project',
    entityId: Number(id),
    oldValues: { user_id: Number(userId), project_role: member.project_role },
    req,
  });

  await notifications.notifyProjectUpdate({
    project: row,
    actor: caller,
    recipients: [{ id: member.user_id, name: member.name, email: member.email }],
    summary: 'you were removed from the project',
    emailImportant: true,
  });
  realtime.emitToProject(id, 'project:updated', {
    projectId: Number(id),
    action: 'member_removed',
    userId: Number(userId),
    actorId: Number(caller.id),
  });
  realtime.emitToUser(Number(userId), 'project:updated', {
    projectId: Number(id),
    action: 'removed',
  });

  return { projectId: Number(id), userId: Number(userId), removed: true };
}

// ── milestones (Phase 9) ────────────────────────────────────────────────────

const MILESTONE_STATUSES = ['open', 'pending_approval', 'completed', 'rejected'];

function toMilestone(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    projectId: Number(row.project_id),
    name: row.name,
    description: row.description ?? null,
    dueDate: row.due_date ?? null,
    status: row.status,
    completedAt: row.completed_at ?? null,
    createdByName: row.created_by_name ?? null,
    approvalCount: Number(row.approval_count || 0),
    pendingApprovalId: row.pending_approval_id ? Number(row.pending_approval_id) : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toMilestoneApproval(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    entityType: row.entity_type,
    entityId: Number(row.entity_id),
    requestedBy: Number(row.requested_by),
    requestedByName: row.requested_by_name,
    approverId: row.approver_id ? Number(row.approver_id) : null,
    approverName: row.approver_name ?? null,
    status: row.status,
    requestNote: row.request_note ?? null,
    decisionNote: row.decision_note ?? null,
    decidedAt: row.decided_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function assertMilestoneAccess(milestoneId, caller) {
  const milestone = await repository.findMilestone(milestoneId);
  if (!milestone) throw ApiError.notFound('Milestone', 'MILESTONE_NOT_FOUND');
  const project = await repository.findById(milestone.project_id);
  if (!project) throw ApiError.notFound('Project', 'PROJECT_NOT_FOUND');

  // Same read rule as getProject: read:any, or manager/member (404, not 403,
  // so the project's existence is not leaked).
  const readAny = await permissionService.check(caller, 'project:read:any');
  if (!readAny) {
    const allowed = Number(project.manager_id) === Number(caller.id)
      || (await repository.isMember(project.id, Number(caller.id)));
    if (!allowed) throw ApiError.notFound('Milestone', 'MILESTONE_NOT_FOUND');
  }
  return { milestone, project };
}

/** An active user who may decide approvals and is not the requester. */
async function eligibleApprover(userId, requestedBy) {
  if (userId === null || userId === undefined) return null;
  const row = await db.queryOne(
    'SELECT id, name, email, role, is_active FROM users WHERE id = ? LIMIT 1',
    [userId]
  );
  if (!row || !Number(row.is_active)) return null;
  if (Number(row.id) === Number(requestedBy.id)) return null;
  if (!(await permissionService.check(row, 'approval:decide'))) return null;
  return row;
}

/**
 * Default approver chain: project manager → project creator → active admin.
 *
 * A candidate who is the requester, inactive or lacks `approval:decide` is
 * skipped rather than aborting the chain, so a project manager can request
 * sign-off on their own project and the creator or an administrator decides.
 * An explicitly supplied `approver_id` is still validated strictly.
 */
async function resolveMilestoneApprover(project, requestedBy, approverId) {
  if (approverId !== null && approverId !== undefined) {
    const candidate = await db.queryOne(
      'SELECT id, name, email, role, is_active FROM users WHERE id = ? LIMIT 1',
      [approverId]
    );
    if (!candidate) {
      throw ApiError.badRequest('The selected approver does not exist', undefined, 'INVALID_USER');
    }
    if (!Number(candidate.is_active)) {
      throw ApiError.badRequest('The selected approver is inactive', undefined, 'INACTIVE_USER');
    }
    if (Number(candidate.id) === Number(requestedBy.id)) {
      throw ApiError.badRequest(
        'You cannot request approval from yourself',
        undefined,
        'SELF_APPROVAL_NOT_ALLOWED'
      );
    }
    if (!(await permissionService.check(candidate, 'approval:decide'))) {
      throw ApiError.badRequest(
        'The selected approver does not have approval:decide permission',
        undefined,
        'APPROVER_NOT_AUTHORIZED'
      );
    }
    return candidate;
  }

  const chain = [...new Set([project.manager_id, project.created_by].filter(Boolean))];
  for (const userId of chain) {
    const candidate = await eligibleApprover(userId, requestedBy);
    if (candidate) return candidate;
  }

  const admins = await db.query(
    `SELECT id, name, email, role, is_active
       FROM users
      WHERE is_active = 1 AND role IN ('system_admin', 'admin') AND id <> ?
      ORDER BY id ASC`,
    [requestedBy.id]
  );
  for (const candidate of admins) {
    if (await permissionService.check(candidate, 'approval:decide')) return candidate;
  }

  throw ApiError.badRequest(
    'No active approver is available; provide approver_id',
    undefined,
    'APPROVER_REQUIRED'
  );
}

async function listMilestones(projectId, caller) {
  const project = await repository.findById(projectId);
  if (!project) throw ApiError.notFound('Project', 'PROJECT_NOT_FOUND');
  const readAny = await permissionService.check(caller, 'project:read:any');
  if (!readAny) {
    const allowed = Number(project.manager_id) === Number(caller.id)
      || (await repository.isMember(project.id, Number(caller.id)));
    if (!allowed) throw ApiError.notFound('Project', 'PROJECT_NOT_FOUND');
  }
  const rows = await repository.listMilestones(projectId);
  return rows.map(toMilestone);
}

async function createMilestone(projectId, body, caller, req) {
  const project = await repository.findById(projectId);
  if (!project) throw ApiError.notFound('Project', 'PROJECT_NOT_FOUND');
  await assertProjectUpdateAccess(project, caller);

  const milestoneId = await repository.createMilestone({
    projectId: Number(projectId),
    name: body.name,
    description: body.description ?? null,
    dueDate: body.due_date ?? null,
    createdBy: caller.id,
  });

  await auditTrail.record({
    actorId: Number(caller.id),
    action: 'milestone_created',
    entityType: 'project_milestone',
    entityId: Number(milestoneId),
    newValues: { projectId: Number(projectId), name: body.name, dueDate: body.due_date ?? null },
    req,
  });
  await audit.record({
    userId: caller.id,
    action: audit.ACTIONS.MILESTONE_CREATED,
    description: `Milestone "${body.name}" created on project ${project.name}`,
  });

  realtime.emitToProject(Number(projectId), 'project:updated', {
    action: 'milestone_created',
    milestoneId: Number(milestoneId),
    actorId: caller.id,
  });

  return toMilestone(await repository.findMilestone(milestoneId));
}

async function updateMilestone(projectId, milestoneId, body, caller, req) {
  const { milestone, project } = await assertMilestoneAccess(milestoneId, caller);
  if (Number(milestone.project_id) !== Number(projectId)) {
    throw ApiError.notFound('Milestone', 'MILESTONE_NOT_FOUND');
  }
  await assertProjectUpdateAccess(project, caller);

  await repository.updateMilestone(milestoneId, {
    name: body.name,
    description: body.description,
    due_date: body.due_date,
  });

  await auditTrail.record({
    actorId: Number(caller.id),
    action: 'milestone_updated',
    entityType: 'project_milestone',
    entityId: Number(milestoneId),
    oldValues: { name: milestone.name, description: milestone.description, dueDate: milestone.due_date },
    newValues: {
      name: body.name ?? milestone.name,
      description: body.description ?? milestone.description,
      dueDate: body.due_date ?? milestone.due_date,
    },
    req,
  });
  await audit.record({
    userId: caller.id,
    action: audit.ACTIONS.MILESTONE_UPDATED,
    description: `Milestone "${milestone.name}" updated on project ${project.name}`,
  });

  realtime.emitToProject(Number(projectId), 'project:updated', {
    action: 'milestone_updated',
    milestoneId: Number(milestoneId),
    actorId: caller.id,
  });

  return toMilestone(await repository.findMilestone(milestoneId));
}

async function deleteMilestone(projectId, milestoneId, caller, req) {
  const { milestone, project } = await assertMilestoneAccess(milestoneId, caller);
  if (Number(milestone.project_id) !== Number(projectId)) {
    throw ApiError.notFound('Milestone', 'MILESTONE_NOT_FOUND');
  }
  await assertProjectUpdateAccess(project, caller);

  await repository.deleteMilestone(milestoneId);

  await auditTrail.record({
    actorId: Number(caller.id),
    action: 'milestone_deleted',
    entityType: 'project_milestone',
    entityId: Number(milestoneId),
    oldValues: { projectId: Number(projectId), name: milestone.name, status: milestone.status },
    req,
  });
  await audit.record({
    userId: caller.id,
    action: audit.ACTIONS.MILESTONE_DELETED,
    description: `Milestone "${milestone.name}" deleted from project ${project.name}`,
  });

  realtime.emitToProject(Number(projectId), 'project:updated', {
    action: 'milestone_deleted',
    milestoneId: Number(milestoneId),
    actorId: caller.id,
  });

  return { projectId: Number(projectId), milestoneId: Number(milestoneId), deleted: true };
}

async function requestMilestoneApproval(projectId, milestoneId, input, caller, req) {
  const { milestone, project } = await assertMilestoneAccess(milestoneId, caller);
  if (Number(milestone.project_id) !== Number(projectId)) {
    throw ApiError.notFound('Milestone', 'MILESTONE_NOT_FOUND');
  }
  await assertProjectUpdateAccess(project, caller);
  if (milestone.status === 'completed') {
    throw ApiError.conflict('This milestone is already completed', 'MILESTONE_COMPLETED');
  }
  if (milestone.pending_approval_id) {
    throw ApiError.conflict('This milestone already has a pending approval request', 'APPROVAL_PENDING');
  }

  const approver = await resolveMilestoneApprover(project, caller, input.approver_id);
  const approvalId = await repository.createMilestoneApproval({
    milestoneId: Number(milestoneId),
    requestedBy: caller.id,
    approverId: approver.id,
    note: input.request_note ?? null,
  });
  await repository.setMilestoneStatus(milestoneId, 'pending_approval');

  await auditTrail.record({
    actorId: Number(caller.id),
    action: 'milestone_approval_requested',
    entityType: 'project_milestone',
    entityId: Number(milestoneId),
    newValues: { approvalId: Number(approvalId), approverId: approver.id, status: 'pending_approval' },
    req,
  });
  await audit.record({
    userId: caller.id,
    action: audit.ACTIONS.APPROVAL_REQUESTED,
    description: `Milestone approval requested from ${approver.name} for "${milestone.name}"`,
  });

  await notifications.notifyMilestoneApprovalRequest({
    milestone: toMilestone(await repository.findMilestone(milestoneId)),
    project: toProject(project),
    requester: caller,
    approver,
    note: input.request_note ?? null,
    approvalId,
  });

  realtime.emitToProject(Number(projectId), 'project:updated', {
    action: 'milestone_approval_requested',
    milestoneId: Number(milestoneId),
    approvalId: Number(approvalId),
    actorId: caller.id,
  });

  return toMilestoneApproval(
    await repository.findMilestoneApproval(milestoneId, approvalId)
  );
}

async function decideMilestoneApproval(projectId, milestoneId, approvalId, decision, note, caller, req) {
  const { milestone, project } = await assertMilestoneAccess(milestoneId, caller);
  if (Number(milestone.project_id) !== Number(projectId)) {
    throw ApiError.notFound('Milestone', 'MILESTONE_NOT_FOUND');
  }

  const approval = await repository.findMilestoneApproval(milestoneId, approvalId);
  if (!approval) throw ApiError.notFound('Approval', 'APPROVAL_NOT_FOUND');
  if (approval.status !== 'pending') {
    throw ApiError.conflict('This approval has already been decided', 'INVALID_APPROVAL_STATE');
  }
  if (Number(approval.approver_id) !== Number(caller.id)) {
    throw ApiError.forbidden('Only the nominated approver can decide this request', 'NOT_APPROVER');
  }

  const status = decision === 'approve' ? 'approved' : 'rejected';
  const changed = await repository.decideMilestoneApproval({
    approvalId,
    status,
    decisionNote: note ?? null,
  });
  if (!changed) {
    throw ApiError.conflict('This approval has already been decided', 'INVALID_APPROVAL_STATE');
  }

  await repository.setMilestoneStatus(
    milestoneId,
    status === 'approved' ? 'completed' : 'rejected'
  );

  const requester = await db.queryOne(
    'SELECT id, name, email FROM users WHERE id = ? LIMIT 1',
    [approval.requested_by]
  );

  await auditTrail.record({
    actorId: Number(caller.id),
    action: status === 'approved' ? 'milestone_approval_approved' : 'milestone_approval_rejected',
    entityType: 'project_milestone',
    entityId: Number(milestoneId),
    oldValues: { status: 'pending_approval' },
    newValues: {
      approvalId: Number(approvalId),
      approvalStatus: status,
      milestoneStatus: status === 'approved' ? 'completed' : 'rejected',
      decisionNote: note ?? null,
    },
    req,
  });
  await audit.record({
    userId: caller.id,
    action: status === 'approved' ? audit.ACTIONS.APPROVAL_APPROVED : audit.ACTIONS.APPROVAL_REJECTED,
    description: `Milestone "${milestone.name}" approval ${status}`,
  });

  if (requester) {
    await notifications.notifyMilestoneApprovalResult({
      milestone: toMilestone(await repository.findMilestone(milestoneId)),
      project: toProject(project),
      requester,
      approver: caller,
      approved: status === 'approved',
      note: note ?? null,
      approvalId,
    });
  }

  realtime.emitToProject(Number(projectId), 'project:updated', {
    action: 'milestone_approval_decided',
    milestoneId: Number(milestoneId),
    approvalId: Number(approvalId),
    status,
    actorId: caller.id,
  });

  return toMilestoneApproval(await repository.findMilestoneApproval(milestoneId, approvalId));
}

module.exports = {
  STATUSES,
  PRIORITIES,
  PROJECT_ROLES,
  MILESTONE_STATUSES,
  toProject,
  toMember,
  toLegacyProject,
  listProjects,
  getProject,
  createProject,
  updateProject,
  archiveProject,
  restoreProject,
  listMembers,
  addMember,
  removeMember,
  stats: () => repository.stats(),
  upcomingDeadlines: (days, limit) => repository.upcomingDeadlines(days, limit),
  listMilestones,
  createMilestone,
  updateMilestone,
  deleteMilestone,
  requestMilestoneApproval,
  decideMilestoneApproval,
};
