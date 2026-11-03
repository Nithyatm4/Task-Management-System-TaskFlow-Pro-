'use strict';

/**
 * Time tracking and workload routes.
 *
 * Permissions come from the Phase 2 catalogue:
 *   time:track:own — create/stop timers and edit own draft entries
 *   time:read:own  — read own entries/timesheets (all authenticated roles)
 *   time:read:any  — read other users' records, workload and reports
 *   time:approve   — approve or reject submitted timesheets
 *
 * Resource ownership and timesheet-lock rules are enforced again in the
 * service, so a permission alone never grants write access to someone else's
 * time record.
 */

const express = require('express');
const validate = require('../../middleware/validate');
const { authenticate } = require('../../middleware/auth');
const { requirePermission } = require('../../middleware/authorize');
const controller = require('./time.controller');
const schema = require('./time.validation');

const router = express.Router();

router.use(authenticate);

// ── timers ─────────────────────────────────────────────────────────────────
router.get('/timer', controller.getTimer);
router.post(
  '/timer/start',
  requirePermission('time:track:own'),
  validate({ body: schema.timerStart }),
  controller.startTimer
);
router.post('/timer/stop', requirePermission('time:track:own'), controller.stopTimer);

// ── entries ────────────────────────────────────────────────────────────────
router.get('/entries', validate({ query: schema.entryListQuery }), controller.listEntries);
router.post(
  '/entries',
  requirePermission('time:track:own'),
  validate({ body: schema.entryCreate }),
  controller.createEntry
);
router.get('/entries/:id', validate({ params: schema.idParam }), controller.getEntry);
router.put(
  '/entries/:id',
  requirePermission('time:track:own'),
  validate({ params: schema.idParam, body: schema.entryUpdate }),
  controller.updateEntry
);
router.delete(
  '/entries/:id',
  requirePermission('time:track:own'),
  validate({ params: schema.idParam }),
  controller.deleteEntry
);

// ── timesheets ─────────────────────────────────────────────────────────────
router.get('/timesheets', validate({ query: schema.timesheetListQuery }), controller.listTimesheets);
router.post(
  '/timesheets',
  requirePermission('time:track:own'),
  validate({ body: schema.timesheetCreate }),
  controller.createTimesheet
);
router.get('/timesheets/:id', validate({ params: schema.idParam }), controller.getTimesheet);
router.post(
  '/timesheets/:id/submit',
  requirePermission('time:track:own'),
  validate({ params: schema.idParam }),
  controller.submitTimesheet
);
router.post(
  '/timesheets/:id/approve',
  requirePermission('time:approve'),
  validate({ params: schema.idParam, body: schema.reviewBody }),
  controller.approveTimesheet
);
router.post(
  '/timesheets/:id/reject',
  requirePermission('time:approve'),
  validate({ params: schema.idParam, body: schema.reviewBody }),
  controller.rejectTimesheet
);

// ── workload and reports ───────────────────────────────────────────────────
router.get('/workload', validate({ query: schema.workloadQuery }), controller.workload);
router.get(
  '/reports/estimated-vs-actual',
  validate({ query: schema.reportQuery }),
  controller.estimatedVsActual
);
router.get('/reports/utilization', validate({ query: schema.reportQuery }), controller.utilization);
router.get('/reports/by-project', validate({ query: schema.reportQuery }), controller.byProject);
router.get('/reports/by-task', validate({ query: schema.reportQuery }), controller.byTask);
router.get('/reports/weekly-trends', validate({ query: schema.trendQuery }), controller.weeklyTrends);

module.exports = router;
