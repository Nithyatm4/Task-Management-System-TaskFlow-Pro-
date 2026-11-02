'use strict';

/**
 * JSON 404 for any unmatched `/api` route.
 *
 * The original application let unknown API calls fall through to the SPA
 * fallback and returned `200 text/html`, which made every routing mistake look
 * like a successful empty response (BUG-09). API clients now get an honest 404.
 */

const ApiError = require('../utils/ApiError');

function apiNotFound(req, res, next) {
  next(
    new ApiError(
      404,
      'ROUTE_NOT_FOUND',
      `No API route matches ${req.method} ${req.originalUrl.split('?')[0]}`
    )
  );
}

module.exports = apiNotFound;
