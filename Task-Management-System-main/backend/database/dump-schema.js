'use strict';

/**
 * Schema dump.
 *
 *   npm run db:schema
 *
 * Regenerates `backend/database/schema.sql` from the live database. The dump is
 * generated rather than hand-maintained so it can never drift from the
 * migrations. `schema.sql` is a reference/portability artefact: migrations
 * remain the source of truth, and applying schema.sql to an empty database is
 * equivalent to running every migration.
 */

const fs = require('fs/promises');
const path = require('path');
const config = require('../config');
const db = require('../config/database');
const logger = require('../config/logger');

const OUTPUT = path.join(__dirname, 'schema.sql');

const ORDER = {
  table: 0,
  index: 1,
  view: 2,
  trigger: 3,
};

async function main() {
  config.assertValid();

  const objects = await db.query(
    `SELECT type, name, sql
       FROM sqlite_master
      WHERE sql IS NOT NULL
        AND name NOT LIKE 'sqlite_%'
      ORDER BY type, name`
  );

  objects.sort((a, b) => {
    const byType = (ORDER[a.type] ?? 9) - (ORDER[b.type] ?? 9);
    return byType !== 0 ? byType : a.name.localeCompare(b.name);
  });

  const header = [
    '-- ============================================================================',
    '-- TaskFlow Pro - consolidated SQLite schema',
    '-- ============================================================================',
    '-- GENERATED FILE - do not edit by hand.',
    '-- Regenerate with: npm run db:schema',
    '--',
    `-- Generated: ${new Date().toISOString()}`,
    '-- Source of truth: backend/database/migrations/*.sql',
    '--',
    '-- Applying this file to an empty database produces the same schema as running',
    '-- every migration in order. Reference data (permissions, grants) lives in',
    '-- backend/database/seeds/ and is not part of the DDL dump.',
    '-- ============================================================================',
    '',
    'PRAGMA foreign_keys = ON;',
    '',
  ].join('\n');

  const body = objects
    .map((object) => `-- ${object.type}: ${object.name}\n${object.sql};`)
    .join('\n\n');

  await fs.writeFile(OUTPUT, `${header}${body}\n`, 'utf8');

  logger.info('schema.dumped', { file: OUTPUT, objects: objects.length });
  process.stdout.write(`\n  Schema written to ${OUTPUT} (${objects.length} objects)\n\n`);
}

main()
  .catch((error) => {
    logger.error('schema.dump_failed', { message: error.message });
    process.stderr.write(`\n  Schema dump failed: ${error.message}\n\n`);
    process.exit(1);
  })
  .finally(async () => {
    await db.close().catch(() => {});
  });
