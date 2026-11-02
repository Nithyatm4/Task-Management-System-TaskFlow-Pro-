'use strict';

/**
 * Assigns a request id, records timing, and emits one access log line when the
 * response finishes. Every error log and every client-visible error response
 * carries the same id, so a user report can be traced to one log entry.
 */

const crypto = require('crypto');
const logger = require('../config/logger');

const HEADER = 'x-request-id';

function requestContext(req, res, next) {
  const incoming = req.get(HEADER);
  req.id = incoming && /^[A-Za-z0-9-_]{8,64}$/.test(incoming)
    ? incoming
    : crypto.randomUUID();

  req.startedAt = process.hrtime.bigint();
  req.log = logger.child({ requestId: req.id });

  res.setHeader(HEADER, req.id);

  res.on('finish', () => {
    const durationMs = Number(process.hrtime.bigint() - req.startedAt) / 1e6;
    const meta = {
      method: req.method,
      path: req.originalUrl.split('?')[0],
      status: res.statusCode,
      durationMs: Math.round(durationMs * 10) / 10,
      ip: req.ip,
    };

    if (res.statusCode >= 500) req.log.error('http.request', meta);
    else if (res.statusCode >= 400) req.log.warn('http.request', meta);
    else req.log.info('http.request', meta);
  });

  next();
}

module.exports = requestContext;
