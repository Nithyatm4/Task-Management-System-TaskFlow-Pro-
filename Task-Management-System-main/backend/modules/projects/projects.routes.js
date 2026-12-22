'use strict';

/** Project routes. */

const express = require('express');
const validate = require('../../middleware/validate');
const { authenticate } = require('../../middleware/auth');
const { requirePermission } = require('../../middleware/authorize');
const controller = require('./projects.controller');
const schema = require('./projects.validation');
const { requireProjectAccess } = require('./projects.policy');

const router = express.Router();

router.use(authenticate);

// Aggregate dashboard first, so /:id never swallows the literal paths.
router.get('/stats', requirePermission('project:read:own'), controller.stats);

router.get(
  '/',
  requirePermission('project:read:own'),
  validate({ query: schema.listQuery }),
  controller.list
);
router.post(
  '/',
  requirePermission('project:create'),
  validate({ body: schema.createBody }),
  controller.create
);

router.get(
  '/:id',
  requirePermission('project:read:own'),
  validate({ params: schema.idParam }),
  requireProjectAccess('read', (req) => req.params.id),
  controller.getOne
);
router.patch(
  '/:id',
  requirePermission('project:update:own'),
  validate({ params: schema.idParam, body: schema.updateBody }),
  requireProjectAccess('update', (req) => req.params.id),
  controller.update
);
router.delete(
  '/:id',
  requirePermission('project:update:own'),
  validate({ params: schema.idParam }),
  requireProjectAccess('update', (req) => req.params.id),
  controller.remove
);
router.post(
  '/:id/restore',
  requirePermission('project:archive'),
  validate({ params: schema.idParam }),
  requireProjectAccess('update', (req) => req.params.id),
  controller.restore
);

router.get(
  '/:id/members',
  requirePermission('project:read:own'),
  validate({ params: schema.idParam }),
  requireProjectAccess('read', (req) => req.params.id),
  controller.members
);
router.post(
  '/:id/members',
  requirePermission('project:manage_members'),
  validate({ params: schema.idParam, body: schema.addMemberBody }),
  requireProjectAccess('update', (req) => req.params.id),
  controller.addMember
);
router.delete(
  '/:id/members/:userId',
  requirePermission('project:manage_members'),
  validate({ params: schema.memberParams }),
  requireProjectAccess('update', (req) => req.params.id),
  controller.removeMember
);

// ── milestones (Phase 9) ────────────────────────────────────────────────────
// Completion is never set directly: a milestone becomes `completed` only when
// its approval request is approved, so the audit trail always shows who
// signed off. Rejection allows resubmission (a fresh approval request).

router.get(
  '/:id/milestones',
  requirePermission('project:read:own'),
  validate({ params: schema.idParam }),
  requireProjectAccess('read', (req) => req.params.id),
  controller.listMilestones
);
router.post(
  '/:id/milestones',
  requirePermission('project:update:own'),
  validate({ params: schema.idParam, body: schema.milestoneCreate }),
  requireProjectAccess('update', (req) => req.params.id),
  controller.createMilestone
);
router.patch(
  '/:id/milestones/:milestoneId',
  requirePermission('project:update:own'),
  validate({ params: schema.milestoneParams, body: schema.milestoneUpdate }),
  requireProjectAccess('update', (req) => req.params.id),
  controller.updateMilestone
);
router.delete(
  '/:id/milestones/:milestoneId',
  requirePermission('project:update:own'),
  validate({ params: schema.milestoneParams }),
  requireProjectAccess('update', (req) => req.params.id),
  controller.deleteMilestone
);
router.post(
  '/:id/milestones/:milestoneId/approvals',
  requirePermission('approval:request'),
  validate({ params: schema.milestoneParams, body: schema.milestoneApprovalRequest }),
  requireProjectAccess('update', (req) => req.params.id),
  controller.requestMilestoneApproval
);
router.post(
  '/:id/milestones/:milestoneId/approvals/:approvalId/approve',
  requirePermission('approval:decide'),
  validate({ params: schema.milestoneApprovalParams, body: schema.milestoneDecision }),
  controller.decideMilestoneApproval('approve')
);
router.post(
  '/:id/milestones/:milestoneId/approvals/:approvalId/reject',
  requirePermission('approval:decide'),
  validate({ params: schema.milestoneApprovalParams, body: schema.milestoneDecision }),
  controller.decideMilestoneApproval('reject')
);

module.exports = router;
