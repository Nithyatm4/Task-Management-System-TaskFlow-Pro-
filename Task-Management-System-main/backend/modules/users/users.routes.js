'use strict';

/**
 * User administration routes.
 *
 * Note the notification sub-mount: the existing frontend calls
 * `/api/users/notifications/all` and `/api/users/notifications/:id/read`
 * (frontend/assets/js/layout.js). Those paths are preserved here so the current
 * UI keeps working, while the canonical locations live under
 * `/api/v1/notifications`.
 */

const express = require('express');
const validate = require('../../middleware/validate');
const { authenticate } = require('../../middleware/auth');
const { requirePermission } = require('../../middleware/authorize');
const controller = require('./users.controller');
const schema = require('./users.validation');
const notifications = require('../notifications/notifications.routes');

const router = express.Router();

router.use(authenticate);

// ── notifications (legacy mount, declared before the `:id` routes) ───────────
router.use('/notifications', notifications.legacyUsersRouter());

// ── users ───────────────────────────────────────────────────────────────────
// A project manager or team leader may read the assignable-user list; no
// sensitive fields are exposed and it is required to populate assignment
// controls (BUG-04).
router.get(
  '/assignable',
  requirePermission('user:list:assignable'),
  controller.assignable
);

router.get(
  '/',
  requirePermission('user:read:any'),
  validate({ query: schema.listQuery }),
  controller.list
);
router.post(
  '/',
  requirePermission('user:create'),
  validate({ body: schema.createBody }),
  controller.createOne
);
router.get(
  '/:id',
  requirePermission('user:read:any'),
  validate({ params: schema.idParam }),
  controller.getOne
);
router.get(
  '/:id/activity',
  requirePermission('user:read:any'),
  requirePermission('activity:read:any'),
  validate({ params: schema.idParam, query: schema.activityQuery }),
  controller.activity
);
router.post(
  '/:id/reset-password',
  requirePermission('user:update:any'),
  validate({ params: schema.idParam }),
  controller.resetPassword
);
router.put(
  '/:id',
  requirePermission('user:update:any'),
  validate({ params: schema.idParam, body: schema.updateBody }),
  controller.update
);
router.patch(
  '/:id',
  requirePermission('user:update:any'),
  validate({ params: schema.idParam, body: schema.updateBody }),
  controller.update
);
router.delete(
  '/:id',
  requirePermission('user:deactivate'),
  validate({ params: schema.idParam }),
  controller.remove
);

module.exports = router;
