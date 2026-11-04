'use strict';

/** HTTP layer for management analytics. File exports bypass the JSON envelope. */

const asyncHandler = require('../../utils/asyncHandler');
const { send } = require('../../utils/respond');
const pagination = require('../../utils/pagination');
const reportExport = require('../../services/report-export.service');
const service = require('./analytics.service');

const overview = asyncHandler(async (req, res) => {
  const data = await service.overview(req.user);
  return send(req, res, { data, legacy: data });
});

const projects = asyncHandler(async (req, res) => {
  const result = await service.projectAnalytics(req.user, req.query);
  return send(req, res, {
    data: result.projects,
    meta: {
      ...pagination.meta({ page: result.page, limit: result.limit }, result.total),
    },
    legacy: result.projects,
  });
});

const employees = asyncHandler(async (req, res) => {
  const result = await service.employeeAnalytics(req.user, req.query);
  return send(req, res, {
    data: result.employees,
    meta: pagination.meta({ page: result.page, limit: result.limit }, result.total),
    legacy: result.employees,
  });
});

const teams = asyncHandler(async (req, res) => {
  const result = await service.teamAnalytics(req.user, req.query);
  return send(req, res, {
    data: result.teams,
    meta: pagination.meta({ page: result.page, limit: result.limit }, result.total),
    legacy: result.teams,
  });
});

const report = asyncHandler(async (req, res) => {
  const data = await service.report(req.user, req.params.kind, req.query);
  return send(req, res, { data, legacy: data });
});

/** Streams a CSV / Excel / PDF download; never wrapped in the JSON envelope. */
const exportReport = asyncHandler(async (req, res) => {
  const result = await service.exportReport(req.user, req.params.kind, req.query);
  return reportExport.send(res, result);
});

module.exports = {
  overview,
  projects,
  employees,
  teams,
  report,
  exportReport,
};
