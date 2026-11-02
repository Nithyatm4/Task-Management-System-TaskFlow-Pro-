'use strict';

/**
 * Wraps an async route handler so a rejected promise reaches Express's error
 * pipeline instead of becoming an unhandled rejection. Without this, `throw`
 * inside an `async` controller produces a request that never responds.
 *
 * @param {(req: any, res: any, next: any) => Promise<any>} handler
 */
function asyncHandler(handler) {
  return function wrapped(req, res, next) {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

module.exports = asyncHandler;
