'use strict';

/** Request schemas for the audit module (Phase 9). */

const { z } = require('zod');
const { paginationQuery } = require('../../validators/common');

const dateString = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the YYYY-MM-DD format')
  .refine((value) => !Number.isNaN(Date.parse(value)), 'Enter a real calendar date');

const positiveId = z.coerce.number().int().positive();

const auditListQuery = z
  .object({
    ...paginationQuery,
    actor_id: positiveId.optional(),
    entity_type: z.enum(['task', 'project', 'project_milestone', 'user', 'team',
      'department', 'timesheet', 'time_entry', 'session', 'comment', 'attachment',
      'ai_recommendation']).optional(),
    entity_id: positiveId.optional(),
    action: z.string().trim().max(60).optional(),
    from: dateString.optional(),
    to: dateString.optional(),
  })
  .strict();

const auditSummaryQuery = z
  .object({
    from: dateString.optional(),
    to: dateString.optional(),
  })
  .strict();

const approvalHistoryQuery = z
  .object({
    ...paginationQuery,
    entity_type: z.enum(['task', 'project', 'project_milestone', 'timesheet']).optional(),
    status: z.enum(['pending', 'approved', 'rejected', 'cancelled']).optional(),
    requested_by: positiveId.optional(),
    approver_id: positiveId.optional(),
    from: dateString.optional(),
    to: dateString.optional(),
  })
  .strict();

module.exports = {
  auditListQuery,
  auditSummaryQuery,
  approvalHistoryQuery,
};
