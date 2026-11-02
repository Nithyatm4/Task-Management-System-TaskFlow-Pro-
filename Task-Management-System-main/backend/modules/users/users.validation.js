'use strict';

/** Request schemas for the users module. Composed from validators/common.js. */

const { z } = require('zod');
const {
  idParam,
  booleanish,
  emailSchema,
  passwordSchema,
  roleSchema,
  paginationQuery,
  nullableId,
  nullableDate,
  nullableText,
} = require('../../validators/common');

/** Kept as a named export for modules that only need the role enum. */
const role = roleSchema;

/** `/users/notifications/:id/read` — the id names a notification, not a user. */
const notificationIdParam = idParam;

const employeeCode = nullableText(50, 'Employee code must be at most 50 characters');
const jobTitle = nullableText(100, 'Job title must be at most 100 characters');
const phone = nullableText(30, 'Phone must be at most 30 characters');
const timezone = z.string().trim().min(1).max(64).optional();
const capacity = z.coerce
  .number()
  .min(0, 'Capacity cannot be negative')
  .max(168, 'Capacity cannot exceed 168 hours per week')
  .optional();

/**
 * Every field is optional so the endpoint behaves as PATCH even when reached
 * through PUT. The original implementation wrote all three columns
 * unconditionally, so a partial update nulled the name and returned 500.
 */
const updateBody = z
  .object({
    name: z.string().trim().min(2, 'Name must be at least 2 characters').max(100).optional(),
    email: emailSchema.optional(),
    role: roleSchema.optional(),
    is_active: booleanish.optional(),
    avatar: nullableText(255, 'Avatar must be at most 255 characters').optional(),
    department_id: nullableId.optional(),
    manager_id: nullableId.optional(),
    employee_code: employeeCode.optional(),
    job_title: jobTitle.optional(),
    phone: phone.optional(),
    hire_date: nullableDate.optional(),
    timezone,
    capacity_hours_per_week: capacity,
    must_change_password: booleanish.optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: 'Provide at least one field to update',
  });

const createBody = z
  .object({
    name: z.string().trim().min(2, 'Name must be at least 2 characters').max(100),
    email: emailSchema,
    password: passwordSchema,
    role: roleSchema.default('viewer'),
    department_id: nullableId.optional(),
    manager_id: nullableId.optional(),
    employee_code: employeeCode.optional(),
    job_title: jobTitle.optional(),
    phone: phone.optional(),
    hire_date: nullableDate.optional(),
    timezone,
    capacity_hours_per_week: capacity,
    must_change_password: booleanish.optional(),
  })
  .strict();

const listQuery = z.object({
  ...paginationQuery,
  role: roleSchema.optional(),
  search: z.string().trim().max(100).optional(),
  isActive: booleanish.optional(),
  departmentId: nullableId.optional(),
  managerId: nullableId.optional(),
});

const activityQuery = z.object({
  ...paginationQuery,
});

module.exports = {
  role,
  booleanish,
  idParam,
  notificationIdParam,
  updateBody,
  createBody,
  listQuery,
  activityQuery,
};
