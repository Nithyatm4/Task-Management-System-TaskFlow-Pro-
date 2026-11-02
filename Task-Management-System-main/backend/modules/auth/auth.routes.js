'use strict';

const express = require('express');
const rateLimit = require('express-rate-limit');
const config = require('../../config');
const ApiError = require('../../utils/ApiError');
const validate = require('../../middleware/validate');
const { authenticate } = require('../../middleware/auth');
const controller = require('./auth.controller');
const schema = require('./auth.validation');

const router = express.Router();

/**
 * Credential endpoints get a much tighter limit than the rest of the API.
 * The original build had no limiter at all, so online password guessing was
 * unthrottled (SEC-08).
 */
const authLimiter = rateLimit({
  windowMs: config.rateLimit.authWindowMs,
  max: config.rateLimit.authMax,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  // Count only failed attempts so a legitimate user is never locked out by
  // refreshing a page.
  skipSuccessfulRequests: true,
  handler: (req, res, next, options) => {
    const error = new ApiError(429, 'RATE_LIMITED', 'Too many attempts. Please try again later.');
    error.meta = { retryAfter: Math.ceil(options.windowMs / 1000) };
    next(error);
  },
});

router.post('/register', authLimiter, validate({ body: schema.registerBody }), controller.register);
router.post('/login', authLimiter, validate({ body: schema.loginBody }), controller.login);
router.post(
  '/forgot-password',
  authLimiter,
  validate({ body: schema.forgotPasswordBody }),
  controller.forgotPassword
);
router.post(
  '/reset-password',
  authLimiter,
  validate({ body: schema.resetPasswordBody }),
  controller.resetPassword
);

router.get('/profile', authenticate, controller.profile);
router.put(
  '/profile',
  authenticate,
  validate({ body: schema.updateProfileBody }),
  controller.updateProfile
);
router.put(
  '/change-password',
  authenticate,
  validate({ body: schema.changePasswordBody }),
  controller.changePassword
);
router.get('/sessions', authenticate, controller.listSessions);
router.delete(
  '/sessions/:id',
  authenticate,
  validate({ params: schema.sessionIdParam }),
  controller.revokeSession
);
router.post('/logout', authenticate, controller.logout);
router.post('/logout-all', authenticate, controller.logoutAll);

module.exports = router;
