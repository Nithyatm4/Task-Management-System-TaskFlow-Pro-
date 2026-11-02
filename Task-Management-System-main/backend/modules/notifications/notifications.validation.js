'use strict';

/** Request schemas for the notifications module. */

const { z } = require('zod');
const { idParam, paginationQuery } = require('../../validators/common');

const listQuery = z.object({
  ...paginationQuery,
  unreadOnly: z
    .union([z.boolean(), z.string()])
    .optional()
    .transform((value) => value === true || value === 'true' || value === '1'),
});

module.exports = { idParam, listQuery };
