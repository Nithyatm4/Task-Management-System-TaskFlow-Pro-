'use strict';

/** Request schemas for the tasks module. */

const { z } = require('zod');
const {
  idParam,
  nullableId,
  nullableDate,
  nullableText,
  paginationQuery,
} = require('../../validators/common');

const STATUS = ['todo', 'inprogress', 'done'];
const PRIORITY = ['high', 'medium', 'low'];

const title = z
  .string({ required_error: 'Title is required' })
  .trim()
  .min(1, 'Title is required')
  .max(200, 'Title must be at most 200 characters');

const description = nullableText(5000, 'Description must be at most 5000 characters');
const tags = nullableText(255, 'Tags must be at most 255 characters');

const createBody = z.object({
  title,
  description: description.optional(),
  priority: z.enum(PRIORITY).default('medium'),
  // Honoured at creation time. The original controller dropped it, so a task
  // created as "In Progress" silently became "To Do" (BUG-05).
  status: z.enum(STATUS).default('todo'),
  due_date: nullableDate.optional(),
  assigned_to: nullableId.optional(),
  team_id: nullableId.optional(),
  project_id: nullableId.optional(),
  tags: tags.optional(),
});

const updateBody = z
  .object({
    title: title.optional(),
    description: description.optional(),
    priority: z.enum(PRIORITY).optional(),
    status: z.enum(STATUS).optional(),
    due_date: nullableDate.optional(),
    assigned_to: nullableId.optional(),
    team_id: nullableId.optional(),
    project_id: nullableId.optional(),
    tags: tags.optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: 'Provide at least one field to update',
  });

const statusBody = z.object({
  status: z.enum(STATUS, {
    errorMap: () => ({ message: `Status must be one of: ${STATUS.join(', ')}` }),
  }),
});

const commentBody = z.object({
  comment_text: z
    .string({ required_error: 'Comment text is required' })
    .trim()
    .min(1, 'Comment cannot be empty')
    .max(5000, 'Comment must be at most 5000 characters'),
});

const listQuery = z.object({
  ...paginationQuery,
  status: z.enum(STATUS).optional(),
  priority: z.enum(PRIORITY).optional(),
  assigned_to: z.coerce.number().int().positive().optional(),
  team_id: z.coerce.number().int().positive().optional(),
  project_id: z.coerce.number().int().positive().optional(),
  search: z.string().trim().max(100).optional(),
  sort: z.enum(['createdAt', 'dueDate', 'priority', 'status', 'title']).optional(),
  order: z.enum(['asc', 'desc']).optional(),
  overdue: z
    .union([z.boolean(), z.string()])
    .optional()
    .transform((value) => value === true || value === 'true' || value === '1'),
});

const activityQuery = z.object({
  ...paginationQuery,
  taskId: z.coerce.number().int().positive().optional(),
  userId: z.coerce.number().int().positive().optional(),
});

module.exports = {
  STATUS,
  PRIORITY,
  idParam,
  createBody,
  updateBody,
  statusBody,
  commentBody,
  listQuery,
  activityQuery,
};
