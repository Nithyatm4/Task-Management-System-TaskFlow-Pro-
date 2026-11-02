'use strict';

/** HTTP layer for the departments module. */

const asyncHandler = require('../../utils/asyncHandler');
const { send, created } = require('../../utils/respond');
const pagination = require('../../utils/pagination');
const service = require('./departments.service');

const list = asyncHandler(async (req, res) => {
  const page = pagination.parse(req, { defaultLimit: 50, maxLimit: 100 });
  const { rows, total } = await service.listDepartments({
    ...page,
    search: req.query.search,
    isActive: req.query.isActive,
    parentId: req.query.parentId,
  });

  return send(req, res, {
    data: rows.map(service.toDepartment),
    meta: pagination.meta(page, total),
    legacy: rows.map(service.toLegacyDepartment),
  });
});

const getOne = asyncHandler(async (req, res) => {
  const row = await service.getDepartment(req.params.id);
  return send(req, res, {
    data: service.toDepartment(row),
    legacy: service.toLegacyDepartment(row),
  });
});

const create = asyncHandler(async (req, res) => {
  const department = await service.createDepartment(req.body, req.user, req);

  return created(req, res, {
    data: department,
    legacy: { message: 'Department created', department },
  });
});

const update = asyncHandler(async (req, res) => {
  const department = await service.updateDepartment(req.params.id, req.body, req.user, req);

  return send(req, res, {
    data: department,
    legacy: { message: 'Department updated', department },
  });
});

const remove = asyncHandler(async (req, res) => {
  const result = await service.deleteDepartment(req.params.id, req.user, req);

  return send(req, res, {
    data: result,
    legacy: { message: 'Department deactivated' },
  });
});

const members = asyncHandler(async (req, res) => {
  const rows = await service.listMembers(req.params.id);

  return send(req, res, {
    data: rows,
    legacy: rows,
  });
});

const teams = asyncHandler(async (req, res) => {
  const rows = await service.listTeams(req.params.id);

  return send(req, res, {
    data: rows,
    legacy: rows,
  });
});

const addMember = asyncHandler(async (req, res) => {
  const result = await service.addMember(req.params.id, req.body.user_id, req.user, req);

  return send(req, res, {
    data: result,
    legacy: { message: 'Employee assigned to department' },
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
    legacy: { message: 'Employee removed from department' },
  });
});

module.exports = {
  list,
  getOne,
  create,
  update,
  remove,
  members,
  teams,
  addMember,
  removeMember,
};
