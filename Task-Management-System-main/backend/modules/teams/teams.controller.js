'use strict';

/** HTTP layer for the teams module. */

const asyncHandler = require('../../utils/asyncHandler');
const { send, created } = require('../../utils/respond');
const pagination = require('../../utils/pagination');
const service = require('./teams.service');

const list = asyncHandler(async (req, res) => {
  const page = pagination.parse(req);
  const { rows, total } = await service.listTeams({
    ...page,
    search: req.query.search,
    departmentId: req.query.departmentId,
    leaderId: req.query.leaderId,
    memberId: req.query.memberId,
  });

  return send(req, res, {
    data: rows.map(service.toTeam),
    meta: pagination.meta(page, total),
    // Legacy: bare array (frontend/pages/teams.html iterates the result).
    legacy: rows.map(service.toLegacyTeam),
  });
});

const getOne = asyncHandler(async (req, res) => {
  const row = await service.getTeam(req.params.id);
  const team = service.toTeam(row);

  return send(req, res, {
    data: team,
    legacy: service.toLegacyTeam(row),
  });
});

const create = asyncHandler(async (req, res) => {
  const row = await service.createTeam(req.body, req.user, req);

  return created(req, res, {
    data: service.toTeam(row),
    legacy: { message: 'Team created', teamId: Number(row.id) },
  });
});

const update = asyncHandler(async (req, res) => {
  const row = await service.updateTeam(req.params.id, req.body, req.user, req);

  return send(req, res, {
    data: service.toTeam(row),
    legacy: { message: 'Team updated' },
  });
});

const remove = asyncHandler(async (req, res) => {
  const result = await service.deleteTeam(req.params.id, req.user, req);

  return send(req, res, {
    data: result,
    legacy: { message: 'Team deleted' },
  });
});

const members = asyncHandler(async (req, res) => {
  const rows = await service.listMembers(req.params.id);

  return send(req, res, {
    data: rows,
    // Legacy: bare array of raw rows.
    legacy: rows,
  });
});

const addMember = asyncHandler(async (req, res) => {
  const result = await service.addMember(req.params.id, req.body.user_id, req.user, req);

  return send(req, res, {
    data: result,
    legacy: { message: 'Member added' },
  });
});

const removeMember = asyncHandler(async (req, res) => {
  const result = await service.removeMember(
    req.params.id,
    req.params.userId,
    req.user,
    req
  );

  return send(req, res, {
    data: result,
    legacy: { message: 'Member removed' },
  });
});

module.exports = {
  list,
  getOne,
  create,
  update,
  remove,
  members,
  addMember,
  removeMember,
};
