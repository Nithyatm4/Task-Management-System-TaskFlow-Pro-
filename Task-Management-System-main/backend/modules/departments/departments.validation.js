'use strict';

/** Request schemas for the departments module. */

const { z } = require('zod');
const {
  idParam,
  booleanish,
  nullableId,
  nullableText,
  paginationQuery,
} = require('../../validators/common');

const memberParams = z.object({
  id: z.coerce.number().int().positive('A numeric department id is required'),
  userId: z.coerce.number().int().positive('A numeric user id is required'),
});

const createBody = z
  .object({
    name: z
      .string({ required_error: 'Department name is required' })
      .trim()
      .min(2, 'Department name is required')
      .max(100),
    code: nullableText(20, 'Code must be at most 20 characters').optional(),
    description: nullableText(5000).optional(),
    manager_id: nullableId.optional(),
    parent_id: nullableId.optional(),
    is_active: booleanish.optional(),
  })
  .strict();

const updateBody = z
  .object({
    name: z.string().trim().min(2, 'Department name is required').max(100).optional(),
    code: nullableText(20, 'Code must be at most 20 characters').optional(),
    description: nullableText(5000).optional(),
    manager_id: nullableId.optional(),
    parent_id: nullableId.optional(),
    is_active: booleanish.optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: 'Provide at least one field to update',
  });

const memberBody = z.object({
  user_id: z.coerce.number().int().positive('A numeric user id is required'),
});

const listQuery = z.object({
  ...paginationQuery,
  search: z.string().trim().max(100).optional(),
  isActive: booleanish.optional(),
  parentId: nullableId.optional(),
});

module.exports = {
  idParam,
  memberParams,
  createBody,
  updateBody,
  memberBody,
  listQuery,
};
