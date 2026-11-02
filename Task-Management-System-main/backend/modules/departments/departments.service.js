'use strict';

/** Department business logic. */

const db = require('../../config/database');
const ApiError = require('../../utils/ApiError');
const auditTrail = require('../../services/audit-trail.service');
const permissionService = require('../../services/permission.service');
const repository = require('./departments.repository');

function toDepartment(row) {
  return {
    id: Number(row.id),
    name: row.name,
    code: row.code ?? null,
    description: row.description ?? null,
    managerId: row.manager_id === null || row.manager_id === undefined
      ? null
      : Number(row.manager_id),
    managerName: row.manager_name ?? null,
    managerEmail: row.manager_email ?? null,
    parentId: row.parent_id === null || row.parent_id === undefined
      ? null
      : Number(row.parent_id),
    parentName: row.parent_name ?? null,
    isActive: Boolean(row.is_active),
    memberCount: Number(row.member_count || 0),
    teamCount: Number(row.team_count || 0),
    childCount: Number(row.child_count || 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toLegacyDepartment(row) {
  return {
    id: Number(row.id),
    name: row.name,
    code: row.code ?? null,
    description: row.description ?? null,
    manager_id: row.manager_id ?? null,
    manager_name: row.manager_name ?? null,
    parent_id: row.parent_id ?? null,
    parent_name: row.parent_name ?? null,
    is_active: Number(row.is_active),
    member_count: Number(row.member_count || 0),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

async function assertManager(managerId) {
  if (managerId === null || managerId === undefined) return null;
  const row = await db.queryOne(
    'SELECT id, name, is_active FROM users WHERE id = ? LIMIT 1',
    [managerId]
  );
  if (!row) throw ApiError.badRequest('Manager not found', undefined, 'MANAGER_NOT_FOUND');
  if (!Number(row.is_active)) {
    throw ApiError.badRequest('The selected manager is inactive', undefined, 'MANAGER_INACTIVE');
  }
  return row;
}

async function assertParent(id, parentId) {
  if (parentId === null || parentId === undefined) return null;
  const row = await repository.findRaw(parentId);
  if (!row) throw ApiError.badRequest('Parent department not found', undefined, 'PARENT_NOT_FOUND');
  if (!Number(row.is_active)) {
    throw ApiError.badRequest('The parent department is inactive', undefined, 'PARENT_INACTIVE');
  }
  if (id && (await repository.wouldCreateCycle(id, parentId))) {
    throw ApiError.badRequest(
      'That parent would create a loop in the department hierarchy',
      undefined,
      'DEPARTMENT_CYCLE'
    );
  }
  return row;
}

async function listDepartments(query) {
  return repository.list(query);
}

async function getDepartment(id) {
  const row = await repository.findById(id);
  if (!row) throw ApiError.notFound('Department', 'DEPARTMENT_NOT_FOUND');
  return row;
}

async function createDepartment(input, actor, req) {
  if (await repository.nameExists(input.name)) {
    throw ApiError.conflict('A department with that name already exists', 'DEPARTMENT_NAME_TAKEN');
  }
  if (input.code && (await repository.codeExists(input.code))) {
    throw ApiError.conflict('That department code is already in use', 'DEPARTMENT_CODE_TAKEN');
  }

  await assertManager(input.manager_id);
  await assertParent(null, input.parent_id);

  let row;
  try {
    row = await repository.create({
      name: input.name,
      code: input.code,
      description: input.description,
      managerId: input.manager_id ?? null,
      parentId: input.parent_id ?? null,
      isActive: input.is_active !== false,
    });
  } catch (error) {
    if (/UNIQUE constraint failed/i.test(error.message || '')) {
      throw ApiError.conflict('That department already exists', 'DEPARTMENT_TAKEN');
    }
    throw error;
  }

  await auditTrail.record({
    actorId: actor.id,
    action: 'department_created',
    entityType: 'department',
    entityId: Number(row.id),
    newValues: {
      name: row.name,
      code: row.code,
      managerId: row.manager_id,
      parentId: row.parent_id,
    },
    req,
  });

  return toDepartment(row);
}

async function updateDepartment(id, changes, actor, req) {
  const existing = await repository.findRaw(id);
  if (!existing) throw ApiError.notFound('Department', 'DEPARTMENT_NOT_FOUND');

  if (changes.name && changes.name !== existing.name) {
    if (await repository.nameExists(changes.name, { excludeId: id })) {
      throw ApiError.conflict('A department with that name already exists', 'DEPARTMENT_NAME_TAKEN');
    }
  }
  if (changes.code && changes.code !== existing.code) {
    if (await repository.codeExists(changes.code, { excludeId: id })) {
      throw ApiError.conflict('That department code is already in use', 'DEPARTMENT_CODE_TAKEN');
    }
  }

  if (changes.manager_id !== undefined) await assertManager(changes.manager_id);
  if (changes.parent_id !== undefined) await assertParent(id, changes.parent_id);

  const persisted = {};
  if (changes.name !== undefined) persisted.name = changes.name;
  if (changes.code !== undefined) persisted.code = changes.code;
  if (changes.description !== undefined) persisted.description = changes.description;
  if (changes.manager_id !== undefined) persisted.manager_id = changes.manager_id;
  if (changes.parent_id !== undefined) persisted.parent_id = changes.parent_id;
  if (changes.is_active !== undefined) persisted.is_active = changes.is_active ? 1 : 0;

  let row;
  try {
    row = await repository.update(id, persisted);
  } catch (error) {
    if (/UNIQUE constraint failed/i.test(error.message || '')) {
      throw ApiError.conflict('That department already exists', 'DEPARTMENT_TAKEN');
    }
    throw error;
  }

  await auditTrail.record({
    actorId: actor.id,
    action: 'department_updated',
    entityType: 'department',
    entityId: Number(id),
    oldValues: {
      name: existing.name,
      code: existing.code,
      managerId: existing.manager_id,
      parentId: existing.parent_id,
      isActive: Boolean(existing.is_active),
    },
    newValues: persisted,
    req,
  });

  return toDepartment(row);
}

async function deleteDepartment(id, actor, req) {
  const existing = await repository.findRaw(id);
  if (!existing) throw ApiError.notFound('Department', 'DEPARTMENT_NOT_FOUND');

  if (await repository.countActiveChildren(id)) {
    throw ApiError.conflict(
      'Move or deactivate child departments before deactivating this one',
      'DEPARTMENT_HAS_CHILDREN'
    );
  }

  // Soft delete: users and teams keep their historical link, but the
  // department disappears from assignment pickers.
  await repository.deactivate(id);

  await auditTrail.record({
    actorId: actor.id,
    action: 'department_deactivated',
    entityType: 'department',
    entityId: Number(id),
    oldValues: { name: existing.name, isActive: Boolean(existing.is_active) },
    newValues: { isActive: false },
    req,
  });

  return { id: Number(id), deactivated: true };
}

async function listMembers(id) {
  await getDepartment(id);
  const rows = await repository.listMembers(id);

  return rows.map((row) => ({
    id: Number(row.id),
    name: row.name,
    email: row.email,
    role: permissionService.canonicalRole(row.role),
    avatar: row.avatar ?? null,
    isActive: Boolean(row.is_active),
    jobTitle: row.job_title ?? null,
    employeeCode: row.employee_code ?? null,
    capacityHoursPerWeek: Number(row.capacity_hours_per_week || 40),
  }));
}

async function listTeams(id) {
  await getDepartment(id);
  return (await repository.listTeams(id)).map((row) => ({
    id: Number(row.id),
    name: row.name,
    description: row.description ?? null,
    leaderId: row.leader_id === null ? null : Number(row.leader_id),
    leaderName: row.leader_name ?? null,
    memberCount: Number(row.member_count || 0),
  }));
}

async function addMember(id, userId, actor, req) {
  const department = await getDepartment(id);
  const user = await db.queryOne(
    'SELECT id, name, is_active, department_id FROM users WHERE id = ? LIMIT 1',
    [userId]
  );
  if (!user) throw ApiError.badRequest('That user does not exist', undefined, 'INVALID_USER');
  if (!Number(user.is_active)) {
    throw ApiError.badRequest('That user is deactivated', undefined, 'INACTIVE_USER');
  }

  await repository.setUserDepartment(userId, id);

  await auditTrail.record({
    actorId: actor.id,
    action: 'department_member_assigned',
    entityType: 'department',
    entityId: Number(id),
    oldValues: { userId: Number(userId), departmentId: user.department_id },
    newValues: { userId: Number(userId), departmentId: Number(id) },
    req,
  });

  return {
    departmentId: Number(id),
    userId: Number(userId),
    assigned: true,
    departmentName: department.name,
  };
}

async function removeMember(id, userId, actor, req) {
  const department = await repository.findRaw(id);
  if (!department) throw ApiError.notFound('Department', 'DEPARTMENT_NOT_FOUND');

  if (department.manager_id !== null && Number(department.manager_id) === Number(userId)) {
    throw ApiError.badRequest(
      'Reassign the department manager before removing them',
      undefined,
      'CANNOT_REMOVE_MANAGER'
    );
  }

  const user = await db.queryOne(
    'SELECT id, name, department_id FROM users WHERE id = ? LIMIT 1',
    [userId]
  );
  if (!user) throw ApiError.notFound('User', 'USER_NOT_FOUND');
  if (Number(user.department_id) !== Number(id)) {
    throw ApiError.notFound('Department membership', 'MEMBERSHIP_NOT_FOUND');
  }

  await repository.setUserDepartment(userId, null);

  await auditTrail.record({
    actorId: actor.id,
    action: 'department_member_removed',
    entityType: 'department',
    entityId: Number(id),
    oldValues: { userId: Number(userId), departmentId: Number(id) },
    req,
  });

  return { departmentId: Number(id), userId: Number(userId), removed: true };
}

module.exports = {
  toDepartment,
  toLegacyDepartment,
  listDepartments,
  getDepartment,
  createDepartment,
  updateDepartment,
  deleteDepartment,
  listMembers,
  listTeams,
  addMember,
  removeMember,
};
