'use strict';

/** Request schemas for the notifications module. */

const { z } = require('zod');
const { idParam, paginationQuery } = require('../../validators/common');

const EVENT_TYPES = [
  'deadline',
  'assigned',
  'updated',
  'completed',
  'comment',
  'reassigned',
  'deadline_changed',
  'deadline_approaching',
  'mention',
  'approval_request',
  'approval_result',
  'project_update',
];

const listQuery = z.object({
  ...paginationQuery,
  unreadOnly: z
    .union([z.boolean(), z.string()])
    .optional()
    .transform((value) => value === true || value === 'true' || value === '1'),
  type: z.enum(EVENT_TYPES).optional(),
});

const preferenceEntry = z
  .object({
    event_type: z.enum(EVENT_TYPES),
    in_app: z.boolean().optional(),
    email: z.boolean().optional(),
  })
  .refine((entry) => entry.in_app !== undefined || entry.email !== undefined, {
    message: 'Provide in_app and/or email',
  });

const preferencesBody = z.object({
  preferences: z.array(preferenceEntry).min(1, 'At least one preference is required'),
});

module.exports = { idParam, listQuery, preferencesBody };
