'use strict';

/** Team business logic. */

const db = require('../../config/database');
const ApiError = require('../../utils/ApiError');
const audit = require('../../services/audit.service');
const auditTrail = require('../../services/audit-trail.service');
const permissionService = require('../../services/permission.service');
const repository = require('./teams.repository');

function toTeam(row) {
  return {
    id: Number(row.id),
    name: row.name,
    description: row.description ?? null,
    createdBy: Number(row.created_by),
    creatorName: row.creator_name ?? null,
    departmentId: row.department_id === null || row.department_id === undefined
      ? null
      : Number(row.department_id),
    departmentName: row.department_name ?? null,
    leaderId: row.leader_id === null || row.leader_id === undefined
      ? null
      : Number(row.leader_id),
    leaderName: row.leader_name ?? null,
    memberCount: Number(row.member_count || 0),
    createdAt: row.created_at,
  };
}

/** Legacy row shape from the original GET /api/teams. */
function toLegacyTeam(row) {
  return {
    id: Number(row.id),
    name: row.name,
    description: row.description ?? null,
    created_by: Number(row.created_by),
    created_at: row.created_at,
    creator_name: row.creator_name ?? null,
    department_id: row.department_id ?? null,
    department_name: row.department_name ?? null,
    leader_id: row.leader_id ?? null,
    leader_name: row.leader_name ?? null,
    member_count: Number(row.member_count || 0),
  };
}

async function assertDepartment(departmentId) {
  if (departmentId === null || departmentId === undefined) return null;
  const row = await db.queryOne(
    'SELECT id, name, is_active FROM departments WHERE id = ? LIMIT 1',
    [departmentId]
  );
  if (!row) throw ApiError.badRequest('Department not found', undefined, 'DEPARTMENT_NOT_FOUND');
  if (!Number(row.is_active)) {
    throw ApiError.badRequest('That department is inactive', undefined, 'DEPARTMENT_INACTIVE');
  }
  return row;
}

async function assertActiveUser(userId) {
  const row = await db.queryOne(
    'SELECT id, name, is_active FROM users WHERE id = ? LIMIT 1',
    [userId]
  );
  if (!row) throw ApiError.badRequest('That user does not exist', undefined, 'INVALID_USER');
  if (!Number(row.is_active)) {
    throw ApiError.badRequest('That user is deactivated', undefined, 'INACTIVE_USER');
  }
  return row;
}

async function validateMemberIds(memberIds) {
  const requested = Array.isArray(memberIds) ? [...new Set(memberIds.map(Number))] : [];
  if (!requested.length) return requested;

  const placeholders = requested.map(() => '?').join(',');
  const existing = await db.query(
    `SELECT id FROM users WHERE id IN (${placeholders}) AND is_active = 1`,
    requested
  );
  const valid = new Set(existing.map((row) => Number(row.id)));
  const invalid = requested.filter((id) => !valid.has(id));

  if (invalid.length) {
    throw ApiError.badRequest(
      `These user ids do not exist or are inactive: ${invalid.join(', ')}`,
      invalid.map((id) => ({ field: 'memberIds', message: `Unknown user ${id}` })),
      'INVALID_MEMBERS'
    );
  }
  return requested;
}

async function listTeams(query) {
  return repository.list(query);
}

async function getTeam(id) {
  const row = await repository.findById(id);
  if (!row) throw ApiError.notFound('Team', 'TEAM_NOT_FOUND');
  return row;
}

async function createTeam(input, actor, req) {
  if (await repository.nameExists(input.name)) {
    throw ApiError.conflict('A team with that name already exists', 'TEAM_NAME_TAKEN');
  }

  await assertDepartment(input.department_id);
  const leaderId = input.leader_id === undefined ? actor.id : input.leader_id;
  if (leaderId !== null) await assertActiveUser(leaderId);

  const requested = await validateMemberIds(input.memberIds);

  const teamId = await db.transaction(async () => {
    const id = await repository.create({
      name: input.name,
      description: input.description,
      createdBy: actor.id,
      departmentId: input.department_id ?? null,
      leaderId,
    });

    const members = new Set(requested);
    members.add(actor.id);
    if (leaderId !== null) members.add(leaderId);

    for (const userId of members) {
      await repository.addMember(id, userId);
    }
    return id;
  });

  await audit.record({
    userId: actor.id,
    action: audit.ACTIONS.TEAM_CREATED,
    description: `Team "${input.name}" was created`,
  });

  await auditTrail.record({
    actorId: actor.id,
    action: 'team_created',
    entityType: 'team',
    entityId: Number(teamId),
    newValues: {
      name: input.name,
      departmentId: input.department_id ?? null,
      leaderId,
      members: requested.length,
    },
    req,
  });

  return repository.findById(teamId);
}

