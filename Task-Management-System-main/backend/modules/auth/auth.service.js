'use strict';

/**
 * Authentication business logic.
 *
 * Note on hashing: the project brief says `bcrypt`, the existing code uses
 * `bcryptjs`. Both produce and verify the standard `$2a$`/`$2b$` hash format, so
 * they are interchangeable at rest — this build keeps `bcryptjs` so that every
 * password_hash already in the database keeps working and so that installs on
 * Windows do not require a native toolchain.
 */

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const config = require('../../config');
const db = require('../../config/database');
const ApiError = require('../../utils/ApiError');
const logger = require('../../config/logger');
const { signAccessToken, expiresAtFor } = require('../../middleware/auth');
const permissionService = require('../../services/permission.service');
const auditTrail = require('../../services/audit-trail.service');
const emailService = require('../../services/email.service');
const repository = require('./auth.repository');

function toPublicUser(row, permissions = []) {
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
    isActive: row.is_active === undefined ? true : Boolean(row.is_active),
    mustChangePassword: Boolean(row.must_change_password),
    lastLoginAt: row.last_login_at ?? null,
    permissions,
  };
}

/** Create the server-side session that makes a JWT revocable. */
async function issueSession(user, req) {
  const jti = crypto.randomUUID();
  const token = signAccessToken(user, jti);

  await repository.createSession({
    userId: Number(user.id),
    tokenId: jti,
    userAgent: req?.get?.('user-agent') ?? null,
    ipAddress: req?.ip ?? null,
    expiresAt: expiresAtFor(token),
  });

  return { token, jti };
}

function sanitizeTimezone(timezone) {
  if (!timezone) return timezone;
  try {
    // Throws RangeError for an unknown IANA zone.
    new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(new Date());
    return timezone;
  } catch {
    throw ApiError.badRequest('Unknown timezone. Use an IANA name such as Europe/London.', undefined, 'INVALID_TIMEZONE');
  }
}

/**
 * Register a new account.
 *
 * The role is forced to `viewer`. The original endpoint accepted any role from
 * the request body, which let an anonymous visitor register as an administrator
 * (SEC-01). Privileged accounts are created by an administrator through
 * POST /api/v1/users or by the seed script.
 */
async function register({ name, email, password }, req) {
  if (await repository.emailExists(email)) {
    throw ApiError.conflict('An account with that email already exists', 'EMAIL_TAKEN');
  }

  const passwordHash = await bcrypt.hash(password, config.auth.bcryptRounds);
  const role = 'viewer';

  const user = await repository.create({ name, email, passwordHash, role });
  const { token } = await issueSession(user, req);
  const permissions = await permissionService.permissionsFor(role);

  await auditTrail.record({
    actorId: Number(user.id),
    action: 'register',
    entityType: 'user',
    entityId: Number(user.id),
    newValues: { email: user.email, role },
    req,
  });

  logger.info('auth.registered', { userId: user.id, role });

  return { token, user: toPublicUser(user, permissions) };
}

async function login({ email, password }, req) {
  const row = await repository.findByEmail(email, { includeHash: true });

  // Same message and same timing shape for "no such user" and "wrong password".
  if (!row) {
    await bcrypt.compare(
      password,
      '$2a$10$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvalidin'
    );
    throw ApiError.unauthorized('Invalid email or password', 'INVALID_CREDENTIALS');
  }

  if (!Number(row.is_active)) {
    throw ApiError.forbidden('This account has been deactivated', 'ACCOUNT_DISABLED');
  }

  const matches = await bcrypt.compare(password, row.password_hash);
  if (!matches) {
    throw ApiError.unauthorized('Invalid email or password', 'INVALID_CREDENTIALS');
  }

  const { token } = await issueSession(row, req);
  await repository.updateLastLogin(row.id);

  const permissions = await permissionService.permissionsFor(row.role);
  const profile = await repository.findProfile(row.id);

  await auditTrail.record({
    actorId: Number(row.id),
    action: 'login',
    entityType: 'session',
    entityId: null,
    req,
  });

  logger.info('auth.login', { userId: row.id, role: row.role });

  return { token, user: toPublicUser(profile || row, permissions) };
}

