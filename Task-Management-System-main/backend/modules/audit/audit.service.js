'use strict';

/**
 * Audit and approval-history read layer (Phase 9).
 *
 * Two different records are exposed here:
 *   - the tamper-evident `audit_logs` chain (hash-chained, append-only) for
 *     governance queries and integrity verification;
 *   - the unified `task_approvals` history, which spans tasks, projects,
 *     milestones and timesheets so an administrator can see every decision in
 *     one place.
 *
 * Nothing in this module writes: the trail is only appended by the owning
 * modules through `services/audit-trail.service.js`.
 */

const ApiError = require('../../utils/ApiError');
const pagination = require('../../utils/pagination');
const auditTrail = require('../../services/audit-trail.service');
const repository = require('./audit.repository');

/** Expand a `YYYY-MM-DD` bound to the full UTC day. */
function startOfDay(date) {
  return date ? `${date}T00:00:00.000Z` : undefined;
}

function endOfDay(date) {
  return date ? `${date}T23:59:59.999Z` : undefined;
}

function parseJson(value) {
  if (!value) return null;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function toLog(row) {
  return {
    id: Number(row.id),
    actorId: row.user_id === null ? null : Number(row.user_id),
    actorName: row.user_name ?? null,
    actorEmail: row.user_email ?? null,
    action: row.action,
    entityType: row.entity_type,
    entityId: row.entity_id === null ? null : Number(row.entity_id),
    oldValues: parseJson(row.old_values),
    newValues: parseJson(row.new_values),
    ipAddress: row.ip_address ?? null,
    userAgent: row.user_agent ?? null,
    requestId: row.request_id ?? null,
    recordHash: row.record_hash,
    prevHash: row.prev_hash ?? null,
    createdAt: row.created_at,
  };
}

function toApproval(row) {
  return {
    id: Number(row.id),
    entityType: row.entity_type,
    entityId: Number(row.entity_id),
    entityLabel: row.entity_label ?? 'Deleted or unavailable record',
    status: row.status,
    requestNote: row.request_note ?? null,
    decisionNote: row.decision_note ?? null,
    requestedBy: Number(row.requested_by),
    requestedByName: row.requested_by_name ?? null,
    approverId: row.approver_id === null ? null : Number(row.approver_id),
    approverName: row.approver_name ?? null,
    decidedAt: row.decided_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function applyKnownEntityType(query) {
  if (!query.entity_type) return;
  // The validation schema already restricts this, but the repository is also
  // used directly by tests; fail loudly rather than silently returning nothing.
  if (!repository.ENTITY_TYPES.includes(query.entity_type)) {
    throw ApiError.badRequest('Unknown audit entity type', undefined, 'INVALID_ENTITY_TYPE');
  }
}

async function listLogs(query = {}) {
  applyKnownEntityType(query);
  const { page, limit, offset } = pagination.parse({ query });
  const filters = {
    actorId: query.actor_id,
    entityType: query.entity_type,
    entityId: query.entity_id,
    action: query.action,
    from: startOfDay(query.from),
    to: endOfDay(query.to),
  };

  const [rows, total] = await Promise.all([
    auditTrail.list({ ...filters, limit, offset }),
    auditTrail.count(filters),
  ]);

  return { logs: rows.map(toLog), page, limit, offset, total };
}

async function summary(query = {}) {
  const data = await repository.summary({ from: query.from, to: query.to });
  return {
    ...data,
    from: query.from ?? null,
    to: query.to ?? null,
    generatedAt: new Date().toISOString(),
  };
}

async function approvalHistory(query = {}) {
  applyKnownEntityType(query);
  const { page, limit, offset } = pagination.parse({ query });
  const { rows, total } = await repository.approvalHistory({
    entityType: query.entity_type,
    status: query.status,
    requestedBy: query.requested_by,
    approverId: query.approver_id,
    from: query.from,
    to: query.to,
    limit,
    offset,
  });

  return { approvals: rows.map(toApproval), page, limit, offset, total };
}

async function verify() {
  const result = await auditTrail.verifyChain();
  return { ...result, verifiedAt: new Date().toISOString() };
}

module.exports = {
  listLogs,
  summary,
  approvalHistory,
  verify,
};
