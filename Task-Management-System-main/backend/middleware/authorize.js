'use strict';

/**
 * Authorisation middleware backed by the Phase 2 permission catalogue.
 *
 * Layers:
 *   1. `requireRole` / `requirePermission` — coarse "may this kind of user do
 *      this at all?"
 *   2. resource-level guards in each module's policy file — "may this specific
 *      user act on this specific row?"
 *
 * Permission data comes from `role_permissions`, loaded by permission.service.
 * A route never hard-codes a role list unless the rule is genuinely about
 * identity (for example "only a system administrator may read the audit log").
 */

const ApiError = require('../utils/ApiError');
const permissionService = require('../services/permission.service');

const requireAdmin = requireRole('system_admin');
const requireManager = requireRole(
  'system_admin',
  'organization_manager',
  'project_manager'
);

function can(user, permission) {
  return permissionService.can(user, permission);
}

function canAny(user, permissions) {
  return permissions.some((permission) => can(user, permission));
}

/** Require one of the given canonical roles (legacy aliases are normalised). */
function requireRole(...roles) {
  const allowed = roles.flat().map((role) => permissionService.canonicalRole(role));

  return async function roleGuard(req, res, next) {
    try {
      if (!req.user) throw ApiError.unauthorized();

      await permissionService.ready();
      const role = permissionService.canonicalRole(req.user.role);

      if (!allowed.includes(role)) {
        throw ApiError.forbidden(
          `This action requires one of these roles: ${allowed.join(', ')}`,
          'ROLE_REQUIRED'
        );
      }
      return next();
    } catch (error) {
      return next(error);
    }
  };
}

/** Require a named permission from the database catalogue. */
function requirePermission(permission) {
  return async function permissionGuard(req, res, next) {
    try {
      if (!req.user) throw ApiError.unauthorized();

      const allowed = await permissionService.check(req.user, permission);
      if (!allowed) {
        throw ApiError.forbidden(`Missing permission: ${permission}`, 'PERMISSION_DENIED');
      }
      return next();
    } catch (error) {
      return next(error);
    }
  };
}

/** Require at least one of several permissions. */
function requireAnyPermission(...permissions) {
  const list = permissions.flat();
  return async function permissionGuard(req, res, next) {
    try {
      if (!req.user) throw ApiError.unauthorized();
      await permissionService.ready();

      if (!canAny(req.user, list)) {
        throw ApiError.forbidden(
          `Missing one of these permissions: ${list.join(', ')}`,
          'PERMISSION_DENIED'
        );
      }
      return next();
    } catch (error) {
      return next(error);
    }
  };
}

/**
 * Allow a system administrator or the user whose id is returned by
 * `resolveTargetId`. Used for self-service endpoints.
 */
function requireSelfOrAdmin(resolveTargetId) {
  return async function selfGuard(req, res, next) {
    try {
      if (!req.user) throw ApiError.unauthorized();
      await permissionService.ready();

      if (can(req.user, '*')) return next();

      const targetId = Number(resolveTargetId(req));
      if (Number.isFinite(targetId) && targetId === req.user.id) return next();

      throw ApiError.forbidden('You may only access your own resources', 'SELF_ONLY');
    } catch (error) {
      return next(error);
    }
  };
}

module.exports = {
  can,
  canAny,
  requireRole,
  requirePermission,
  requireAnyPermission,
  requireAdmin,
  requireManager,
  requireSelfOrAdmin,
};
