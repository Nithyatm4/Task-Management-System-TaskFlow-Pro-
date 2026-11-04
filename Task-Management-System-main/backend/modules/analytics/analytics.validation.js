'use strict';

/** Request schemas for the analytics and reporting module (Phase 8). */

const { z } = require('zod');
const { paginationQuery } = require('../../validators/common');

const dateString = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the YYYY-MM-DD format')
  .refine((value) => !Number.isNaN(Date.parse(value)), 'Enter a real calendar date');

const positiveId = z.coerce.number().int().positive();

const search = z.string().trim().max(100).optional();
const direction = z.enum(['asc', 'desc']).optional();

const overviewQuery = z.object({}).strict();

const projectQuery = z
  .object({
    ...paginationQuery,
    status: z.enum(['planning', 'active', 'on_hold', 'completed', 'archived', 'cancelled']).optional(),
    department_id: positiveId.optional(),
    manager_id: positiveId.optional(),
    search,
    sort: z.enum(['name', 'status', 'priority', 'progress', 'tasks', 'delayed', 'end_date']).optional(),
    direction,
  })
  .strict();

const employeeQuery = z
  .object({
    ...paginationQuery,
    department_id: positiveId.optional(),
    team_id: positiveId.optional(),
    search,
    from: dateString.optional(),
    to: dateString.optional(),
    sort: z
      .enum(['name', 'open_tasks', 'completed_tasks', 'overdue_tasks', 'estimated_hours', 'actual_hours', 'completion_rate'])
      .optional(),
    direction,
  })
  .strict();

const teamQuery = z
  .object({
    ...paginationQuery,
    department_id: positiveId.optional(),
    search,
    sort: z
      .enum(['name', 'members', 'open_tasks', 'completed_tasks', 'overdue_tasks', 'completion_rate', 'projects'])
      .optional(),
    direction,
  })
  .strict();

/**
 * Report filters. `status` means "project status" for the projects report and
 * "timesheet status" for the timesheets report; the service validates it per
 * kind so one schema can serve both.
 */
const reportQuery = z
  .object({
    from: dateString.optional(),
    to: dateString.optional(),
    status: z.string().trim().max(20).optional(),
    department_id: positiveId.optional(),
    team_id: positiveId.optional(),
    user_id: positiveId.optional(),
  })
  .strict();

const exportQuery = reportQuery.extend({
  format: z.enum(['csv', 'xls', 'pdf']).default('csv'),
});

module.exports = {
  overviewQuery,
  projectQuery,
  employeeQuery,
  teamQuery,
  reportQuery,
  exportQuery,
};
