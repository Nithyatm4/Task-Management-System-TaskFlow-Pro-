'use strict';

/**
 * Resource-level authorisation for projects.
 *
 * Route-level guards settle the *permission grants* (requirePermission);
 * this policy adds the resource rules:
 *
 *  - read:    `project:read:any`, or `project:read:own` while being the
 *             manager or a member (else 404 — enumeration defence)
 *  - update:  `project:update:any`, or `project:update:own` while being the
 *             project manager
 *  - members: `project:manage_members` plus update access on the project
 */

const ApiError = require('../../utils/ApiError');
const permissionService = require('../../services/permission.service');
const repository = require('./projects.repository');

function requireProjectAccess(required, fetchIdFrom) {
  return async (req, _res, next) => {
    try {
      const id = fetchIdFrom(req);
      const row = await repository.findById(id);
      if (!row) {
        throw ApiError.notFound('Project not found', undefined, 'PROJECT_NOT_FOUND');
      }

      const user = req.user;
      const readAny = await permissionService.check(user, 'project:read:any');
      const isManager = Number(row.manager_id) === Number(user.id);
      const isMember = await repository.isMember(id, Number(user.id));

      if (required === 'read') {
        if (!readAny) {
          if (!(isManager || isMember) || !(await permissionService.check(user, 'project:read:own'))) {
            throw ApiError.notFound('Project not found', undefined, 'PROJECT_NOT_FOUND');
          }
        }
        req.project = row;
        return next();
      }

      // update / members
      if (await permissionService.check(user, 'project:update:any')) {
        req.project = row;
        return next();
      }
      if (isManager && (await permissionService.check(user, 'project:update:own'))) {
        req.project = row;
        return next();
      }
      throw ApiError.forbidden('Only an authorized manager can modify this project', 'PERMISSION_DENIED');
    } catch (error) {
      next(error);
    }
  };
}

module.exports = {
  requireProjectAccess,
};
