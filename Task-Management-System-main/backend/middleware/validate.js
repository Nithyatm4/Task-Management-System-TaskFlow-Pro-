'use strict';

/**
 * Request validation middleware built on zod.
 *
 * Usage:
 *   router.post('/', validate({ body: createTaskSchema }), controller)
 *
 * The parsed (and therefore coerced, trimmed and stripped-of-unknown-keys)
 * result replaces `req.body` / `req.query` / `req.params`, so controllers can
 * trust the shape. On failure it produces a field-level 422, never a 500.
 */

const { ZodError } = require('zod');
const ApiError = require('../utils/ApiError');

function formatIssues(error) {
  return error.issues.map((issue) => ({
    field: issue.path.join('.') || '(root)',
    code: issue.code,
    message: issue.message,
  }));
}

/**
 * @param {{ body?: import('zod').ZodTypeAny, query?: import('zod').ZodTypeAny, params?: import('zod').ZodTypeAny }} schemas
 */
function validate(schemas = {}) {
  return function validateMiddleware(req, res, next) {
    try {
      if (schemas.params) req.params = schemas.params.parse(req.params);
      if (schemas.query) req.query = schemas.query.parse(req.query);
      if (schemas.body) req.body = schemas.body.parse(req.body ?? {});
      return next();
    } catch (error) {
      if (error instanceof ZodError) {
        return next(ApiError.validation(formatIssues(error)));
      }
      return next(error);
    }
  };
}

module.exports = validate;
