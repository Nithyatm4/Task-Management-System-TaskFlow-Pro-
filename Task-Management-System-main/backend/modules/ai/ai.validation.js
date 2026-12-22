'use strict';

/** Request validation schemas for the AI assistant module. */

const { z } = require('zod');

const KINDS = ['task_generation', 'priority', 'deadline_risk', 'workload', 'summary'];
const STATUSES = ['pending', 'accepted', 'rejected', 'applied'];
const PRIORITIES = ['low', 'medium', 'high', 'critical'];

function emptyToUndefined(value) {
  return value === '' || value === null || value === undefined || value === 'null'
    ? undefined
    : value;
}

function optionalTrimmed(max) {
  return z.preprocess(
    (value) => {
      const cleaned = emptyToUndefined(value);
      return typeof cleaned === 'string' ? cleaned.trim() : cleaned;
    },
    z.string().min(1).max(max).optional()
  );
}

const optionalId = z.preprocess(
  emptyToUndefined,
  z.coerce.number().int('Must be a whole number').positive('Must be a positive id').optional()
);

function optionalEnum(values) {
  return z.preprocess(emptyToUndefined, z.enum(values).optional());
}

function isValidDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

const idParam = z.object({
  id: z.coerce.number().int('Must be a whole number').positive('A positive id is required'),
});

const listQuery = z.object({
  kind: optionalEnum(KINDS),
  status: optionalEnum(STATUSES),
  project_id: optionalId,
  task_id: optionalId,
  limit: z.coerce.number().int().min(1).max(50).default(20),
  offset: z.coerce.number().int().min(0).max(100000).default(0),
});

const generateTasksBody = z.object({
  description: z
    .string({ required_error: 'A project description is required' })
    .trim()
    .min(5, 'Describe the project in at least 5 characters')
    .max(5000, 'The project description must be at most 5000 characters'),
  focus: optionalTrimmed(200),
});

const summaryBody = z.object({
  focus: optionalTrimmed(200),
});

const workloadBody = z.object({
  project_id: optionalId,
  task_id: optionalId,
  week_start: z.preprocess(
    emptyToUndefined,
    z.string().refine(isValidDate, 'Use a real date in YYYY-MM-DD format').optional()
  ),
});

const riskBody = z.object({
  project_id: optionalId,
});

const reviewBody = z.object({
  decision: z.enum(['accept', 'reject'], {
    required_error: 'Decision is required',
    invalid_type_error: 'Decision must be accept or reject',
  }),
  note: optionalTrimmed(500),
});

const applyBody = z.object({
  refs: z.array(z.string().trim().min(1).max(20)).min(1).max(30).optional(),
});

module.exports = {
  KINDS,
  STATUSES,
  PRIORITIES,
  idParam,
  listQuery,
  generateTasksBody,
  summaryBody,
  workloadBody,
  riskBody,
  reviewBody,
  applyBody,
};
