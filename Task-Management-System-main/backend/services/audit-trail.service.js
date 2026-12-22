'use strict';

/**
 * Tamper-evident audit trail.
 *
 * `activity_logs` is the human-readable Phase 1 feed. `audit_logs` is the
 * durable, append-only record used for governance. Every row stores the hash of
 * the previous row plus a hash of its own canonical payload, forming a chain
 * that `verifyChain()` can re-check.
 *
 * Sensitive values must never be passed in `oldValues` / `newValues`: callers
 * are responsible for redaction (passwords, tokens, file contents).
 */

const crypto = require('crypto');
const db = require('../config/database');
const logger = require('../config/logger');

// Serialise appends: each row's prev_hash must be the previous row's
// record_hash, so two concurrent requests may never read the same tail.
let writeQueue = Promise.resolve();

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function stable(value) {
  if (value === undefined) return null;
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(stable);
  return Object.keys(value)
    .sort()
    .reduce((acc, key) => {
      acc[key] = stable(value[key]);
      return acc;
    }, {});
}

function requestContext(req) {
  if (!req) return {};
  return {
    ipAddress: req.ip || null,
    userAgent: req.get?.('user-agent') || null,
    requestId: req.id || null,
  };
}

/**
 * Append an audit record. Returns the inserted id, or null when the write is
 * best-effort and failed.
 *
 * @param {object} entry
 * @param {number|null} entry.actorId
 * @param {string} entry.action
 * @param {string} entry.entityType
 * @param {number|null} [entry.entityId]
 * @param {object|null} [entry.oldValues]
 * @param {object|null} [entry.newValues]
 * @param {object} [entry.req]
 * @param {boolean} [options.strict]
 */
