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

// ── Phase 5 status lifecycle ────────────────────────────────────────────────
// Canonical statuses stored in the DB (the schema CHECK allows exactly these).
// `done` is a legacy alias accepted on input and normalised to `completed`.
const STATUS = ['backlog', 'todo', 'inprogress', 'in_review', 'blocked', 'completed', 'cancelled'];
const PRIORITY = ['high', 'medium', 'low', 'critical'];
const RECURRENCE_PATTERN =
  /^FREQ=(DAILY|WEEKLY|MONTHLY)($|;INTERVAL=[1-9]\d*$)/;

const title = z
  .string({ required_error: 'Title is required' })
  .trim()
  .min(1, 'Title is required')
  .max(200, 'Title must be at most 200 characters');

const description = nullableText(5000, 'Description must be at most 5000 characters');
const tags = nullableText(255, 'Tags must be at most 255 characters');

/** Accepts the canonical statuses plus the legacy `done` alias. */
const statusInput = z.enum([...STATUS, 'done'], {
  errorMap: () => ({ message: `Status must be one of: ${STATUS.join(', ')} (plus legacy "done")` }),
});

const estimatedHours = z.preprocess(
  (value) => (value === '' || value === undefined ? null : value),
  z.nullable(
    z.coerce
      .number()
      .min(0, 'Estimated hours cannot be negative')
      .max(1000, 'Estimated hours is unrealistically large')
  )
);

const recurrenceRule = z.preprocess(
  (value) => (value === '' ? null : value),
  z.nullable(
    z
      .string()
      .trim()
      .max(100)
      .regex(RECURRENCE_PATTERN, 'Use an RRULE such as FREQ=WEEKLY;INTERVAL=1 (FREQ=DAILY|WEEKLY|MONTHLY)')

  )
);

const createBody = z
  .object({
    title,
    description: description.optional(),
    priority: z.enum(PRIORITY).default('medium'),
    // Honoured at creation time. The original controller dropped it, so a task
    // created as "In Progress" silently became "To Do" (BUG-05).
    status: statusInput.default('todo').transform((value) => (value === 'done' ? 'completed' : value)),
    due_date: nullableDate.optional(),
    start_date: nullableDate.optional(),
    estimated_hours: estimatedHours.optional(),
    assigned_to: nullableId.optional(),
    team_id: nullableId.optional(),
    project_id: nullableId.optional(),
    parent_task_id: nullableId.optional(),
    recurrence_rule: recurrenceRule.optional(),
    tags: tags.optional(),
  })
  .superRefine((value, ctx) => {
    if (value.due_date && value.start_date && value.due_date < value.start_date) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['due_date'],
        message: 'The due date cannot precede the start date',
      });
    }
  });

const updateBody = z
  .object({
    title: title.optional(),
    description: description.optional(),
    priority: z.enum(PRIORITY).optional(),
    status: statusInput.optional().transform((value) => (value === 'done' ? 'completed' : value)),
    due_date: nullableDate.optional(),
    start_date: nullableDate.optional(),
    estimated_hours: estimatedHours.optional(),
    assigned_to: nullableId.optional(),
    team_id: nullableId.optional(),
    project_id: nullableId.optional(),
    recurrence_rule: recurrenceRule.optional(),
    tags: tags.optional(),
  })
  .superRefine((value, ctx) => {
    // Cross-field date order can only be validated when both dates are known;
    // partial updates carrying both are checked here, both-sides-in-DB cases in
    // the service (which sees the stored values).
    if (
      value.due_date && value.start_date && value.due_date < value.start_date
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['due_date'],
        message: 'The due date cannot precede the start date',
      });
    }
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: 'Provide at least one field to update',
  });

const statusBody = z.object({
  status: statusInput.transform((value) => (value === 'done' ? 'completed' : value)),
  // An authorised override for completing a task whose mandatory dependencies
  // are unfinished. Recorded as a waiver on every blocking dependency.
  override_reason: nullableText(500, 'Reason must be at most 500 characters').optional(),
});

// ── subtasks ────────────────────────────────────────────────────────────────

const subtaskCreate = z
  .object({
    title,
    description: description.optional(),
    priority: z.enum(PRIORITY).default('medium'),
    assigned_to: nullableId.optional(),
    due_date: nullableDate.optional(),
    start_date: nullableDate.optional(),
    estimated_hours: estimatedHours.optional(),
  })
  .superRefine((value, ctx) => {
    if (value.due_date && value.start_date && value.due_date < value.start_date) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['due_date'],
        message: 'The due date cannot precede the start date',
      });
    }
  });

// ── dependencies ────────────────────────────────────────────────────────────

const dependencyParam = z.object({
  id: z.coerce.number().int().positive(),
  dependencyId: z.coerce.number().int().positive(),
});

