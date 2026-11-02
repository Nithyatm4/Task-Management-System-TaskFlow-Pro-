'use strict';

/**
 * A single error type for the whole application.
 *
 * Controllers and services throw `ApiError`; the central error handler is the
 * only place that turns an error into an HTTP response. That is what stops
 * `err.message` from leaking to clients (SEC-12).
 */

class ApiError extends Error {
  /**
   * @param {number} status HTTP status code
   * @param {string} code   Stable machine-readable code, e.g. TASK_NOT_FOUND
   * @param {string} message Human-readable, safe to show to the caller
   * @param {object} [options]
   * @param {Array}  [options.details] Field-level validation details
   * @param {Error}  [options.cause]   Original error, logged but never sent
   * @param {object} [options.meta]    Extra structured metadata for logs
   */
  constructor(status, code, message, options = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = options.details;
    this.cause = options.cause;
    this.meta = options.meta;
    this.expose = true;
    Error.captureStackTrace?.(this, ApiError);
  }

  static badRequest(message = 'Invalid request', details, code = 'BAD_REQUEST') {
    return new ApiError(400, code, message, { details });
  }

  static validation(details, message = 'Request validation failed') {
    return new ApiError(422, 'VALIDATION_ERROR', message, { details });
  }

  static unauthorized(message = 'Authentication required', code = 'UNAUTHORIZED') {
    return new ApiError(401, code, message);
  }

  static forbidden(message = 'You do not have permission to perform this action', code = 'FORBIDDEN') {
    return new ApiError(403, code, message);
  }

  static notFound(resource = 'Resource', code = 'NOT_FOUND') {
    return new ApiError(404, code, `${resource} not found`);
  }

  static conflict(message = 'Conflict', code = 'CONFLICT') {
    return new ApiError(409, code, message);
  }

  static payloadTooLarge(message = 'Payload too large', code = 'PAYLOAD_TOO_LARGE') {
    return new ApiError(413, code, message);
  }

  static tooManyRequests(message = 'Too many requests', code = 'RATE_LIMITED') {
    return new ApiError(429, code, message);
  }

  static internal(message = 'An unexpected error occurred', cause) {
    return new ApiError(500, 'INTERNAL_ERROR', message, { cause });
  }

  static serviceUnavailable(message = 'Service unavailable', code = 'SERVICE_UNAVAILABLE') {
    return new ApiError(503, code, message);
  }
}

module.exports = ApiError;
