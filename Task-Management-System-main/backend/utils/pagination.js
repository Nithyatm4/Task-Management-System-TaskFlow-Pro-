'use strict';

/**
 * Pagination parsing and metadata.
 *
 * Every list query in the application is bounded. Unbounded list endpoints are
 * the first thing that falls over under load (BUG-30).
 */

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

/**
 * @param {import('express').Request} req
 * @param {object} [options]
 * @param {number} [options.defaultLimit]
 * @param {number} [options.maxLimit]
 * @returns {{ page: number, limit: number, offset: number }}
 */
function parse(req, options = {}) {
  const defaultLimit = options.defaultLimit ?? DEFAULT_LIMIT;
  const maxLimit = options.maxLimit ?? MAX_LIMIT;

  const rawPage = Number.parseInt(req.query.page, 10);
  const rawLimit = Number.parseInt(req.query.limit, 10);

  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
  const limit = Number.isFinite(rawLimit) && rawLimit > 0
    ? Math.min(rawLimit, maxLimit)
    : defaultLimit;

  return { page, limit, offset: (page - 1) * limit };
}

/**
 * @param {{page:number, limit:number}} pagination
 * @param {number} total
 */
function meta(pagination, total) {
  const totalPages = pagination.limit > 0 ? Math.ceil(total / pagination.limit) : 0;
  return {
    page: pagination.page,
    limit: pagination.limit,
    total,
    totalPages,
    hasNext: pagination.page < totalPages,
    hasPrev: pagination.page > 1,
  };
}

/**
 * Build the ORDER BY fragment from a client-supplied sort key, restricted to an
 * allow-list so a sort parameter can never become an injection vector.
 *
 * @param {string|undefined} requested
 * @param {Record<string,string>} allowed  e.g. { createdAt: 't.created_at' }
 * @param {string} fallbackKey
 * @param {'asc'|'desc'} fallbackDirection
 */
function sort(requested, allowed, fallbackKey, fallbackDirection = 'desc') {
  const column = requested && allowed[requested] ? allowed[requested] : allowed[fallbackKey];
  const direction = /^asc$/i.test(String(requested)) ? 'ASC'
    : /^desc$/i.test(String(requested)) ? 'DESC'
      : fallbackDirection.toUpperCase();
  return `ORDER BY ${column || 'id'} ${direction}`;
}

module.exports = { parse, meta, sort, DEFAULT_LIMIT, MAX_LIMIT };
