'use strict';

/** HTTP layer for audit logs, approval history and chain verification. */

const asyncHandler = require('../../utils/asyncHandler');
const { send } = require('../../utils/respond');
const pagination = require('../../utils/pagination');
const service = require('./audit.service');

const logs = asyncHandler(async (req, res) => {
  const result = await service.listLogs(req.query);
  return send(req, res, {
    data: result.logs,
    meta: pagination.meta({ page: result.page, limit: result.limit }, result.total),
    legacy: result.logs,
  });
});

const summary = asyncHandler(async (req, res) => {
  const data = await service.summary(req.query);
  return send(req, res, { data, legacy: data });
});

const approvals = asyncHandler(async (req, res) => {
  const result = await service.approvalHistory(req.query);
  return send(req, res, {
    data: result.approvals,
    meta: pagination.meta({ page: result.page, limit: result.limit }, result.total),
    legacy: result.approvals,
  });
});

const verify = asyncHandler(async (req, res) => {
  const data = await service.verify();
  return send(req, res, { data, legacy: data });
});

module.exports = {
  logs,
  summary,
  approvals,
  verify,
};
