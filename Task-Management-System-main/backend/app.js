'use strict';

/**
 * Express application assembly.
 *
 * Deliberately separate from `server.js`: this module builds the app and can be
 * required by a future test harness without opening a port or a database
 * connection.
 *
 * /api/v1  → canonical contract (envelope: { success, data, meta })
 * /api     → the same handlers, formatted for the frontend that ships today
 *
 * Both mounts share one router, so there is exactly one implementation of every
 * endpoint while the frontend is migrated page by page.
 */

const path = require('path');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const rateLimit = require('express-rate-limit');

const config = require('./config');
const logger = require('./config/logger');
const ApiError = require('./utils/ApiError');
const requestContext = require('./middleware/request-context');
const errorHandler = require('./middleware/error-handler');
const apiNotFound = require('./middleware/not-found');

const authRoutes = require('./modules/auth/auth.routes');
const userRoutes = require('./modules/users/users.routes');
const taskRoutes = require('./modules/tasks/tasks.routes');
const teamRoutes = require('./modules/teams/teams.routes');
const departmentRoutes = require('./modules/departments/departments.routes');
const projectRoutes = require('./modules/projects/projects.routes');
const timeRoutes = require('./modules/time/time.routes');
const notificationRoutes = require('./modules/notifications/notifications.routes');
const healthRoutes = require('./modules/health/health.routes');
const analyticsRoutes = require('./modules/analytics/analytics.routes');
const auditRoutes = require('./modules/audit/audit.routes');
const aiRoutes = require('./modules/ai/ai.routes');

function buildApiRouter() {
  const router = express.Router();

  router.use('/auth', authRoutes);
  router.use('/users', userRoutes);
  router.use('/tasks', taskRoutes);
  router.use('/teams', teamRoutes);
  router.use('/departments', departmentRoutes);
  router.use('/projects', projectRoutes);
  router.use('/time', timeRoutes);
  router.use('/notifications', notificationRoutes.router);
  router.use('/analytics', analyticsRoutes);
  router.use('/audit', auditRoutes);
  router.use('/ai', aiRoutes);
  router.use('/health', healthRoutes);

  return router;
}

function securityHeaders() {
  return helmet({
    // The frontend ships inline <script> blocks, so a CSP that forbids inline
    // script would break every page. Report-only until the frontend is
    // rebuilt; the rest of helmet's defaults apply immediately.
    contentSecurityPolicy: config.isProduction
      ? {
          useDefaults: true,
          directives: {
            'default-src': ["'self'"],
            'script-src': ["'self'", "'unsafe-inline'", 'https://cdn.jsdelivr.net'],
            'style-src': ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
            'font-src': ["'self'", 'https://fonts.gstatic.com'],
            'img-src': ["'self'", 'data:'],
            'connect-src': ["'self'"],
          },
        }
      : false,
    crossOriginEmbedderPolicy: false,
  });
}

function corsOptions() {
  const allowList = config.cors.origins;
  let sameOrigin = null;
  try {
    sameOrigin = new URL(config.server.appUrl).origin;
  } catch {
    sameOrigin = null;
  }

  return {
    origin(origin, callback) {
      // Same-origin requests and non-browser clients send no Origin header.
      if (!origin) return callback(null, true);
      if (allowList.includes(origin)) return callback(null, true);
      // With no explicit allow-list, permit only the configured public origin
      // (never arbitrary origins; bearer tokens must not be callable from any site).
      if (sameOrigin && origin === sameOrigin) return callback(null, true);
      return callback(new ApiError(403, 'CORS_BLOCKED', `Origin ${origin} is not allowed`));
    },
    credentials: false,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-Id'],
    exposedHeaders: ['X-Request-Id', 'RateLimit-Limit', 'RateLimit-Remaining'],
    maxAge: 600,
  };
}

function createApp() {
  const app = express();

  // Behind a reverse proxy this makes req.ip and the rate limiter see the real
  // client address. Set to `false` when the app is exposed directly.
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use(requestContext);
  app.use(securityHeaders());

  // ── body parsing with an explicit limit ──────────────────────────────────
  app.use(express.json({ limit: config.server.jsonBodyLimit }));
  app.use(express.urlencoded({ extended: true, limit: config.server.jsonBodyLimit }));

  // ── global rate limit ────────────────────────────────────────────────────
  app.use(
    rateLimit({
      windowMs: config.rateLimit.windowMs,
      max: config.rateLimit.max,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      handler: (req, res, next, options) => {
        const error = new ApiError(429, 'RATE_LIMITED', 'Too many requests. Please slow down.');
        error.meta = { retryAfter: Math.ceil(options.windowMs / 1000) };
        next(error);
      },
    })
  );

  // ── CORS ─────────────────────────────────────────────────────────────────
  app.use(cors(corsOptions()));
  app.options('*', cors(corsOptions()));

  // ── static assets ────────────────────────────────────────────────────────
  const frontendDir = path.join(config.projectRoot, 'frontend');

  app.use(
    '/uploads',
    express.static(config.uploads.root, {
      index: false,
      dotfiles: 'deny',
      maxAge: '7d',
      setHeaders(res, filePath) {
        // Hardening for SEC-02/SEC-09: a file must never be interpreted as a
        // document by the browser, whatever its extension.
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Content-Disposition', `attachment; filename="${path.basename(filePath)}"`);
        res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
      },
    })
  );

  // A missing attachment must be a real 404, not the SPA's index.html with 200.
  app.use('/uploads', (req, res) => res.status(404).type('text/plain').send('File not found'));

  app.use(express.static(frontendDir, { index: 'index.html', extensions: ['html'] }));

  // ── API ──────────────────────────────────────────────────────────────────
  const apiRouter = buildApiRouter();

  app.use('/api/v1', apiRouter);

  // Legacy mount: same handlers, legacy response shapes. `req.legacy` is the
  // only difference the handlers can observe.
  app.use('/api', (req, res, next) => {
    req.legacy = true;
    next();
  }, apiRouter);

  // ── 404 for anything under /api ──────────────────────────────────────────
  app.use('/api', apiNotFound);

  // ── SPA fallback for non-API GETs ────────────────────────────────────────
  app.get('*', (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    return res.sendFile(path.join(frontendDir, 'index.html'), (error) => {
      if (error) next(error);
    });
  });

  // ── errors ───────────────────────────────────────────────────────────────
  app.use(errorHandler);

  return app;
}

module.exports = createApp;
module.exports.buildApiRouter = buildApiRouter;
