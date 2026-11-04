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

// ── task templates (static path: must precede `/:id`) ───────────────────────
router.get('/task-templates', controller.listTemplates);

router.post(
  '/task-templates',
  requirePermission('task:create'),
  validate({ body: schema.templateCreate }),
  controller.createTemplate
);

router.get(
  '/task-templates/:templateId',
  validate({ params: schema.templateIdParam }),
  controller.getTemplate
);

router.put(
  '/task-templates/:templateId',
  requirePermission('task:update:own'),
  validate({ params: schema.templateIdParam, body: schema.templateUpdate }),
  controller.updateTemplate
);

router.delete(
  '/task-templates/:templateId',
  requirePermission('task:update:own'),
  validate({ params: schema.templateIdParam }),
  controller.deleteTemplate
);

// Create a task tree from a template (transactional parent + subtasks).
router.post(
  '/from-template',
  requirePermission('task:create'),
  validate({ body: schema.applyTemplateBody }),
  controller.applyTemplate
);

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

// ── subtasks ────────────────────────────────────────────────────────────────
router.get(
  '/:id/subtasks',
  validate({ params: schema.idParam }),
  requireTaskAccess('read'),
  controller.listSubtasks
);

router.post(
  '/:id/subtasks',
  validate({ params: schema.idParam, body: schema.subtaskCreate }),
  requireTaskAccess('update'),
  controller.createSubtask
);

// ── dependencies ────────────────────────────────────────────────────────────
router.get(
  '/:id/dependencies',
  validate({ params: schema.idParam }),
  requireTaskAccess('read'),
  controller.listDependencies
);

router.post(
  '/:id/dependencies',
  validate({ params: schema.idParam, body: schema.dependencyCreate }),
  requireTaskAccess('update'),
  controller.createDependency
);

router.delete(
  '/:id/dependencies/:dependencyId',
  validate({ params: schema.dependencyParam }),
  requireTaskAccess('update'),
  controller.deleteDependency
);

router.post(
  '/:id/dependencies/:dependencyId/waive',
  validate({ params: schema.dependencyParam, body: schema.waiveBody }),
  requireTaskAccess('update'),
  controller.waiveDependency
);

// ── sub-resources ───────────────────────────────────────────────────────────
router.post(
  '/:id/comments',
  validate({ params: schema.idParam, body: schema.commentBody }),
  requireTaskAccess('read'),
  controller.addComment
);

// ── approvals ───────────────────────────────────────────────────────────────
router.get(
  '/:id/approvals',
  validate({ params: schema.idParam }),
  requireTaskAccess('read'),
  controller.listApprovals
);
router.post(
  '/:id/approvals',
  validate({ params: schema.idParam, body: schema.approvalCreate }),
  requireTaskAccess('update'),
  controller.requestApproval
);
router.post(
  '/:id/approvals/:approvalId/approve',
  requirePermission('task:approve'),
  validate({ params: schema.approvalParam, body: schema.approvalDecision }),
  requireTaskAccess('read'),
  controller.approveApproval
);
router.post(
  '/:id/approvals/:approvalId/reject',
  requirePermission('task:approve'),
  validate({ params: schema.approvalParam, body: schema.approvalDecision }),
  requireTaskAccess('read'),
  controller.rejectApproval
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
