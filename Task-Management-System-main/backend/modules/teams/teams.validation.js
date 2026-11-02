'use strict';

/** Request schemas for the teams module. */

const { z } = require('zod');
const {
  idParam,
  nullableText,
  nullableId,
  paginationQuery,
} = require('../../validators/common');

const memberParams = z.object({
  id: z.coerce.number().int().positive('A numeric team id is required'),
  userId: z.coerce.number().int().positive('A numeric user id is required'),
});

const createBody = z
  .object({
    name: z
      .string({ required_error: 'Team name is required' })
      .trim()
      .min(2, 'Team name is required')
      .max(100),
    description: nullableText(5000).optional(),
    department_id: nullableId.optional(),
    leader_id: nullableId.optional(),
    memberIds: z
      .array(z.coerce.number().int().positive())
      .max(200, 'A team cannot have more than 200 initial members')
      .optional(),
  })
  .strict();

const updateBody = z
  .object({
    name: z.string().trim().min(2, 'Team name is required').max(100).optional(),
    description: nullableText(5000).optional(),
    department_id: nullableId.optional(),
    leader_id: nullableId.optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: 'Provide at least one field to update',
  });

const addMemberBody = z.object({
  user_id: z.coerce.number().int().positive('A numeric user id is required'),
});

const listQuery = z.object({
  ...paginationQuery,
  search: z.string().trim().max(100).optional(),
  departmentId: nullableId.optional(),
  leaderId: nullableId.optional(),
  memberId: nullableId.optional(),
});

module.exports = {
  idParam,
  memberParams,
  createBody,
  updateBody,
  addMemberBody,
  listQuery,
};
