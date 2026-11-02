'use strict';

/** Team routes. */

const express = require('express');
const validate = require('../../middleware/validate');
const { authenticate } = require('../../middleware/auth');
const { requirePermission } = require('../../middleware/authorize');
const controller = require('./teams.controller');
const schema = require('./teams.validation');

const router = express.Router();

router.use(authenticate);

router.get(
  '/',
  requirePermission('team:read'),
  validate({ query: schema.listQuery }),
  controller.list
);
router.post(
  '/',
  requirePermission('team:create'),
  validate({ body: schema.createBody }),
  controller.create
);

router.get(
  '/:id',
  requirePermission('team:read'),
  validate({ params: schema.idParam }),
  controller.getOne
);
router.patch(
  '/:id',
  requirePermission('team:manage'),
  validate({ params: schema.idParam, body: schema.updateBody }),
  controller.update
);
router.delete(
  '/:id',
  requirePermission('team:manage'),
  validate({ params: schema.idParam }),
  controller.remove
);

router.get(
  '/:id/members',
  requirePermission('team:read'),
  validate({ params: schema.idParam }),
  controller.members
);
router.post(
  '/:id/members',
  requirePermission('team:manage_members'),
  validate({ params: schema.idParam, body: schema.addMemberBody }),
  controller.addMember
);
router.delete(
  '/:id/members/:userId',
  requirePermission('team:manage_members'),
  validate({ params: schema.memberParams }),
  controller.removeMember
);

module.exports = router;
