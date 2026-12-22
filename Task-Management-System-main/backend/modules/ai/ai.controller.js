'use strict';

/** HTTP layer for the AI assistant module. */

const asyncHandler = require('../../utils/asyncHandler');
const { send, created } = require('../../utils/respond');
const pagination = require('../../utils/pagination');
const service = require('./ai.service');

const status = asyncHandler(async (req, res) => {
  const data = await service.getStatus(req.user);
  return send(req, res, { data, legacy: data });
});

const listRecommendations = asyncHandler(async (req, res) => {
  const result = await service.listRecommendations(req.user, req.query);
  return send(req, res, {
    data: result.items,
    meta: pagination.meta({ page: result.page, limit: result.limit }, result.total),
    legacy: result.items,
  });
});

const getRecommendation = asyncHandler(async (req, res) => {
  const data = await service.getRecommendation(Number(req.params.id), req.user);
  return send(req, res, { data, legacy: data });
});

const reviewRecommendation = asyncHandler(async (req, res) => {
  const data = await service.reviewRecommendation(
    Number(req.params.id),
    req.body,
    req.user,
    req
  );
  return send(req, res, { data, legacy: data });
});

const applyRecommendation = asyncHandler(async (req, res) => {
  const data = await service.applyRecommendation(
    Number(req.params.id),
    req.body || {},
    req.user,
    req
  );
  return send(req, res, { data, legacy: data });
});

const generateTaskPlan = asyncHandler(async (req, res) => {
  const data = await service.generateTaskPlan(
    Number(req.params.id),
    req.body,
    req.user,
    req
  );
  return created(req, res, { data, legacy: data });
});

const generateProjectSummary = asyncHandler(async (req, res) => {
  const data = await service.generateProjectSummary(
    Number(req.params.id),
    req.body || {},
    req.user,
    req
  );
  return created(req, res, { data, legacy: data });
});

const generatePriority = asyncHandler(async (req, res) => {
  const data = await service.generatePriorityRecommendation(
    Number(req.params.id),
    req.user,
    req
  );
  return created(req, res, { data, legacy: data });
});

const generateWorkload = asyncHandler(async (req, res) => {
  const data = await service.generateWorkloadRecommendations(
    req.body || {},
    req.user,
    req
  );
  return created(req, res, { data, legacy: data });
});

const generateRisk = asyncHandler(async (req, res) => {
  const data = await service.generateRiskAnalysis(
    req.body?.project_id ?? null,
    req.user,
    req
  );
  return created(req, res, { data, legacy: data });
});

module.exports = {
  status,
  listRecommendations,
  getRecommendation,
  reviewRecommendation,
  applyRecommendation,
  generateTaskPlan,
  generateProjectSummary,
  generatePriority,
  generateWorkload,
  generateRisk,
};