async function getProfile(userId) {
  const row = await repository.findProfile(userId);
  if (!row) throw ApiError.notFound('User', 'USER_NOT_FOUND');

  const permissions = await permissionService.permissionsFor(row.role);

  return {
    ...toPublicUser(row, permissions),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * Self-service profile update. Role, department, capacity and active state are
 * deliberately excluded; those are administrative changes.
 */
async function updateProfile(userId, body, req) {
  const row = await repository.findProfile(userId);
  if (!row) throw ApiError.notFound('User', 'USER_NOT_FOUND');

  const fields = [];
  const params = [];
  const changes = {};

  if (body.name !== undefined) {
    fields.push('name = ?');
    params.push(body.name);
    changes.name = body.name;
  }
  if (body.phone !== undefined) {
    fields.push('phone = ?');
    params.push(body.phone || null);
    changes.phone = body.phone || null;
  }
  if (body.avatar !== undefined) {
    fields.push('avatar = ?');
    params.push(body.avatar || null);
    changes.avatar = body.avatar || null;
  }
  if (body.timezone !== undefined) {
    const timezone = sanitizeTimezone(body.timezone);
    fields.push('timezone = ?');
    params.push(timezone);
    changes.timezone = timezone;
  }

  if (!fields.length) return getProfile(userId);

  params.push(userId);
  await db.execute(
    `UPDATE users SET ${fields.join(', ')}, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`,
    params
  );

  await auditTrail.record({
    actorId: userId,
    action: 'profile_updated',
    entityType: 'user',
    entityId: userId,
    oldValues: { name: row.name, phone: row.phone, avatar: row.avatar, timezone: row.timezone },
    newValues: changes,
    req,
  });

  return getProfile(userId);
}

async function changePassword(userId, { currentPassword, newPassword }, { currentJti = null, req = null } = {}) {
  const row = await repository.findById(userId, { includeHash: true });
  if (!row) throw ApiError.notFound('User', 'USER_NOT_FOUND');

  const matches = await bcrypt.compare(currentPassword, row.password_hash);
  if (!matches) {
    throw ApiError.unauthorized('Current password is incorrect', 'WRONG_PASSWORD');
  }

  const passwordHash = await bcrypt.hash(newPassword, config.auth.bcryptRounds);
  await repository.updatePasswordHash(userId, passwordHash);
  await repository.revokeAllSessions(userId, {
    exceptTokenId: currentJti,
    reason: 'password_changed',
  });
  await repository.invalidateResetTokens(userId);

  await auditTrail.record({
    actorId: userId,
    action: 'password_changed',
    entityType: 'user',
    entityId: userId,
    req,
  });

  logger.info('auth.password_changed', { userId });

  return { changed: true, otherSessionsRevoked: true };
}

/**
 * Start a password reset. The response is always the same, whether the address
 * exists or not, so the endpoint cannot be used to enumerate accounts.
 */
async function forgotPassword(email, req) {
  const row = await repository.findByEmail(email);

  if (row && Number(row.is_active)) {
    const token = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const expiresAt = new Date(
      Date.now() + config.auth.resetTokenTtlMinutes * 60_000
    ).toISOString();

    await repository.invalidateResetTokens(row.id);
    await repository.createResetToken({
      userId: row.id,
      tokenHash,
      expiresAt,
      requestedIp: req?.ip ?? null,
    });

    await emailService.sendPasswordResetEmail({
      to: row.email,
      name: row.name,
      token,
      expiresMinutes: config.auth.resetTokenTtlMinutes,
    });

    await auditTrail.record({
      actorId: Number(row.id),
      action: 'password_reset_requested',
      entityType: 'user',
      entityId: Number(row.id),
      req,
    });

    logger.info('auth.password_reset_requested', { userId: row.id });
  } else {
    logger.info('auth.password_reset_ignored', { reason: row ? 'inactive' : 'unknown' });
  }

  return {
    sent: true,
    message: 'If an active account exists for that address, a reset link has been sent.',
  };
}

async function resetPassword({ token, password }) {
  const tokenHash = crypto.createHash('sha256').update(String(token)).digest('hex');
  const row = await repository.findResetToken(tokenHash);

  if (!row || row.used_at) {
    throw ApiError.badRequest('This reset link is invalid or has already been used.', undefined, 'RESET_TOKEN_INVALID');
  }
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    throw ApiError.badRequest('This reset link has expired. Request a new one.', undefined, 'RESET_TOKEN_EXPIRED');
  }
  if (!Number(row.is_active)) {
    throw ApiError.forbidden('This account is deactivated', 'ACCOUNT_DISABLED');
  }

  const passwordHash = await bcrypt.hash(password, config.auth.bcryptRounds);

  await db.transaction(async (connection) => {
    connection
      .prepare(
        `UPDATE users
            SET password_hash = ?, must_change_password = 0,
                updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
          WHERE id = ?`
      )
      .run(passwordHash, row.user_id);

    connection
      .prepare(
        `UPDATE password_reset_tokens
            SET used_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
          WHERE id = ?`
      )
      .run(row.id);

    connection
      .prepare(
        `UPDATE user_sessions
            SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
                revoked_reason = 'password_reset'
          WHERE user_id = ? AND revoked_at IS NULL`
      )
      .run(row.user_id);
  });

  await auditTrail.record({
    actorId: Number(row.user_id),
    action: 'password_reset_completed',
    entityType: 'user',
    entityId: Number(row.user_id),
  });

  logger.info('auth.password_reset_completed', { userId: row.user_id });

  return { reset: true };
}

// ── session management ──────────────────────────────────────────────────────

async function listSessions(userId, currentJti = null) {
  const rows = await repository.listSessions(userId);

  return rows.map((row) => ({
    id: Number(row.id),
    userAgent: row.user_agent ?? null,
    ipAddress: row.ip_address ?? null,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at ?? null,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at ?? null,
    revokedReason: row.revoked_reason ?? null,
    current: currentJti !== null && row.token_id === currentJti,
  }));
}

async function revokeSession(userId, sessionId, currentJti, req) {
  const session = await repository.findSessionById(sessionId, userId);
  if (!session) throw ApiError.notFound('Session', 'SESSION_NOT_FOUND');

  await repository.revokeSessionById(sessionId, userId, 'revoked_by_user');

  await auditTrail.record({
    actorId: userId,
    action: 'session_revoked',
    entityType: 'session',
    entityId: Number(sessionId),
    newValues: { current: session.token_id === currentJti, reason: 'revoked_by_user' },
    req,
  });

  return { revoked: true };
}

async function logout(userId, tokenId, req) {
  if (!tokenId) return { loggedOut: true };
  await repository.revokeSession(tokenId, 'logout');

  await auditTrail.record({
    actorId: userId,
    action: 'logout',
    entityType: 'session',
    entityId: null,
    req,
  });

  return { loggedOut: true };
}

async function logoutAll(userId, req) {
  const count = await repository.revokeAllSessions(userId, { reason: 'logout_all' });

  await auditTrail.record({
    actorId: userId,
    action: 'logout_all',
    entityType: 'session',
    entityId: null,
    newValues: { revokedSessions: count },
    req,
  });

  return { loggedOut: true, revokedSessions: count };
}

module.exports = {
  register,
  login,
  getProfile,
  updateProfile,
  changePassword,
  forgotPassword,
  resetPassword,
  listSessions,
  revokeSession,
  logout,
  logoutAll,
  issueSession,
  toPublicUser,
};
