'use strict';

/**
 * Standard API response helpers.
 *
 * Canonical envelope (`/api/v1`):
 *   success → { success: true,  data: <any>, meta?: {...} }
 *   failure → { success: false, error: { code, message, details? }, requestId }
 *
 * Legacy envelope (`/api`, kept so the existing frontend keeps working while it
 * is migrated page by page):
 *   whatever shape the original controllers returned, e.g. a bare array.
 *
 * A route declares both shapes. `req.legacy` is set by the legacy router
 * (see backend/app.js), so a handler never needs to know which mount it is on.
 */

const STATUS_TEXT = {
  200: 'OK',
  201: 'Created',
  202: 'Accepted',
  204: 'No Content',
};

/**
 * @param {import('express').Request}  req
 * @param {import('express').Response} res
 * @param {object}  [options]
 * @param {number}  [options.status]  HTTP status, default 200
 * @param {*}       [options.data]    body of the canonical envelope
 * @param {object}  [options.meta]    pagination / extra metadata
 * @param {*}       [options.legacy]  body to send on the legacy mount
 */
function send(req, res, options = {}) {
  const { status = 200, data = null, meta, legacy } = options;

  if (status === 204) return res.status(204).end();

  if (req.legacy && legacy !== undefined) {
    const body = typeof legacy === 'function' ? legacy(data) : legacy;
    return res.status(status).json(body);
  }

  const body = { success: true, data };
  if (meta) body.meta = meta;
  return res.status(status).json(body);
}

/** 201 Created. */
function created(req, res, options = {}) {
  return send(req, res, { ...options, status: 201 });
}

/** 204 No Content. */
function noContent(req, res) {
  return res.status(204).end();
}

module.exports = { send, created, noContent, STATUS_TEXT };
