'use strict';

/**
 * Authentication middleware.
 *
 * Security properties:
 *   - the user is re-loaded from the database on every request, so a demoted,
 *     deactivated or deleted account loses access immediately;
 *   - the role comes from the database row, never from the token payload;
 *   - every token carries a `jti` that must match a live `user_sessions` row,
 *     which is what makes logout and "revoke all sessions" real;
 *   - the signing algorithm is pinned, issuer/audience are verified.
 */

const jwt = require('jsonwebtoken');
const config = require('../config');
const db = require('../config/database');
const ApiError = require('../utils/ApiError');
const logger = require('../config/logger');
const permissionService = require('../services/permission.service');
const sessions = require('../modules/auth/auth.repository');

const BEARER = /^Bearer\s+(.+)$/i;

function extractToken(req) {
  const header = req.get('authorization');
  if (!header) return null;
  const match = BEARER.exec(header.trim());
  return match ? match[1].trim() : null;
}

function verify(token) {
  try {
    return jwt.verify(token, config.auth.jwtSecret, {
      algorithms: ['HS256'],
      issuer: config.auth.jwtIssuer,
      audience: config.auth.jwtAudience,
    });
  } catch (error) {
    if (error.name === 'TokenExpiredError') {
      throw ApiError.unauthorized('Your session has expired. Please sign in again.', 'TOKEN_EXPIRED');
    }
    throw ApiError.unauthorized('Invalid authentication token', 'TOKEN_INVALID');
  }
}

/**
 * Load the live user record for a token subject.
 * @returns {Promise<object|null>}
 */
async function loadActiveUser(userId) {
  const rows = await db.query(
    `SELECT id, name, email, role, avatar, is_active, must_change_password,
            department_id, job_title, timezone
       FROM users WHERE id = ? LIMIT 1`,
    [userId]
  );
  if (!rows.length) return null;
  const user = rows[0];
  if (!Number(user.is_active)) return null;
  return user;
}

/**
 * Verify a JWT and its server-side session, then build `req.user`.
 * Throws ApiError on any failure.
 */
async function resolveRequestUser(token) {
  const payload = verify(token);

  if (!payload.jti) {
    throw ApiError.unauthorized('This token predates session tracking. Sign in again.', 'SESSION_INVALID');
  }

  const session = await sessions.findSession(payload.jti);
  if (!session) {
    throw ApiError.unauthorized('This session no longer exists. Sign in again.', 'SESSION_INVALID');
  }
  if (session.revoked_at) {
    throw ApiError.unauthorized('This session has been revoked. Sign in again.', 'SESSION_REVOKED');
  }
  if (new Date(session.expires_at).getTime() <= Date.now()) {
    throw ApiError.unauthorized('Your session has expired. Please sign in again.', 'TOKEN_EXPIRED');
  }

  const user = await loadActiveUser(payload.sub);
  if (!user) {
    throw ApiError.unauthorized('This account is no longer active', 'ACCOUNT_INACTIVE');
  }

  const permissions = await permissionService.permissionsFor(user.role);

  // Best-effort activity timestamp; never fail a request because of it.
  sessions
    .touchSession(payload.jti, config.auth.sessionTouchMinutes)
    .catch((error) => logger.warn('session.touch.failed', { message: error.message }));

  return {
    user: {
      id: Number(user.id),
      name: user.name,
      email: user.email,
      role: user.role,
      avatar: user.avatar,
      departmentId: user.department_id === null ? null : Number(user.department_id),
      jobTitle: user.job_title ?? null,
      timezone: user.timezone,
      mustChangePassword: Boolean(user.must_change_password),
      permissions,
    },
    session,
    claims: payload,
  };
}

/** Require a valid token. Populates `req.user` with the live database row. */
async function authenticate(req, res, next) {
  try {
    const token = extractToken(req);
    if (!token) {
      throw ApiError.unauthorized('Authentication required. Provide a Bearer token.', 'TOKEN_MISSING');
    }

    const resolved = await resolveRequestUser(token);
    req.user = resolved.user;
    req.session = resolved.session;
    req.tokenClaims = resolved.claims;

    return next();
  } catch (error) {
    return next(error);
  }
}

/** Populate `req.user` when a valid token is present, but never reject. */
async function optionalAuthenticate(req, res, next) {
  const token = extractToken(req);
  if (!token) return next();

  try {
    const resolved = await resolveRequestUser(token);
    req.user = resolved.user;
    req.session = resolved.session;
    req.tokenClaims = resolved.claims;
  } catch {
    // An invalid token on an optional route is simply treated as anonymous.
  }
  return next();
}

/** Sign an access token. `jti` must match the persisted session row. */
function signAccessToken(user, jti) {
  return jwt.sign(
    {
      sub: String(user.id),
      role: user.role,
      name: user.name,
      jti,
    },
    config.auth.jwtSecret,
    {
      algorithm: 'HS256',
      expiresIn: config.auth.jwtExpiresIn,
      issuer: config.auth.jwtIssuer,
      audience: config.auth.jwtAudience,
    }
  );
}

/** The ISO expiry persisted alongside a freshly issued JWT. */
function expiresAtFor(token) {
  const decoded = jwt.decode(token);
  return new Date(decoded.exp * 1000).toISOString();
}

module.exports = {
  authenticate,
  optionalAuthenticate,
  resolveRequestUser,
  signAccessToken,
  expiresAtFor,
  loadActiveUser,
};