async function updateTeam(id, changes, actor, req) {
  const existing = await repository.findRaw(id);
  if (!existing) throw ApiError.notFound('Team', 'TEAM_NOT_FOUND');

  if (changes.name && changes.name !== existing.name) {
    if (await repository.nameExists(changes.name, { excludeId: id })) {
      throw ApiError.conflict('A team with that name already exists', 'TEAM_NAME_TAKEN');
    }
  }

  if (changes.department_id !== undefined) {
    await assertDepartment(changes.department_id);
  }

  if (changes.leader_id !== undefined && changes.leader_id !== null) {
    await assertActiveUser(changes.leader_id);

    // A team leader is always a member. Add them rather than returning a
    // confusing validation error for an otherwise sensible request.
    await repository.addMember(id, changes.leader_id);
  }

  const persisted = {};
  if (changes.name !== undefined) persisted.name = changes.name;
  if (changes.description !== undefined) persisted.description = changes.description;
  if (changes.department_id !== undefined) persisted.department_id = changes.department_id;
  if (changes.leader_id !== undefined) persisted.leader_id = changes.leader_id;

  await repository.update(id, persisted);

  await auditTrail.record({
    actorId: actor.id,
    action: 'team_updated',
    entityType: 'team',
    entityId: Number(id),
    oldValues: {
      name: existing.name,
      departmentId: existing.department_id,
      leaderId: existing.leader_id,
    },
    newValues: persisted,
    req,
  });

  return repository.findById(id);
}

async function deleteTeam(id, actor, req) {
  const existing = await repository.findRaw(id);
  if (!existing) throw ApiError.notFound('Team', 'TEAM_NOT_FOUND');

  // `tasks.team_id` is ON DELETE SET NULL, so tasks survive with no team.
  await repository.remove(id);

  await audit.record({
    userId: actor.id,
    action: audit.ACTIONS.DELETED,
    description: `Team "${existing.name}" was deleted`,
  });

  await auditTrail.record({
    actorId: actor.id,
    action: 'team_deleted',
    entityType: 'team',
    entityId: Number(id),
    oldValues: { name: existing.name, departmentId: existing.department_id },
    req,
  });

  return { id, deleted: true };
}

async function listMembers(teamId) {
  const team = await getTeam(teamId);
  const rows = await repository.listMembers(teamId);

  return rows.map((row) => ({
    id: Number(row.id),
    name: row.name,
    email: row.email,
    role: permissionService.canonicalRole(row.role),
    avatar: row.avatar ?? null,
    isActive: Boolean(row.is_active),
    jobTitle: row.job_title ?? null,
    departmentId: row.department_id === null ? null : Number(row.department_id),
    departmentName: row.department_name ?? null,
    capacityHoursPerWeek: Number(row.capacity_hours_per_week || 40),
    joinedAt: row.joined_at,
    isLeader:
      team.leader_id !== null &&
      team.leader_id !== undefined &&
      Number(row.id) === Number(team.leader_id),
  }));
}

async function addMember(teamId, userId, actor, req) {
  await getTeam(teamId);
  const user = await assertActiveUser(userId);

  const added = await repository.addMember(teamId, userId);
  if (!added) throw ApiError.conflict('That user is already a member', 'ALREADY_MEMBER');

  await audit.record({
    userId: actor.id,
    action: audit.ACTIONS.TEAM_MEMBER_ADDED,
    description: `${user.name} joined team #${teamId}`,
  });

  await auditTrail.record({
    actorId: actor.id,
    action: 'team_member_added',
    entityType: 'team',
    entityId: Number(teamId),
    newValues: { userId: Number(userId) },
    req,
  });

  return { teamId: Number(teamId), userId: Number(userId), added: true };
}

async function removeMember(teamId, userId, actor, req) {
  const team = await repository.findRaw(teamId);
  if (!team) throw ApiError.notFound('Team', 'TEAM_NOT_FOUND');

  if (Number(userId) === Number(team.created_by)) {
    throw ApiError.badRequest(
      'The team creator cannot be removed from their own team',
      undefined,
      'CANNOT_REMOVE_CREATOR'
    );
  }
  if (team.leader_id !== null && Number(userId) === Number(team.leader_id)) {
    throw ApiError.badRequest(
      'Reassign the team leader before removing them',
      undefined,
      'CANNOT_REMOVE_LEADER'
    );
  }

  const removed = await repository.removeMember(teamId, userId);
  if (!removed) throw ApiError.notFound('Team membership', 'MEMBERSHIP_NOT_FOUND');

  await audit.record({
    userId: actor.id,
    action: audit.ACTIONS.TEAM_MEMBER_REMOVED,
    description: `User #${userId} left team "${team.name}"`,
  });

  await auditTrail.record({
    actorId: actor.id,
    action: 'team_member_removed',
    entityType: 'team',
    entityId: Number(teamId),
    oldValues: { userId: Number(userId) },
    req,
  });

  return { teamId: Number(teamId), userId: Number(userId), removed: true };
}

module.exports = {
  toTeam,
  toLegacyTeam,
  listTeams,
  getTeam,
  createTeam,
  updateTeam,
  deleteTeam,
  listMembers,
  addMember,
  removeMember,
};
