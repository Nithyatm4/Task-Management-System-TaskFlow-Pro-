'use strict';

/**
 * Management analytics and reporting routes (Phase 8).
 *
 * Permission model (from the Phase 2 catalogue):
 *   report:read:own — every dashboard the caller is allowed to see at all
 *                     (scoped down to their own rows in the service);
 *   report:read:any / project:read:any / time:read:any / task:read:any —
 *                     organization-wide analytics;
 *   report:export   — file downloads (CSV / Excel / PDF).
 *
 * The coarse gate lives here; the row-level scope is applied in the service, so
 * holding `report:read:own` never exposes a colleague's numbers.
 */

const express = require('express');
const validate = require('../../middleware/validate');
const { authenticate } = require('../../middleware/auth');
const { requirePermission } = require('../../middleware/authorize');
const controller = require('./analytics.controller');
const schema = require('./analytics.validation');

const router = express.Router();

router.use(authenticate);

// ── analytics ───────────────────────────────────────────────────────────────
router.get('/overview', requirePermission('report:read:own'), validate({ query: schema.overviewQuery }), controller.overview);
router.get('/projects', requirePermission('report:read:own'), validate({ query: schema.projectQuery }), controller.projects);
router.get('/employees', requirePermission('report:read:own'), validate({ query: schema.employeeQuery }), controller.employees);
router.get('/teams', requirePermission('team:read'), validate({ query: schema.teamQuery }), controller.teams);

// ── reports and exports ─────────────────────────────────────────────────────
router.get('/reports/:kind', requirePermission('report:read:own'), validate({ query: schema.reportQuery }), controller.report);
router.get('/reports/:kind/export', requirePermission('report:export'), validate({ query: schema.exportQuery }), controller.exportReport);

module.exports = router;
