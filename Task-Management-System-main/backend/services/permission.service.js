'use strict';

/**
 * Database-backed permission catalogue.
 *
 * Phase 2 moved the authoritative role/permission data into `roles`,
 * `permissions` and `role_permissions`. This service is the only consumer that
 * reads that catalogue for authorization decisions, so route files stay free
 * of role lists and a permission change is a data change.
 *
 * The cache is intentionally short-lived. Authorization is on the hot path and
 * a SQLite query per request would be wasteful; a 60 second TTL means a
 * revoked grant takes effect quickly without a restart.
 */

const db = require('../config/database');
const logger = require('../config/logger');

const CANONICAL_ROLES = Object.freeze([
  'system_admin',
  'organization_manager',
  'project_manager',
  'team_leader',
  'employee',
  'viewer',
]);

const ROLE_ALIASES = Object.freeze({
  admin: 'system_admin',
  task_manager: 'project_manager',
  viewer: 'viewer',
});

const RANK = Object.freeze({
  system_admin: 1,
  organization_manager: 2,
  project_manager: 3,
  team_leader: 4,
  employee: 5,
  viewer: 6,
});

const CACHE_TTL_MS = 60_000;

let cache = null;
let cacheExpiresAt = 0;
let loading = null;

function canonicalRole(role) {
  if (!role) return null;
  return ROLE_ALIASES[role] || role;
}

function isCanonicalRole(role) {
  return CANONICAL_ROLES.includes(role);
}

function rankOf(role) {
  return RANK[canonicalRole(role)] ?? 99;
}

async function load() {
  const rows = await db.query('SELECT role_code, permission_code FROM role_permissions');

  const map = new Map();
  for (const row of rows) {
    if (!map.has(row.role_code)) map.set(row.role_code, new Set());
    map.get(row.role_code).add(row.permission_code);
  }

  cache = map;
  cacheExpiresAt = Date.now() + CACHE_TTL_MS;
  return map;
}

/** Ensure the catalogue is loaded; safe to call from every request. */
async function ready() {
  if (cache && Date.now() < cacheExpiresAt) return cache;
  if (!loading) {
    loading = load()
      .catch((error) => {
        logger.error('permission.load.failed', { message: error.message });
        // Keep the previous cache on a transient failure; if there is none, an
        // empty map fails closed rather than granting everything.
        return cache || new Map();
      })
      .finally(() => {
        loading = null;
      });
  }
  return loading;
}

/** Force a reload after a role/permission mutation. */
async function refresh() {
  cache = null;
  cacheExpiresAt = 0;
  return ready();
}

async function permissionsFor(role) {
  await ready();
  const code = canonicalRole(role);
  const set = cache?.get(code) || cache?.get(role);
  return set ? [...set] : [];
}

/**
 * Synchronous check against an already-loaded catalogue.
 *
 * `user.permissions` is populated by the authentication middleware for the
 * current request, which avoids re-reading the cache for every policy check.
 */
function can(user, permission) {
  if (!user || !user.role) return false;

  let granted;
  if (Array.isArray(user.permissions) || user.permissions instanceof Set) {
    granted = user.permissions;
  } else {
    const code = canonicalRole(user.role);
    granted = cache?.get(code) || cache?.get(user.role) || [];
  }

  const has = (value) =>
    Array.isArray(granted) ? granted.includes(value) : granted.has(value);

  if (has('*') || has(permission)) return true;

  // A grant of `task:read:any` implies `task:read:own`, but never the reverse.
  if (permission.endsWith(':own')) {
    return has(permission.replace(':own', ':any'));
  }
  return false;
}

async function check(user, permission) {
  await ready();
  return can(user, permission);
}

/**
 * Role assignment policy.
 *
 * Nobody can create a role more privileged than their own. Only a system
 * administrator can create another system administrator.
 */
function canAssignRole(actorRole, targetRole) {
  const actor = canonicalRole(actorRole);
  const target = canonicalRole(targetRole);

  if (!isCanonicalRole(actor) || !isCanonicalRole(target)) return false;
  if (actor === 'system_admin') return true;
  if (target === 'system_admin') return false;

  return rankOf(target) >= rankOf(actor);
}

function canManageUser(actorRole, targetRole) {
  const actor = canonicalRole(actorRole);
  const target = canonicalRole(targetRole);
  if (actor === 'system_admin') return true;
  if (!isCanonicalRole(actor) || !isCanonicalRole(target)) return false;
  if (target === 'system_admin') return false;
  return rankOf(target) >= rankOf(actor);
}

module.exports = {
  CANONICAL_ROLES,
  ROLE_ALIASES,
  RANK,
  canonicalRole,
  isCanonicalRole,
  rankOf,
  ready,
  refresh,
  permissionsFor,
  can,
  check,
  canAssignRole,
  canManageUser,
};
