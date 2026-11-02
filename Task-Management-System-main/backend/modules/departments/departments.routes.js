'use strict';

/** Department routes. */

const express = require('express');
const validate = require('../../middleware/validate');
const { authenticate } = require('../../middleware/auth');
const { requirePermission } = require('../../middleware/authorize');
const controller = require('./departments.controller');
const schema = require('./departments.validation');

const router = express.Router();

router.use(authenticate);

router.get(
  '/',
  requirePermission('department:read'),
  validate({ query: schema.listQuery }),
  controller.list
);
router.post(
  '/',
  requirePermission('department:create'),
  validate({ body: schema.createBody }),
  controller.create
);

router.get(
  '/:id',
  requirePermission('department:read'),
  validate({ params: schema.idParam }),
  controller.getOne
);
router.patch(
  '/:id',
  requirePermission('department:update'),
  validate({ params: schema.idParam, body: schema.updateBody }),
  controller.update
);
router.delete(
  '/:id',
  requirePermission('department:delete'),
  validate({ params: schema.idParam }),
  controller.remove
);

router.get(
  '/:id/members',
  requirePermission('department:read'),
  validate({ params: schema.idParam }),
  controller.members
);
router.post(
  '/:id/members',
  requirePermission('department:update'),
  validate({ params: schema.idParam, body: schema.memberBody }),
  controller.addMember
);
router.delete(
  '/:id/members/:userId',
  requirePermission('department:update'),
  validate({ params: schema.memberParams }),
  controller.removeMember
);

router.get(
  '/:id/teams',
  requirePermission('department:read'),
  validate({ params: schema.idParam }),
  controller.teams
);

module.exports = router;
