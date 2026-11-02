'use strict';

/** HTTP layer for the users module. */

const asyncHandler = require('../../utils/asyncHandler');
const { send, created } = require('../../utils/respond');
const pagination = require('../../utils/pagination');
const service = require('./users.service');

const list = asyncHandler(async (req, res) => {
  const page = pagination.parse(req);
  const { users, total } = await service.listUsers({
    ...page,
    role: req.query.role,
    search: req.query.search,
    isActive: req.query.isActive,
    departmentId: req.query.departmentId,
    managerId: req.query.managerId,
  });

  return send(req, res, {
    data: users.map(service.toPublicUser),
    meta: pagination.meta(page, total),
    // Legacy: bare array, exactly as the original admin dashboard expects.
    legacy: users.map(service.toLegacyUser),
  });
});

/**
 * Assignable users. New in this build: resolves BUG-04, where a task manager
 * could create a task but had no way to populate the assignee dropdown.
 */
const assignable = asyncHandler(async (req, res) => {
  const users = await service.listAssignable();

  const mapped = users.map((row) => ({
    id: Number(row.id),
    name: row.name,
    email: row.email,
    role: row.role,
    avatar: row.avatar ?? null,
    jobTitle: row.job_title ?? null,
    departmentId: row.department_id === null || row.department_id === undefined
      ? null
      : Number(row.department_id),
    departmentName: row.department_name ?? null,
    capacityHoursPerWeek: Number(row.capacity_hours_per_week || 40),
  }));

  return send(req, res, { data: mapped, legacy: mapped });
});

const getOne = asyncHandler(async (req, res) => {
  const user = await service.getUser(req.params.id);
  return send(req, res, { data: user, legacy: user });
});

const createOne = asyncHandler(async (req, res) => {
  const user = await service.createUser(req.body, req.user, req);

  return created(req, res, {
    data: user,
    legacy: { message: 'User created', user },
  });
});

const update = asyncHandler(async (req, res) => {
  const user = await service.updateUser(req.params.id, req.body, req.user, req);

  return send(req, res, {
    data: user,
    legacy: { message: 'User updated' },
  });
});

const remove = asyncHandler(async (req, res) => {
  const result = await service.deleteUser(req.params.id, req.user, req);

  return send(req, res, {
    data: result,
    legacy: { message: 'User deleted' },
  });
});

const resetPassword = asyncHandler(async (req, res) => {
  const result = await service.resetUserPassword(req.params.id, req.user, req);

  return send(req, res, {
    data: result,
    legacy: result,
  });
});

const activity = asyncHandler(async (req, res) => {
  const page = pagination.parse(req);
  const rows = await service.getUserActivity(req.params.id, page);

  return send(req, res, {
    data: rows,
    meta: pagination.meta(page, rows.length),
    legacy: rows,
  });
});

module.exports = {
  list,
  assignable,
  getOne,
  createOne,
  update,
  remove,
  resetPassword,
  activity,
};
