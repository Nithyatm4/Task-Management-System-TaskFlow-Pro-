'use strict';

/** AI assistant routes (Phase 10). Mounted at /api/v1/ai and /api/ai. */

const express = require('express');
const validate = require('../../middleware/validate');
const { authenticate } = require('../../middleware/auth');
const {
  requirePermission,
  requireAnyPermission,
} = require('../../middleware/authorize');
const controller = require('./ai.controller');
const schema = require('./ai.validation');

const router = express.Router();
router.use(authenticate);

// Any user allowed to use the assistant or review its output can inspect the
// capability status and the recommendations visible to them.
router.get(
  '/status',
  requireAnyPermission('ai:use', 'ai:review'),
  controller.status
);
router.get(
  '/recommendations',
  requireAnyPermission('ai:use', 'ai:review'),
  validate({ query: schema.listQuery }),
  controller.listRecommendations
);
router.get(
  '/recommendations/:id',
  requireAnyPermission('ai:use', 'ai:review'),
  validate({ params: schema.idParam }),
  controller.getRecommendation
);

// Human review and apply require the review permission in addition to the
// resource-level checks enforced in ai.service.
router.post(
  '/recommendations/:id/review',
  requirePermission('ai:review'),
  validate({ params: schema.idParam, body: schema.reviewBody }),
  controller.reviewRecommendation
);
router.post(
  '/recommendations/:id/apply',
  requirePermission('ai:review'),
  validate({ params: schema.idParam, body: schema.applyBody }),
  controller.applyRecommendation
);

router.post(
  '/projects/:id/tasks/generate',
  requirePermission('ai:review'),
  validate({ params: schema.idParam, body: schema.generateTasksBody }),
  controller.generateTaskPlan
);
router.post(
  '/projects/:id/summary',
  requirePermission('ai:review'),
  validate({ params: schema.idParam, body: schema.summaryBody }),
  controller.generateProjectSummary
);
router.post(
  '/tasks/:id/priority',
  requirePermission('ai:review'),
  validate({ params: schema.idParam }),
  controller.generatePriority
);
router.post(
  '/workload-recommendations',
  requirePermission('ai:review'),
  validate({ body: schema.workloadBody }),
  controller.generateWorkload
);
router.post(
  '/risk-analysis',
  requirePermission('ai:review'),
  validate({ body: schema.riskBody }),
  controller.generateRisk
);

module.exports = router;
