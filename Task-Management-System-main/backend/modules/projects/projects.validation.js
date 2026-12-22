'use strict';

/** Request schemas for the projects module. */

const { z } = require('zod');
const {
  idParam,
  nullableId,
  nullableDate,
  nullableText,
  paginationQuery,
} = require('../../validators/common');

const STATUS = ['planning', 'active', 'on_hold', 'completed', 'cancelled'];
const PRIORITY = ['low', 'medium', 'high', 'critical'];
const PROJECT_ROLE = ['manager', 'lead', 'member', 'viewer'];

const memberParams = z.object({
  id: z.coerce.number().int().positive('A numeric project id is required'),
  userId: z.coerce.number().int().positive('A numeric user id is required'),
});

const name = z
  .string({ required_error: 'Project name is required' })
  .trim()
  .min(2, 'Project name is required')
  .max(140);

const createBody = z
  .object({
    name,
    code: z.string().trim().max(30).optional()
      .or(z.literal('').transform(() => undefined)),
    description: nullableText(5000).optional(),
    department_id: nullableId.optional(),
    manager_id: z.coerce.number({ required_error: 'A project manager is required' }).int().positive('A valid project manager is required'),
    status: z.enum(STATUS).optional(),
    priority: z.enum(PRIORITY).optional(),
    start_date: nullableDate.optional(),
    end_date: nullableDate.optional(),
    memberIds: z
      .array(z.coerce.number().int().positive())
      .max(200, 'A project cannot have more than 200 initial members')
      .optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.start_date && value.end_date && value.end_date < value.start_date) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['end_date'],
        message: 'Project end date must not precede the start date',
      });
    }
  });

const updateBody = z
  .object({
    name: name.optional(),
    code: z.string().trim().max(30).optional().nullable(),
    description: nullableText(5000).optional(),
    department_id: nullableId.optional(),
    manager_id: z.coerce.number().int().positive().optional(),
    status: z.enum(STATUS).optional(),
    priority: z.enum(PRIORITY).optional(),
    start_date: nullableDate.optional(),
    end_date: nullableDate.optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.start_date && value.end_date && value.end_date < value.start_date) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['end_date'],
        message: 'Project end date must not precede the start date',
      });
    }
    if (Object.keys(value).length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Provide at least one field to update',
      });
    }
  });

const addMemberBody = z
  .object({
    user_id: z.coerce.number().int().positive('A numeric user id is required'),
    project_role: z.enum(PROJECT_ROLE).optional(),
  })
  .strict();

const listQuery = z.object({
  ...paginationQuery,
  search: z.string().trim().max(140).optional(),
  status: z.enum(STATUS).optional(),
  priority: z.enum(PRIORITY).optional(),
  departmentId: nullableId.optional(),
  managerId: nullableId.optional(),
  memberId: nullableId.optional(),
  archived: z.enum(['true', 'false']).optional(),
  sort: z.enum(['createdAt', 'name', 'endDate']).optional(),
  direction: z.enum(['asc', 'desc', 'ASC', 'DESC']).optional(),
});

// ── milestones (Phase 9) ────────────────────────────────────────────────────

const milestoneParams = z.object({
  id: z.coerce.number().int().positive(),
  milestoneId: z.coerce.number().int().positive('A numeric milestone id is required'),
});

const milestoneApprovalParams = z.object({
  id: z.coerce.number().int().positive(),
  milestoneId: z.coerce.number().int().positive('A numeric milestone id is required'),
  approvalId: z.coerce.number().int().positive('A numeric approval id is required'),
});

const milestoneCreate = z
  .object({
    name: z.string().trim().min(1, 'Milestone name is required').max(140),
    description: nullableText(2000, 'Description must be at most 2000 characters').optional(),
    due_date: nullableDate.optional(),
  })
  .strict();

const milestoneUpdate = z
  .object({
    name: z.string().trim().min(1, 'Milestone name is required').max(140).optional(),
    description: nullableText(2000, 'Description must be at most 2000 characters').optional(),
    due_date: nullableDate.optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: 'Provide at least one field to update',
  });

const milestoneApprovalRequest = z
  .object({
    approver_id: nullableId.optional(),
    request_note: nullableText(500, 'Note must be at most 500 characters').optional(),
  })
  .strict();

const milestoneDecision = z
  .object({
    decision_note: nullableText(500, 'Note must be at most 500 characters').optional(),
  })
  .strict();

module.exports = {
  idParam,
  memberParams,
  createBody,
  updateBody,
  addMemberBody,
  listQuery,
  milestoneParams,
  milestoneApprovalParams,
  milestoneCreate,
  milestoneUpdate,
  milestoneApprovalRequest,
  milestoneDecision,
  STATUS,
  PRIORITY,
  PROJECT_ROLE,
};
