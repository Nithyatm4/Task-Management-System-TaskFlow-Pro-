'use strict';

/** HTTP layer for time tracking, workload and workforce reports. */

const asyncHandler = require('../../utils/asyncHandler');
const { send, created } = require('../../utils/respond');
const pagination = require('../../utils/pagination');
const service = require('./time.service');

const getTimer = asyncHandler(async (req, res) => {
  const running = await service.getRunning(req.user);
  return send(req, res, { data: running, legacy: running });
});

const startTimer = asyncHandler(async (req, res) => {
  const entry = await service.startTimer(req.user, req.body);
  return created(req, res, { data: entry, legacy: entry });
});

const stopTimer = asyncHandler(async (req, res) => {
  const entry = await service.stopTimer(req.user);
  return send(req, res, { data: entry, legacy: entry });
});

const listEntries = asyncHandler(async (req, res) => {
  const result = await service.listEntries(req.user, req.query);
  return send(req, res, {
    data: result.entries,
    meta: pagination.meta({ page: result.page, limit: result.limit }, result.total),
    legacy: result.entries,
  });
});

const createEntry = asyncHandler(async (req, res) => {
  const entry = await service.createEntry(req.user, req.body);
  return created(req, res, { data: entry, legacy: entry });
});

const getEntry = asyncHandler(async (req, res) => {
  const entry = await service.getEntry(req.user, req.params.id);
  return send(req, res, { data: entry, legacy: entry });
});

const updateEntry = asyncHandler(async (req, res) => {
  const entry = await service.updateEntry(req.user, req.params.id, req.body);
  return send(req, res, { data: entry, legacy: entry });
});

const deleteEntry = asyncHandler(async (req, res) => {
  const result = await service.deleteEntry(req.user, req.params.id);
  return send(req, res, { data: result, legacy: result });
});

const listTimesheets = asyncHandler(async (req, res) => {
  const result = await service.listTimesheets(req.user, req.query);
  return send(req, res, {
    data: result.timesheets,
    meta: {
      ...pagination.meta({ page: result.page, limit: result.limit }, result.total),
      month: result.month || null,
    },
    legacy: result.timesheets,
  });
});

const createTimesheet = asyncHandler(async (req, res) => {
  const result = await service.createTimesheet(req.user, req.body);
  return send(req, res, {
    status: result.created ? 201 : 200,
    data: result.timesheet,
    meta: { created: result.created },
    legacy: result.timesheet,
  });
});

const getTimesheet = asyncHandler(async (req, res) => {
  const sheet = await service.getTimesheet(req.user, req.params.id);
  return send(req, res, { data: sheet, legacy: sheet });
});

const submitTimesheet = asyncHandler(async (req, res) => {
  const sheet = await service.submitTimesheet(req.user, req.params.id);
  return send(req, res, { data: sheet, legacy: sheet });
});

const approveTimesheet = asyncHandler(async (req, res) => {
  const sheet = await service.reviewTimesheet(req.user, req.params.id, 'approve', req.body);
  return send(req, res, { data: sheet, legacy: sheet });
});

const rejectTimesheet = asyncHandler(async (req, res) => {
  const sheet = await service.reviewTimesheet(req.user, req.params.id, 'reject', req.body);
  return send(req, res, { data: sheet, legacy: sheet });
});

const workload = asyncHandler(async (req, res) => {
  const result = await service.workload(req.user, req.query);
  return send(req, res, { data: result, legacy: result });
});

const estimatedVsActual = asyncHandler(async (req, res) => {
  const result = await service.estimatedVsActual(req.user, req.query);
  return send(req, res, { data: result, legacy: result });
});

const utilization = asyncHandler(async (req, res) => {
  const result = await service.utilizationReport(req.user, req.query);
  return send(req, res, { data: result, legacy: result });
});

const byProject = asyncHandler(async (req, res) => {
  const result = await service.timeByProject(req.user, req.query);
  return send(req, res, { data: result, legacy: result });
});

const byTask = asyncHandler(async (req, res) => {
  const result = await service.timeByTask(req.user, req.query);
  return send(req, res, { data: result, legacy: result });
});

const weeklyTrends = asyncHandler(async (req, res) => {
  const result = await service.weeklyTrends(req.user, req.query);
  return send(req, res, { data: result, legacy: result });
});

module.exports = {
  getTimer,
  startTimer,
  stopTimer,
  listEntries,
  createEntry,
  getEntry,
  updateEntry,
  deleteEntry,
  listTimesheets,
  createTimesheet,
  getTimesheet,
  submitTimesheet,
  approveTimesheet,
  rejectTimesheet,
  workload,
  estimatedVsActual,
  utilization,
  byProject,
  byTask,
  weeklyTrends,
};