async function appendEntry(entry, options = {}) {
  const {
    actorId = null,
    action,
    entityType,
    entityId = null,
    oldValues = null,
    newValues = null,
    req = null,
  } = entry;

  try {
    // Always read the tail from the database. A cached copy in this process
    // would go stale after a rolled-back transaction, and a second process
    // could have appended rows in the meantime.
    const previous = (
      await db.queryOne('SELECT record_hash FROM audit_logs ORDER BY id DESC LIMIT 1')
    )?.record_hash || null;

    const createdAt = new Date().toISOString();
    const meta = requestContext(req);
    const payload = stable({
      actorId,
      action,
      entityType,
      entityId,
      oldValues,
      newValues,
      // Always present so a hash recomputation does not depend on whether the
      // caller had an HTTP request; absence and explicit null must hash alike.
      ipAddress: meta.ipAddress ?? null,
      userAgent: meta.userAgent ?? null,
      requestId: meta.requestId ?? null,
      createdAt,
    });
    const recordHash = sha256(`${previous || ''}\n${JSON.stringify(payload)}`);

    const { insertId } = await db.execute(
      `INSERT INTO audit_logs
         (user_id, action, entity_type, entity_id, old_values, new_values,
          ip_address, user_agent, request_id, prev_hash, record_hash, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        actorId,
        action,
        entityType,
        entityId,
        oldValues === null ? null : JSON.stringify(stable(oldValues)),
        newValues === null ? null : JSON.stringify(stable(newValues)),
        meta.ipAddress,
        meta.userAgent,
        meta.requestId,
        previous,
        recordHash,
        createdAt,
      ]
    );

    return Number(insertId);
  } catch (error) {
    logger.error('audit.trail.failed', {
      message: error.message,
      action,
      entityType,
      entityId,
    });
    if (options.strict) throw error;
    return null;
  }
}

/**
 * Append an audit record. Calls are serialised so concurrent requests extend
 * one chain instead of forking it. Returns the inserted id, or null when the
 * write is best-effort and failed.
 */
function record(entry, options = {}) {
  const run = writeQueue.then(() => appendEntry(entry, options));
  writeQueue = run.then(() => undefined, () => undefined);
  return run;
}

async function list({
  actorId,
  entityType,
  entityId,
  action,
  from,
  to,
  limit = 50,
  offset = 0,
} = {}) {
  const conditions = [];
  const params = [];

  if (actorId) {
    conditions.push('al.user_id = ?');
    params.push(actorId);
  }
  if (entityType) {
    conditions.push('al.entity_type = ?');
    params.push(entityType);
  }
  if (entityId !== undefined && entityId !== null) {
    conditions.push('al.entity_id = ?');
    params.push(entityId);
  }
  if (action) {
    conditions.push('al.action = ?');
    params.push(action);
  }
  if (from) {
    conditions.push('al.created_at >= ?');
    params.push(from);
  }
  if (to) {
    conditions.push('al.created_at <= ?');
    params.push(to);
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  params.push(limit, offset);

  return db.query(
    `SELECT al.id, al.user_id, al.action, al.entity_type, al.entity_id,
            al.old_values, al.new_values, al.ip_address, al.user_agent,
            al.request_id, al.prev_hash, al.record_hash, al.created_at,
            u.name AS user_name, u.email AS user_email
       FROM audit_logs al
       LEFT JOIN users u ON al.user_id = u.id
       ${where}
      ORDER BY al.created_at DESC, al.id DESC
      LIMIT ? OFFSET ?`,
    params
  );
}

async function count({ actorId, entityType, entityId, action, from, to } = {}) {
  const conditions = [];
  const params = [];
  if (actorId) {
    conditions.push('user_id = ?');
    params.push(actorId);
  }
  if (entityType) {
    conditions.push('entity_type = ?');
    params.push(entityType);
  }
  if (entityId !== undefined && entityId !== null) {
    conditions.push('entity_id = ?');
    params.push(entityId);
  }
  if (action) {
    conditions.push('action = ?');
    params.push(action);
  }
  if (from) {
    conditions.push('created_at >= ?');
    params.push(from);
  }
  if (to) {
    conditions.push('created_at <= ?');
    params.push(to);
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const row = await db.queryOne(`SELECT COUNT(*) AS total FROM audit_logs ${where}`, params);
  return Number(row?.total || 0);
}

/**
 * Recompute the hash chain. Returns `{ valid, checked, legacy, brokenAt }`.
 *
 * Rows with a NULL `record_hash` are legacy rows written before the chain was
 * introduced (the demo seed historically inserted a handful directly). They are
 * skipped and counted separately: they cannot be verified, but they must not
 * make every later, properly chained row look tampered with.
 */
async function verifyChain() {
  const rows = await db.query(
    `SELECT id, user_id, action, entity_type, entity_id, old_values, new_values,
            ip_address, user_agent, request_id, prev_hash, record_hash, created_at
       FROM audit_logs ORDER BY id ASC`
  );

  let previous = null;
  let checked = 0;
  let legacy = 0;

  for (const row of rows) {
    if (!row.record_hash) {
      legacy += 1;
      continue;
    }
    const payload = stable({
      actorId: row.user_id,
      action: row.action,
      entityType: row.entity_type,
      entityId: row.entity_id,
      oldValues: row.old_values ? JSON.parse(row.old_values) : null,
      newValues: row.new_values ? JSON.parse(row.new_values) : null,
      ipAddress: row.ip_address ?? null,
      userAgent: row.user_agent ?? null,
      requestId: row.request_id ?? null,
      createdAt: row.created_at,
    });
    const expected = sha256(`${previous || ''}\n${JSON.stringify(payload)}`);
    if (row.prev_hash !== previous || row.record_hash !== expected) {
      return { valid: false, checked: rows.length, legacy, brokenAt: Number(row.id) };
    }
    previous = row.record_hash;
    checked += 1;
  }

  return { valid: true, checked, legacy, brokenAt: null };
}

module.exports = { record, list, count, verifyChain, sha256 };
