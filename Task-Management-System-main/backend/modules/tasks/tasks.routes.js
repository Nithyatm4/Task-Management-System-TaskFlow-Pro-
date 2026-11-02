'use strict';

/**
 * Task routes.
 *
 * Every `/:id` route is protected by BOTH a role check and the resource-level
 * `requireTaskAccess` guard. That combination is what closes the four IDOR
 * findings (SEC-03, SEC-04) that the original routes left open.
 *
 * Static paths must be declared before `/:id` so `logs` and `stats` are not
 * parsed as an id.
 */

const express = require('express');
const validate = require('../../middleware/validate');
const { authenticate } = require('../../middleware/auth');
const { requireManager, requirePermission } = require('../../middleware/authorize');
const upload = require('../../middleware/upload');
const controller = require('./tasks.controller');
const schema = require('./tasks.validation');
const { requireTaskAccess } = require('./tasks.policy');

const router = express.Router();

router.use(authenticate);

// ── static collections ──────────────────────────────────────────────────────
router.get('/logs', validate({ query: schema.activityQuery }), controller.activityLogs);
router.get('/stats', controller.stats);
router.get('/', validate({ query: schema.listQuery }), controller.list);

router.post(
  '/',
  requirePermission('task:create'),
  validate({ body: schema.createBody }),
  controller.create
);

// ── single task ─────────────────────────────────────────────────────────────
router.get('/:id', validate({ params: schema.idParam }), requireTaskAccess('read'), controller.getOne);

router.put(
  '/:id',
  validate({ params: schema.idParam, body: schema.updateBody }),
  requireTaskAccess('update'),
  controller.update
);

router.patch(
  '/:id/status',
  validate({ params: schema.idParam, body: schema.statusBody }),
  requireTaskAccess('update'),
  controller.updateStatus
);

router.delete(
  '/:id',
  validate({ params: schema.idParam }),
  requireTaskAccess('delete'),
  controller.remove
);

// ── sub-resources ───────────────────────────────────────────────────────────
router.post(
  '/:id/comments',
  validate({ params: schema.idParam, body: schema.commentBody }),
  requireTaskAccess('read'),
  controller.addComment
);

router.post(
  '/:id/attachments',
  validate({ params: schema.idParam }),
  requireTaskAccess('read'),
  upload.single('file'),
  controller.uploadAttachment
);

router.delete(
  '/:id/attachments/:attachmentId',
  requireTaskAccess('update'),
  controller.deleteAttachment
);

module.exports = router;
