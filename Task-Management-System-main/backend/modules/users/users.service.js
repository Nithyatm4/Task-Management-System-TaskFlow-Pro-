'use strict';

/** Business logic for user administration. */

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const config = require('../../config');
const ApiError = require('../../utils/ApiError');
const audit = require('../../services/audit.service');
const auditTrail = require('../../services/audit-trail.service');
const permissionService = require('../../services/permission.service');
const sessions = require('../auth/auth.repository');
const repository = require('./users.repository');

function sanitizeTimezone(timezone) {
  if (!timezone) return timezone;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(new Date());
    return timezone;
  } catch {
    throw ApiError.badRequest(
      'Unknown timezone. Use an IANA name such as Europe/London.',
      undefined,
      'INVALID_TIMEZONE'
    );
  }
}

function toPublicUser(row) {
  return {
    id: Number(row.id),
    name: row.name,
    email: row.email,
    role: permissionService.canonicalRole(row.role),
    avatar: row.avatar ?? null,
    departmentId: row.department_id === null || row.department_id === undefined
      ? null
      : Number(row.department_id),
    departmentName: row.department_name ?? null,
    managerId: row.manager_id === null || row.manager_id === undefined
      ? null
      : Number(row.manager_id),
    managerName: row.manager_name ?? null,
    employeeCode: row.employee_code ?? null,
    jobTitle: row.job_title ?? null,
    phone: row.phone ?? null,
    hireDate: row.hire_date ?? null,
    timezone: row.timezone ?? 'UTC',
    capacityHoursPerWeek:
      row.capacity_hours_per_week === null || row.capacity_hours_per_week === undefined
        ? 40
        : Number(row.capacity_hours_per_week),
    isActive: Boolean(row.is_active),
    mustChangePassword: Boolean(row.must_change_password),
    lastLoginAt: row.last_login_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Legacy row shape returned by the original GET /api/users. */
function toLegacyUser(row) {
  return {
    id: Number(row.id),
    name: row.name,
    email: row.email,
    role: permissionService.canonicalRole(row.role),
    avatar: row.avatar ?? null,
    is_active: Number(row.is_active),
    department_id: row.department_id === null || row.department_id === undefined
      ? null
      : Number(row.department_id),
    department_name: row.department_name ?? null,
    job_title: row.job_title ?? null,
    employee_code: row.employee_code ?? null,
    capacity_hours_per_week: Number(row.capacity_hours_per_week || 40),
    last_login_at: row.last_login_at ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function mapUniqueError(error) {
  if (!/UNIQUE constraint failed/i.test(error.message || '')) return error;
  if (/users\.email/i.test(error.message)) {
    return ApiError.conflict('An account with that email already exists', 'EMAIL_TAKEN');
  }
  if (/users\.employee_code/i.test(error.message)) {
    return ApiError.conflict('That employee code is already in use', 'EMPLOYEE_CODE_TAKEN');
  }
  return ApiError.conflict('That value is already in use', 'UNIQUE_CONSTRAINT');
}

async function assertDepartment(departmentId) {
  if (departmentId === null || departmentId === undefined) return null;
  const department = await repository.findActiveDepartment(departmentId);
  if (!department) {
    throw ApiError.badRequest('Department not found', undefined, 'DEPARTMENT_NOT_FOUND');
  }
  if (!Number(department.is_active)) {
    throw ApiError.badRequest('That department is inactive', undefined, 'DEPARTMENT_INACTIVE');
  }
  return department;
}

async function assertManager(userId, managerId) {
  if (managerId === null || managerId === undefined) return null;
  const manager = await repository.findById(managerId);
  if (!manager) {
    throw ApiError.badRequest('Manager not found', undefined, 'MANAGER_NOT_FOUND');
  }
  if (!Number(manager.is_active)) {
    throw ApiError.badRequest('The selected manager is inactive', undefined, 'MANAGER_INACTIVE');
  }
  if (userId && (await repository.wouldCreateManagerCycle(userId, managerId))) {
    throw ApiError.badRequest(
      'That reporting line would create a management cycle',
      undefined,
      'MANAGER_CYCLE'
    );
  }
  return manager;
}

async function listUsers(query) {
  const role = query.role ? permissionService.canonicalRole(query.role) : undefined;
  const { rows, total } = await repository.list({ ...query, role });
  return { users: rows, total };
}

async function listAssignable() {
  return repository.listAssignable();
}

async function getUser(id) {
  const row = await repository.findById(id);
  if (!row) throw ApiError.notFound('User', 'USER_NOT_FOUND');

  return {
    ...toPublicUser(row),
    permissions: await permissionService.permissionsFor(row.role),
  };
}

async function createUser(input, actor, req) {
  const role = permissionService.canonicalRole(input.role || 'viewer');

  if (!permissionService.canAssignRole(actor.role, role)) {
    throw ApiError.forbidden(
      `You cannot create an account with the ${role} role`,
      'ROLE_ESCALATION'
    );
  }

  const existing = await repository.findByEmail(input.email);
  if (existing) {
    throw ApiError.conflict('An account with that email already exists', 'EMAIL_TAKEN');
  }

  await assertDepartment(input.department_id);
  await assertManager(null, input.manager_id);

  const passwordHash = await bcrypt.hash(input.password, config.auth.bcryptRounds);

  let row;
  try {
    row = await repository.create({
      name: input.name,
      email: input.email,
      passwordHash,
      role,
      departmentId: input.department_id ?? null,
      managerId: input.manager_id ?? null,
      employeeCode: input.employee_code ?? null,
      jobTitle: input.job_title ?? null,
      phone: input.phone ?? null,
      hireDate: input.hire_date ?? null,
      timezone: sanitizeTimezone(input.timezone) ?? 'UTC',
      capacityHoursPerWeek: input.capacity_hours_per_week ?? 40,
      mustChangePassword: input.must_change_password !== false,
    });
  } catch (error) {
    throw mapUniqueError(error);
  }

  audit
    .record({
      userId: actor.id,
      action: audit.ACTIONS.USER_UPDATED,
      description: `Created account ${row.email} with role ${role}`,
    })
    .catch(() => {});

  await auditTrail.record({
    actorId: actor.id,
    action: 'user_created',
    entityType: 'user',
    entityId: Number(row.id),
    newValues: {
      name: row.name,
      email: row.email,
      role,
      departmentId: row.department_id,
      managerId: row.manager_id,
      jobTitle: row.job_title,
    },
    req,
  });

  return toPublicUser(row);
}

/**
 * Apply a partial update with the invariants the original endpoint lacked:
 *   - nobody can escalate their own privileges or deactivate themselves;
 *   - an administrator cannot remove their own administrative access;
 *   - the last active administrator cannot be demoted or deactivated;
 *   - role changes must stay within the actor's rank.
 */
async function updateUser(id, changes, actor, req) {
  const existing = await repository.findById(id);
  if (!existing) throw ApiError.notFound('User', 'USER_NOT_FOUND');

  if (!permissionService.canManageUser(actor.role, existing.role)) {
    throw ApiError.forbidden('You cannot manage a user with that role', 'ROLE_ESCALATION');
  }

  const nextRole = changes.role === undefined
    ? permissionService.canonicalRole(existing.role)
    : permissionService.canonicalRole(changes.role);
  const nextActive = Object.prototype.hasOwnProperty.call(changes, 'is_active')
    ? changes.is_active
    : Boolean(existing.is_active);

  if (!permissionService.canAssignRole(actor.role, nextRole)) {
    throw ApiError.forbidden(
      `You cannot assign the ${nextRole} role`,
      'ROLE_ESCALATION'
    );
  }

  const isSelf = Number(id) === Number(actor.id);
  if (isSelf && changes.role !== undefined && nextRole !== permissionService.canonicalRole(existing.role)) {
    throw ApiError.badRequest(
      'You cannot change your own role',
      undefined,
      'SELF_DEMOTION'
    );
  }
  if (isSelf && changes.is_active === false) {
    throw ApiError.badRequest(
      'You cannot deactivate your own account',
      undefined,
      'SELF_DEACTIVATION'
    );
  }

  const existingIsAdmin = ['system_admin', 'admin'].includes(existing.role);
  const losesAdmin = existingIsAdmin && (nextRole !== 'system_admin' || !nextActive);

  if (losesAdmin) {
    const remaining = await repository.countActiveAdmins(id);
    if (remaining === 0) {
      throw ApiError.conflict(
        'This is the last active administrator; the platform would become unmanageable',
        'LAST_ADMIN'
      );
    }
  }

  if (changes.email && changes.email !== existing.email) {
    const clash = await repository.findByEmail(changes.email);
    if (clash) throw ApiError.conflict('An account with that email already exists', 'EMAIL_TAKEN');
  }

  if (changes.department_id !== undefined) {
    await assertDepartment(changes.department_id);
  }
  if (changes.manager_id !== undefined) {
    await assertManager(id, changes.manager_id);
  }

  const persisted = {};
  if (changes.name !== undefined) persisted.name = changes.name;
  if (changes.email !== undefined) persisted.email = changes.email;
  if (changes.role !== undefined) persisted.role = nextRole;
  if (changes.avatar !== undefined) persisted.avatar = changes.avatar;
  if (changes.is_active !== undefined) persisted.is_active = changes.is_active ? 1 : 0;
  if (changes.department_id !== undefined) persisted.department_id = changes.department_id;
  if (changes.manager_id !== undefined) persisted.manager_id = changes.manager_id;
  if (changes.employee_code !== undefined) persisted.employee_code = changes.employee_code;
  if (changes.job_title !== undefined) persisted.job_title = changes.job_title;
  if (changes.phone !== undefined) persisted.phone = changes.phone;
  if (changes.hire_date !== undefined) persisted.hire_date = changes.hire_date;
  if (changes.timezone !== undefined) {
    persisted.timezone = sanitizeTimezone(changes.timezone) ?? 'UTC';
  }
  if (changes.capacity_hours_per_week !== undefined) {
    persisted.capacity_hours_per_week = changes.capacity_hours_per_week;
  }
  if (changes.must_change_password !== undefined) {
    persisted.must_change_password = changes.must_change_password ? 1 : 0;
  }

  let row;
  try {
    row = await repository.update(id, persisted);
  } catch (error) {
    throw mapUniqueError(error);
  }

  // A role change or deactivation must invalidate existing sessions; otherwise a
  // demoted user keeps a token that still carries the old role claim.
  if (
    changes.role !== undefined ||
    (changes.is_active !== undefined && changes.is_active === false)
  ) {
    await sessions.revokeAllSessions(id, { reason: 'account_updated' });
  }

  audit
    .record({
      userId: actor.id,
      action: audit.ACTIONS.USER_UPDATED,
      description: `Updated ${existing.email}`,
    })
    .catch(() => {});

  await auditTrail.record({
    actorId: actor.id,
    action: 'user_updated',
    entityType: 'user',
    entityId: Number(id),
    oldValues: {
      name: existing.name,
      email: existing.email,
      role: permissionService.canonicalRole(existing.role),
      isActive: Boolean(existing.is_active),
      departmentId: existing.department_id,
      managerId: existing.manager_id,
      capacityHoursPerWeek: existing.capacity_hours_per_week,
    },
    newValues: persisted,
    req,
  });

  // `user_updated` carries old/new values already, but a role change is the
  // single most privilege-sensitive event in the product. Give it its own
  // action so it can be filtered and alerted on directly.
  if (
    changes.role !== undefined &&
    nextRole !== permissionService.canonicalRole(existing.role)
  ) {
    await auditTrail.record({
      actorId: actor.id,
      action: 'user_role_changed',
      entityType: 'user',
      entityId: Number(id),
      oldValues: { role: permissionService.canonicalRole(existing.role) },
      newValues: { role: nextRole },
      req,
    });
  }

  return toPublicUser(row);
}

/**
 * Deactivate a user.
 *
 * The original endpoint issued a hard DELETE. Because `tasks.created_by` is
 * `ON DELETE CASCADE`, that silently destroyed every task the user had created,
 * together with their comments, attachments and audit history (SEC-10).
 * Deactivation revokes access immediately without destroying data.
 */
async function deleteUser(id, actor, req) {
  const existing = await repository.findById(id);
  if (!existing) throw ApiError.notFound('User', 'USER_NOT_FOUND');

  if (Number(id) === Number(actor.id)) {
    throw ApiError.badRequest('You cannot delete your own account', undefined, 'SELF_DELETE');
  }
  if (!permissionService.canManageUser(actor.role, existing.role)) {
    throw ApiError.forbidden('You cannot manage a user with that role', 'ROLE_ESCALATION');
  }

  if (['system_admin', 'admin'].includes(existing.role) && Number(existing.is_active)) {
    const remaining = await repository.countActiveAdmins(id);
    if (remaining === 0) {
      throw ApiError.conflict('Cannot deactivate the last active administrator', 'LAST_ADMIN');
    }
  }

  await repository.deactivate(id);
  await sessions.revokeAllSessions(id, { reason: 'account_deactivated' });

  audit
    .record({
      userId: actor.id,
      action: audit.ACTIONS.USER_DELETED,
      description: `Deactivated account ${existing.email} (${existing.name})`,
    })
    .catch(() => {});

  await auditTrail.record({
    actorId: actor.id,
    action: 'user_deactivated',
    entityType: 'user',
    entityId: Number(id),
    oldValues: { isActive: Boolean(existing.is_active) },
    newValues: { isActive: false },
    req,
  });

  return { id: Number(id), deactivated: true };
}

/**
 * Administrator-initiated reset. The temporary password is returned exactly
 * once and never logged; the account must change it at next sign-in.
 */
async function resetUserPassword(id, actor, req) {
  const existing = await repository.findById(id);
  if (!existing) throw ApiError.notFound('User', 'USER_NOT_FOUND');

  if (!permissionService.canManageUser(actor.role, existing.role)) {
    throw ApiError.forbidden('You cannot manage a user with that role', 'ROLE_ESCALATION');
  }

  // Avoid ambiguous characters when an administrator reads the value aloud.
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const bytes = crypto.randomBytes(16);
  let temporaryPassword = '';
  for (let index = 0; index < 16; index += 1) {
    temporaryPassword += alphabet[bytes[index] % alphabet.length];
  }
  temporaryPassword = `Tf-${temporaryPassword}`;

  const passwordHash = await bcrypt.hash(temporaryPassword, config.auth.bcryptRounds);
  await repository.setPassword(id, passwordHash, { mustChangePassword: true });
  await sessions.revokeAllSessions(id, { reason: 'admin_password_reset' });
  await sessions.invalidateResetTokens(id);

  await auditTrail.record({
    actorId: actor.id,
    action: 'password_reset_by_admin',
    entityType: 'user',
    entityId: Number(id),
    req,
  });

  return {
    userId: Number(id),
    temporaryPassword,
    mustChangePassword: true,
    message: 'Share this temporary password through a secure channel. It is shown once.',
  };
}

async function getUserActivity(id, { limit = 50, offset = 0 } = {}) {
  const user = await repository.findById(id);
  if (!user) throw ApiError.notFound('User', 'USER_NOT_FOUND');

  const rows = await audit.list({ userId: id, limit, offset });
  return rows.map((row) => ({
    id: Number(row.id),
    action: row.action,
    description: row.description,
    taskId: row.task_id === null ? null : Number(row.task_id),
    taskTitle: row.task_title ?? null,
    createdAt: row.created_at,
  }));
}

module.exports = {
  toPublicUser,
  toLegacyUser,
  listUsers,
  listAssignable,
  getUser,
  createUser,
  updateUser,
  deleteUser,
  resetUserPassword,
  getUserActivity,
};
