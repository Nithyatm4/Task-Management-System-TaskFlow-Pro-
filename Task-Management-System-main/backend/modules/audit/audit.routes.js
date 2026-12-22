'use strict';

/**
 * Audit and approval-history routes (Phase 9).
 *
 *   audit:read       — system administrators and organization managers only.
 *                      Grants access to the hash-chained log, the summary and
 *                      chain verification.
 *   approval:decide  — also allowed to read the unified approval history, so a
 *                      project manager can review the decisions they take part
 *                      in without seeing the full governance log.
 */

const express = require('express');
const validate = require('../../middleware/validate');
const { authenticate } = require('../../middleware/auth');
const { requirePermission, requireAnyPermission } = require('../../middleware/authorize');
const controller = require('./audit.controller');
const schema = require('./audit.validation');

const router = express.Router();

router.use(authenticate);

router.get('/logs', requirePermission('audit:read'), validate({ query: schema.auditListQuery }), controller.logs);
router.get('/summary', requirePermission('audit:read'), validate({ query: schema.auditSummaryQuery }), controller.summary);
router.get('/verify', requirePermission('audit:read'), controller.verify);

router.get(
  '/approvals',
  requireAnyPermission('audit:read', 'approval:decide'),
  validate({ query: schema.approvalHistoryQuery }),
  controller.approvals
);

module.exports = router;
