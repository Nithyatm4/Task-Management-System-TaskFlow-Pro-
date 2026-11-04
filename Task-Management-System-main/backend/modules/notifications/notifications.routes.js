'use strict';

/**
 * Notification routes.
 *
 * Two routers are exported:
 *   - `router`             → canonical `/api/v1/notifications` (and the legacy
 *                            `/api/notifications`, which the original build
 *                            never mounted — BUG-10)
 *   - `legacyUsersRouter`  → the `/api/users/notifications/*` paths that
 *                            frontend/assets/js/layout.js already calls
 */

const express = require('express');
const validate = require('../../middleware/validate');
const { authenticate } = require('../../middleware/auth');
const controller = require('./notifications.controller');
const schema = require('./notifications.validation');

/** Canonical router. */
function buildRouter() {
  const router = express.Router();

  router.use(authenticate);

  router.get('/', validate({ query: schema.listQuery }), controller.list);
  router.get('/unread-count', controller.unreadCount);

  // Static preference paths must be registered before `/:id`.
  router.get('/preferences', controller.getPreferences);
  router.put(
    '/preferences',
    validate({ body: schema.preferencesBody }),
    controller.updatePreferences
  );

  // Express 5 removed `router.all`-free duplicate paths ambiguity; registering
  // both verbs keeps clients that used PUT (the original controller documented
  // PUT) and clients that use PATCH working.
  router.patch('/read-all', controller.markAllRead);
  router.put('/read-all', controller.markAllRead);
  router.patch('/:id/read', validate({ params: schema.idParam }), controller.markRead);
  router.put('/:id/read', validate({ params: schema.idParam }), controller.markRead);
  router.delete('/:id', validate({ params: schema.idParam }), controller.remove);

  return router;
}

/**
 * Legacy sub-router mounted at `/api/users/notifications`.
 * Must be used *before* any `/api/users/:id` route.
 */
function legacyUsersRouter() {
  const router = express.Router();

  router.get('/all', controller.listLegacyArray);
  router.patch('/read-all', controller.markAllRead);
  router.patch('/:id/read', validate({ params: schema.idParam }), controller.markRead);

  return router;
}

module.exports = { router: buildRouter(), legacyUsersRouter };
