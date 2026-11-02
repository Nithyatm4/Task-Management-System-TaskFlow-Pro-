'use strict';

/**
 * Reference-data seed (idempotent).
 *
 *   npm run db:seed:reference
 *
 * Applies `seeds/001_reference_data.sql`: the permission catalogue and the
 * role → permission grants. Safe to re-run after adding a permission.
 */

const fs = require('fs/promises');
const path = require('path');
const config = require('../config');
const db = require('../config/database');
const logger = require('../config/logger');

const SEED_FILE = path.join(__dirname, 'seeds', '001_reference_data.sql');

async function main() {
  config.assertValid();

  const sql = await fs.readFile(SEED_FILE, 'utf8');

  await db.transaction(async () => {
    db.open().exec(sql);
  });

  const counts = await db.queryOne(
    `SELECT (SELECT COUNT(*) FROM roles)             AS roles,
            (SELECT COUNT(*) FROM permissions)       AS permissions,
            (SELECT COUNT(*) FROM role_permissions)  AS grants`
  );

  logger.info('seed.reference_applied', counts);
  process.stdout.write(
    `\n  Reference data ready\n    roles        ${counts.roles}\n    permissions  ${counts.permissions}\n    grants       ${counts.grants}\n\n`
  );
}

main()
  .catch((error) => {
    logger.error('seed.reference_failed', { message: error.message, errcode: error.errcode });
    process.stderr.write(`\n  Reference seed failed: ${error.message}\n\n`);
    process.exit(1);
  })
  .finally(async () => {
    await db.close().catch(() => {});
  });
