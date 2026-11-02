'use strict';

/**
 * Shared validation primitives.
 *
 * Every module's `*.validation.js` composes these instead of re-declaring them,
 * so a rule such as "a password is 8–128 characters" exists exactly once. When a
 * policy changes it changes here and every endpoint follows.
 */

const { z } = require('zod');
const config = require('../config');

/** A path parameter that must be a positive integer. */
const idParam = z.object({
  id: z.coerce.number().int('Must be a whole number').positive('A positive id is required'),
});

/**
 * Accepts boolean, 0/1 and "0"/"1"/"true"/"false".
 * The legacy frontend posts form values as strings, so a plain `z.boolean()`
 * would reject legitimate requests.
 */
const booleanish = z.union([z.boolean(), z.number(), z.string()]).transform((value) => {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  const normalised = value.trim().toLowerCase();
  return normalised === '1' || normalised === 'true' || normalised === 'yes' || normalised === 'on';
});

/** `''` and `'null'` arrive from HTML forms and must mean "no value". */
const emptyToNull = (value) =>
  value === '' || value === undefined || value === 'null' ? null : value;

/** A nullable positive integer reference. */
const nullableId = z.preprocess(
  emptyToNull,
  z.nullable(z.coerce.number().int('Must be a whole number').positive('A positive id is required'))
);

/** A nullable `YYYY-MM-DD` date that must be a real calendar date. */
const nullableDate = z.preprocess(
  emptyToNull,
  z.nullable(
    z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the YYYY-MM-DD format')
      .refine((value) => !Number.isNaN(Date.parse(value)), 'Enter a real calendar date')
  )
);

/** A nullable trimmed string bounded by `max`. */
function nullableText(max, message) {
  return z.preprocess(
    emptyToNull,
    z.nullable(z.string().trim().max(max, message || `Must be at most ${max} characters`))
  );
}

const emailSchema = z
  .string({ required_error: 'Email is required' })
  .trim()
  .toLowerCase()
  .min(3)
  .max(150)
  .email('Enter a valid email address');

const passwordSchema = z
  .string({ required_error: 'Password is required' })
  .min(config.auth.passwordMinLength, `Password must be at least ${config.auth.passwordMinLength} characters`)
  .max(128, 'Password must be at most 128 characters');

const acceptedRoles = [...config.auth.roles, ...config.auth.legacyRoles];

const roleSchema = z
  .enum(acceptedRoles, {
    errorMap: () => ({ message: `Role must be one of: ${acceptedRoles.join(', ')}` }),
  })
  // Callers persist the canonical code; the legacy aliases exist only so that
  // an old client cannot fail while the frontend is migrated.
  .transform((value) =>
    value === 'admin'
      ? 'system_admin'
      : value === 'task_manager'
        ? 'project_manager'
        : value
  );

/** Standard `?page=&limit=` query fragment. */
const paginationQuery = {
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
};

module.exports = {
  idParam,
  booleanish,
  emptyToNull,
  nullableId,
  nullableDate,
  nullableText,
  emailSchema,
  passwordSchema,
  roleSchema,
  paginationQuery,
};
