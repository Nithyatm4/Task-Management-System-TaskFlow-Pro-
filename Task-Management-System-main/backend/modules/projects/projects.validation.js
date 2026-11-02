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

module.exports = {
  idParam,
  memberParams,
  createBody,
  updateBody,
  addMemberBody,
  listQuery,
  STATUS,
  PRIORITY,
  PROJECT_ROLE,
};
