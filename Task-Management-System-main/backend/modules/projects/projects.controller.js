'use strict';

/** HTTP layer for the projects module. */

const asyncHandler = require('../../utils/asyncHandler');
const { send, created } = require('../../utils/respond');
const pagination = require('../../utils/pagination');
const service = require('./projects.service');

const list = asyncHandler(async (req, res) => {
  const page = pagination.parse(req);
  const { rows, total } = await service.listProjects(
    {
      limit: page.limit,
      offset: page.offset,
      search: req.query.search,
      status: req.query.status,
      priority: req.query.priority,
      departmentId: req.query.departmentId,
      managerId: req.query.managerId,
      memberId: req.query.memberId,
      archived: req.query.archived === 'true',
    },
    req.user
  );

  return send(req, res, {
    data: rows.map(service.toProject),
    meta: pagination.meta(page, total),
    legacy: rows.map(service.toLegacyProject),
  });
});

const stats = asyncHandler(async (req, res) => {
  const [counts, deadlines] = await Promise.all([
    service.stats(),
    service.upcomingDeadlines(45, 5),
  ]);

  return send(req, res, {
    data: {
      ...counts,
      upcomingDeadlines: deadlines.map((row) => ({
        id: Number(row.id),
        name: row.name,
        status: row.status,
        endDate: row.end_date,
        priority: row.priority,
        managerId: row.manager_id,
        managerName: row.manager_name ?? null,
        memberCount: Number(row.member_count || 0),
      })),
    },
    legacy: counts,
  });
});

const getOne = asyncHandler(async (req, res) => {
  const row = await service.getProject(req.params.id, req.user);

  return send(req, res, {
    data: service.toProject(row),
    legacy: service.toLegacyProject(row),
  });
});

const create = asyncHandler(async (req, res) => {
  const row = await service.createProject(req.body, req.user, req);

  return created(req, res, {
    data: service.toProject(row),
    legacy: { message: 'Project created', projectId: Number(row.id) },
  });
});

const update = asyncHandler(async (req, res) => {
  const row = await service.updateProject(req.params.id, req.body, req.user, req);

  return send(req, res, {
    data: service.toProject(row),
    legacy: { message: 'Project updated' },
  });
});

const remove = asyncHandler(async (req, res) => {
  const row = await service.archiveProject(req.params.id, req.user, req);

  return send(req, res, {
    data: { id: Number(row.id), archived: true },
    legacy: { message: 'Project archived' },
  });
});

const restore = asyncHandler(async (req, res) => {
  const row = await service.restoreProject(req.params.id, req.user, req);

  return send(req, res, {
    data: { id: Number(row.id), archived: false, status: row.status },
    legacy: { message: 'Project restored' },
  });
});

const members = asyncHandler(async (req, res) => {
  const rows = await service.listMembers(req.params.id, req.user);

  return send(req, res, {
    data: rows,
    legacy: rows,
  });
});

const addMember = asyncHandler(async (req, res) => {
  const row = await service.addMember(req.params.id, req.body, req.user, req);

  return created(req, res, {
    data: service.toMember(row),
    legacy: { message: 'Member added' },
  });
});

const removeMember = asyncHandler(async (req, res) => {
  const result = await service.removeMember(req.params.id, req.params.userId, req.user, req);

  return send(req, res, {
    data: result,
    legacy: { message: 'Member removed' },
  });
});

// ── milestones (Phase 9) ────────────────────────────────────────────────────

const listMilestones = asyncHandler(async (req, res) => {
  const milestones = await service.listMilestones(req.params.id, req.user);
  return send(req, res, { data: milestones, legacy: milestones });
});

const createMilestone = asyncHandler(async (req, res) => {
  const milestone = await service.createMilestone(req.params.id, req.body, req.user, req);
  return created(req, res, { data: milestone, legacy: milestone });
});

const updateMilestone = asyncHandler(async (req, res) => {
  const milestone = await service.updateMilestone(
    req.params.id, req.params.milestoneId, req.body, req.user, req
  );
  return send(req, res, { data: milestone, legacy: milestone });
});

const deleteMilestone = asyncHandler(async (req, res) => {
  const result = await service.deleteMilestone(req.params.id, req.params.milestoneId, req.user, req);
  return send(req, res, { data: result, legacy: result });
});

const requestMilestoneApproval = asyncHandler(async (req, res) => {
  const approval = await service.requestMilestoneApproval(
    req.params.id, req.params.milestoneId, req.body, req.user, req
  );
  return created(req, res, { data: approval, legacy: approval });
});

const decideMilestoneApproval = (decision) => asyncHandler(async (req, res) => {
  const approval = await service.decideMilestoneApproval(
    req.params.id, req.params.milestoneId, req.params.approvalId, decision, req.body.decision_note, req.user, req
  );
  return send(req, res, { data: approval, legacy: approval });
});

module.exports = {
  list,
  stats,
  getOne,
  create,
  update,
  remove,
  restore,
  members,
  addMember,
  removeMember,

  // milestones (Phase 9)
  listMilestones,
  createMilestone,
  updateMilestone,
  deleteMilestone,
  requestMilestoneApproval,
  decideMilestoneApproval,
};
