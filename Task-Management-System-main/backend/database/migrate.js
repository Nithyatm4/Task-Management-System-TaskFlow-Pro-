'use strict';

/**
 * Migration runner (SQLite).
 *
 *   npm run db:migrate
 *
 * SQLite is embedded, so there is no database to create and no credentials to
 * supply: opening the file creates it. The runner:
 *
 *   1. opens (and, on a fresh checkout, creates) the database file;
 *   2. ensures the `schema_migrations` tracker exists;
 *   3. applies every unapplied `./migrations/*.sql` in filename order, each one
 *      inside a transaction together with its tracker row, so a failed
 *      migration leaves nothing half-applied;
 *   4. is idempotent — a second run reports "nothing to do".
 *
 * Foreign-key enforcement is disabled for the duration of each migration and
 * re-enabled afterwards. This is the documented SQLite procedure for rebuilding
 * a table that other tables reference (Phase 2 rebuilds `users`, `tasks` and
 * `notifications`). Immediately before COMMIT the runner executes
 * `PRAGMA foreign_key_check`; a migration that would leave a dangling row is
 * rolled back instead of committed.
 */

const fs = require('fs/promises');
const path = require('path');
const config = require('../config');
const logger = require('../config/logger');
const db = require('../config/database');

const MIGRATIONS_DIR = path.join(__dirname, 'migrations');

async function ensureTracker(connection) {
  connection.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      name       TEXT    NOT NULL,
      applied_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    )
  `);
  connection.exec(
    'CREATE UNIQUE INDEX IF NOT EXISTS uq_schema_migrations_name ON schema_migrations (name)'
  );
}

function appliedNames(connection) {
  return new Set(connection.prepare('SELECT name FROM schema_migrations').all().map((row) => row.name));
}

async function main() {
  config.assertValid();

  const connection = db.open();
  ensureTracker(connection);

  const applied = appliedNames(connection);
  const files = (await fs.readdir(MIGRATIONS_DIR))
    .filter((file) => file.endsWith('.sql'))
    .sort();

  if (files.length === 0) {
    logger.warn('migrate.no_files', { dir: MIGRATIONS_DIR });
    return;
  }

  logger.info('migrate.database_ready', {
    file: config.database.file,
    version: connection.prepare('SELECT sqlite_version() AS v').get().v,
    applied: applied.size,
    discovered: files.length,
  });

  let count = 0;

  for (const file of files) {
    if (applied.has(file)) {
      logger.debug('migrate.skipped', { file });
      continue;
    }

    const sql = await fs.readFile(path.join(MIGRATIONS_DIR, file), 'utf8');
    const startedAt = Date.now();

    logger.info('migrate.applying', { file });

    // PRAGMA foreign_keys is a no-op inside a transaction, so it must be
    // toggled around it.
    connection.exec('PRAGMA foreign_keys = OFF');
    connection.exec('BEGIN IMMEDIATE');
    try {
      connection.exec(sql);

      const violations = connection.prepare('PRAGMA foreign_key_check').all();
      if (violations.length > 0) {
        const preview = violations
          .slice(0, 5)
          .map((row) => `${row.table}#${row.rowid} → ${row.parent}`)
          .join(', ');
        throw new Error(`foreign key check failed after ${file}: ${preview}`);
      }

      connection
        .prepare('INSERT INTO schema_migrations (name) VALUES (?)')
        .run(file);
      connection.exec('COMMIT');
    } catch (error) {
      try {
        connection.exec('ROLLBACK');
      } catch {
        /* the transaction may already be gone */
      }
      throw error;
    } finally {
      connection.exec('PRAGMA foreign_keys = ON');
    }

    logger.info('migrate.applied', { file, durationMs: Date.now() - startedAt });
    count += 1;
  }

  if (count === 0) {
    logger.info('migrate.nothing_to_do', { total: files.length });
  } else {
    logger.info('migrate.complete', { applied: count, total: files.length });
  }

  process.stdout.write(
    `\n  Database ready\n    file    ${config.database.file}\n    applied ${count} new migration(s) of ${files.length}\n\n`
  );
}

main()
  .catch((error) => {
    logger.error('migrate.failed', { message: error.message, errcode: error.errcode });
    process.stderr.write(`\n  Migration failed: ${error.message}\n\n`);
    process.exit(1);
  })
  .finally(async () => {
    await db.close().catch(() => {});
  });
