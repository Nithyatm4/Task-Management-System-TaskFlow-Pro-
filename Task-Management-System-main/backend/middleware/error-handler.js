'use strict';

/**
 * The single place where an error becomes an HTTP response.
 *
 * Contract:
 *   - 4xx from `ApiError` → safe message + stable code + field details.
 *   - 4xx from known libraries (multer, body-parser) → normalised.
 *   - anything else → `500 INTERNAL_ERROR` with a request id, and the real
 *     cause is logged server-side only. Client-facing text never includes a
 *     stack trace, SQL text, driver message or file path (SEC-12).
 */

const multer = require('multer');
const ApiError = require('../utils/ApiError');
const logger = require('../config/logger');

/**
 * Map SQLite driver errors to client-safe responses.
 *
 * The driver exposes a stable string `code` (`ERR_SQLITE_ERROR`) plus the
 * numeric extended result code in `errcode`. Only the numeric code tells us
 * *which* constraint failed, so that is what we switch on.
 * https://www.sqlite.org/rescode.html
 */
const SQLITE_UNIQUE = 2067; // SQLITE_CONSTRAINT_UNIQUE
const SQLITE_PRIMARY_KEY = 1555; // SQLITE_CONSTRAINT_PRIMARYKEY
const SQLITE_FOREIGN_KEY = 787; // SQLITE_CONSTRAINT_FOREIGNKEY
const SQLITE_NOT_NULL = 1299; // SQLITE_CONSTRAINT_NOTNULL
const SQLITE_CHECK = 275; // SQLITE_CONSTRAINT_CHECK

/** Codes that mean "the database is not usable right now", not "your request was wrong". */
const SQLITE_UNAVAILABLE_PRIMARY = new Set([
  5, // SQLITE_BUSY      — write lock held longer than busy_timeout
  6, // SQLITE_LOCKED
  8, // SQLITE_READONLY  — file permissions
  10, // SQLITE_IOERR
  11, // SQLITE_CORRUPT
  13, // SQLITE_FULL      — disk full
  14, // SQLITE_CANTOPEN
  26, // SQLITE_NOTADB
]);

function fromSqlite(error) {
  const errcode = error.errcode;
  const primary = typeof errcode === 'number' ? errcode & 0xff : null;

  switch (errcode) {
    case SQLITE_UNIQUE:
    case SQLITE_PRIMARY_KEY:
      return ApiError.conflict('That value already exists', 'DUPLICATE_ENTRY');

    case SQLITE_FOREIGN_KEY:
      return ApiError.badRequest(
        'A referenced record does not exist',
        undefined,
        'INVALID_REFERENCE'
      );

    case SQLITE_NOT_NULL:
      return ApiError.badRequest('A required field was missing', undefined, 'NULL_NOT_ALLOWED');

    case SQLITE_CHECK:
      return ApiError.badRequest(
        'One of the supplied values has an invalid format',
        undefined,
        'INVALID_VALUE'
      );

    default:
      break;
  }

  if (primary !== null && SQLITE_UNAVAILABLE_PRIMARY.has(primary)) {
    return ApiError.serviceUnavailable('The database is temporarily unavailable', 'DATABASE_UNAVAILABLE');
  }

  // A missing table means the migration was never applied. It is a deployment
  // fault, not a client fault, so it is reported as unavailable rather than 500
  // to keep the client contract honest and the log actionable.
  if (/no such table/i.test(error.message || '')) {
    return ApiError.serviceUnavailable(
      'The database is not initialised yet',
      'DATABASE_UNAVAILABLE'
    );
  }

  return null;
}

function fromMulter(error) {
  switch (error.code) {
    case 'LIMIT_FILE_SIZE':
      return ApiError.payloadTooLarge('The file exceeds the maximum allowed size', 'FILE_TOO_LARGE');
    case 'LIMIT_UNEXPECTED_FILE':
      return ApiError.badRequest('Unexpected file field', undefined, 'UNEXPECTED_FILE_FIELD');
    case 'LIMIT_FILE_COUNT':
      return ApiError.badRequest('Too many files', undefined, 'TOO_MANY_FILES');
    default:
      return ApiError.badRequest(error.message || 'File upload failed', undefined, 'UPLOAD_FAILED');
  }
}

// eslint-disable-next-line no-unused-vars
function errorHandler(error, req, res, next) {
  /** @type {ApiError} */
  let apiError;

  if (error instanceof ApiError) {
    apiError = error;
  } else if (error instanceof multer.MulterError) {
    apiError = fromMulter(error);
  } else if (error?.type === 'entity.too.large') {
    apiError = ApiError.payloadTooLarge('The request body is too large', 'BODY_TOO_LARGE');
  } else if (error instanceof SyntaxError && 'body' in error) {
    apiError = ApiError.badRequest('Malformed JSON body', undefined, 'INVALID_JSON');
  } else if (error?.code === 'ERR_SQLITE_ERROR' || typeof error?.errcode === 'number') {
    apiError = fromSqlite(error) || ApiError.internal();
  } else {
    apiError = ApiError.internal();
  }

  // Server-side detail: always complete, never sent to the client.
  const log = req.log || logger;
  const logMeta = {
    errorName: error?.name,
    errorCode: error?.code,
    errorMessage: error?.message,
    status: apiError.status,
    method: req.method,
    path: req.originalUrl.split('?')[0],
    userId: req.user?.id,
  };

  if (error instanceof Error && !apiError.cause && apiError.status >= 500) {
    apiError.cause = error;
  }

  if (apiError.status >= 500) {
    log.error('request.error', { ...logMeta, stack: error?.stack });
  } else {
    log.warn('request.rejected', logMeta);
  }

  if (res.headersSent) return next(error);

  const body = {
    success: false,
    error: {
      code: apiError.code,
      message: apiError.message,
    },
    requestId: req.id,
  };

  if (apiError.details) body.error.details = apiError.details;

  const headers = {};
  if (apiError.status === 429 && apiError.meta?.retryAfter) {
    headers['Retry-After'] = String(apiError.meta.retryAfter);
  }

  return res.status(apiError.status).json(body);
}

module.exports = errorHandler;
