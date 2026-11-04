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

module.exports = {
  STATUSES,
  PRIORITIES,
  PROJECT_ROLES,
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
};