const dependencyCreate = z.object({
  depends_on_task_id: z.coerce.number().int().positive({
    message: 'A positive depends_on_task_id is required',
  }),
  // The schema CHECK only accepts finish_to_start today.
  dependency_type: z.literal('finish_to_start').default('finish_to_start'),
  is_mandatory: z.union([z.boolean(), z.number(), z.string()]).optional()
    .transform((value) =>
      value === undefined ? true : value === true || value === 1 || value === 'true' || value === '1'
    ),
  lag_days: z.coerce.number().int().min(0).max(365).default(0),
});

const waiveBody = z.object({
  reason: z
    .string({ required_error: 'A reason is required to record a waiver' })
    .trim()
    .min(3, 'Describe why this dependency is waived')
    .max(500, 'Reason must be at most 500 characters'),
});

// ── templates ───────────────────────────────────────────────────────────────

const templateIdParam = z.object({
  templateId: z.coerce.number().int().positive(),
});

const templateItem = z
  .object({
    title,
    description: description.optional(),
    priority: z.enum(PRIORITY).default('medium'),
    estimated_hours: estimatedHours.optional(),
    offset_days: z.coerce.number().int().min(0).max(365).default(0),
    position: z.coerce.number().int().min(0).max(999).default(0),
  })
  .strict();

const templateCreate = z
  .object({
    name: title,
    description: description.optional(),
    default_priority: z.enum(PRIORITY).default('medium'),
    default_estimated_hours: estimatedHours.optional(),
    is_active: z.union([z.boolean(), z.number(), z.string()]).optional()
      .transform((value) =>
        value === undefined ? true : value === true || value === 1 || value === 'true' || value === '1'
      ),
    items: z.array(templateItem).max(50).default([]),
  })
  .strict();

const templateUpdate = z
  .object({
    name: title.optional(),
    description: description.optional(),
    default_priority: z.enum(PRIORITY).optional(),
    default_estimated_hours: estimatedHours.optional(),
    is_active: z.union([z.boolean(), z.number(), z.string()]).optional()
      .transform((value) =>
        value === undefined ? undefined : value === true || value === 1 || value === 'true' || value === '1'
      ),
    // Full replacement of the item list when supplied; omit to keep items.
    items: z.array(templateItem).max(50).optional(),
  })
  .superRefine((value, ctx) => {
    if (Object.keys(value).length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Provide at least one field to update',
      });
    }
  });

const applyTemplateBody = z
  .object({
    template_id: nullableId,
    project_id: nullableId.optional(),
    team_id: nullableId.optional(),
    assigned_to: nullableId.optional(),
    start_date: nullableDate.optional(),
    due_date: nullableDate.optional(),
  })
  .refine((value) => value.template_id !== null, {
    message: 'A template_id is required',
    path: ['template_id'],
  });

// ── list queries ────────────────────────────────────────────────────────────

const listQuery = z.object({
  ...paginationQuery,
  status: statusInput.optional().transform((value) => (value === 'done' ? 'completed' : value)),
  priority: z.enum(PRIORITY).optional(),
  assigned_to: z.coerce.number().int().positive().optional(),
  team_id: z.coerce.number().int().positive().optional(),
  project_id: z.coerce.number().int().positive().optional(),
  parent_id: z.coerce.number().int().positive().optional(),
  template_id: z.coerce.number().int().positive().optional(),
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
  STATUS_TRANSITIONS: {
    backlog: ['todo', 'inprogress', 'cancelled'],
    todo: ['inprogress', 'blocked', 'backlog', 'cancelled'],
    inprogress: ['in_review', 'blocked', 'todo', 'completed', 'cancelled'],
    in_review: ['inprogress', 'completed', 'cancelled'],
    blocked: ['todo', 'inprogress', 'cancelled'],
    completed: [],
    cancelled: [],
  },
  idParam,
  createBody,
  updateBody,
  statusBody,
  subtaskCreate,
  dependencyParam,
  dependencyCreate,
  waiveBody,
  templateIdParam,
  templateCreate,
  templateUpdate,
  applyTemplateBody,
  commentBody: z.object({
    comment_text: z
      .string({ required_error: 'Comment text is required' })
      .trim()
      .min(1, 'Comment cannot be empty')
      .max(5000, 'Comment must be at most 5000 characters'),
    parent_comment_id: nullableId.optional(),
  }),
  approvalParam: idParam.extend({
    approvalId: z.coerce.number().int().positive('A numeric approval id is required'),
  }),
  approvalCreate: z.object({
    approver_id: nullableId.optional(),
    request_note: nullableText(1000, 'Note must be at most 1000 characters').optional(),
  }),
  approvalDecision: z.object({
    decision_note: nullableText(1000, 'Note must be at most 1000 characters').optional(),
  }),
  listQuery,
  activityQuery,
};
