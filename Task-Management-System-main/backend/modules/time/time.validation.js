'use strict';

/** Request schemas for the time tracking / workload module. */

const { z } = require('zod');
const {
  idParam,
  nullableId,
  nullableText,
  paginationQuery,
} = require('../../validators/common');

const dateString = z
  .string({ required_error: 'Date is required' })
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the YYYY-MM-DD format')
  .refine((value) => !Number.isNaN(Date.parse(value)), 'Enter a real calendar date');

const monthString = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use the YYYY-MM format');

const minutes = z.coerce
  .number()
  .int('Minutes must be a whole number')
  .min(1, 'Log at least one minute')
  .max(1440, 'A single entry cannot exceed 24 hours');

const description = nullableText(500, 'Description must be at most 500 characters');

const billable = z
  .union([z.boolean(), z.number(), z.string()])
  .transform((value) => {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'number') return value !== 0;
    return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());
  })
  .optional();

/** Body for a manual time entry. `entry_date` defaults to today. */
const entryCreate = z
  .object({
    entry_date: dateString.optional(),
    minutes,
    task_id: nullableId.optional(),
    project_id: nullableId.optional(),
    description,
    billable,
  })
  .strict();

/** Only the mutable fields: the entry date and owner never move. */
const entryUpdate = z
  .object({
    minutes: minutes.optional(),
    task_id: nullableId.optional(),
    project_id: nullableId.optional(),
    description,
    billable,
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: 'Provide at least one field to update',
  });

const timerStart = z
  .object({
    task_id: nullableId.optional(),
    project_id: nullableId.optional(),
    description,
    billable,
  })
  .strict();

const entryListQuery = z
  .object({
    ...paginationQuery,
    from: dateString.optional(),
    to: dateString.optional(),
    user_id: z.coerce.number().int().positive().optional(),
    task_id: z.coerce.number().int().positive().optional(),
    project_id: z.coerce.number().int().positive().optional(),
    status: z.enum(['draft', 'submitted', 'approved', 'rejected']).optional(),
    billable: z.enum(['true', 'false', '1', '0']).optional(),
  })
  .strict();

const timesheetCreate = z
  .object({
    week_start: dateString.optional(),
  })
  .strict();

const timesheetListQuery = z
  .object({
    ...paginationQuery,
    user_id: z.coerce.number().int().positive().optional(),
    status: z.enum(['draft', 'submitted', 'approved', 'rejected']).optional(),
    week_start: dateString.optional(),
    month: monthString.optional(),
    from: dateString.optional(),
    to: dateString.optional(),
  })
  .strict();

const reviewBody = z
  .object({
    comment: nullableText(500, 'Comment must be at most 500 characters'),
  })
  .strict();

const workloadQuery = z
  .object({
    week_start: dateString.optional(),
    department_id: z.coerce.number().int().positive().optional(),
    team_id: z.coerce.number().int().positive().optional(),
    project_id: z.coerce.number().int().positive().optional(),
    user_id: z.coerce.number().int().positive().optional(),
  })
  .strict();

const reportQuery = z
  .object({
    from: dateString.optional(),
    to: dateString.optional(),
    user_id: z.coerce.number().int().positive().optional(),
    project_id: z.coerce.number().int().positive().optional(),
  })
  .strict();

const trendQuery = z
  .object({
    weeks: z.coerce.number().int().min(1).max(52).optional(),
    user_id: z.coerce.number().int().positive().optional(),
  })
  .strict();

module.exports = {
  entryCreate,
  entryUpdate,
  timerStart,
  entryListQuery,
  timesheetCreate,
  timesheetListQuery,
  reviewBody,
  workloadQuery,
  reportQuery,
  trendQuery,
  idParam,
};
