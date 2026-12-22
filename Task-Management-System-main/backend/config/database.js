'use strict';

/**
 * SQLite data access.
 *
 * One embedded database file, one connection, zero external services. The public
 * surface is deliberately identical to the previous MySQL implementation so that
 * no module above this file had to change shape:
 *
 *   query(sql, params)   → rows (SELECT / PRAGMA)
 *   queryOne(sql, params)→ first row or null
 *   execute(sql, params) → { insertId, affectedRows }
 *   transaction(work)    → BEGIN IMMEDIATE / COMMIT / ROLLBACK
 *   probe()              → is the file reachable and is the schema complete?
 *   close()              → release the handle on shutdown
 *   likeEscape(value)    → keep `%` and `_` typed by a user literal
 *
 * Binding rules enforced here so that every caller is safe:
 *   - only parameter binding, never string interpolation;
 *   - `undefined` becomes `NULL` and booleans become `0`/`1`, because the
 *     SQLite driver rejects both outright;
 *   - `Date` objects are stored as ISO-8601 UTC text, matching what the MySQL
 *     driver used to hand to JSON serialisation.
 *
 * Concurrency: SQLite allows many readers but a single writer. WAL mode lets
 * reads proceed during a write, and the busy timeout makes concurrent writers
 * wait rather than fail. A write that holds the lock for longer than the timeout
 * surfaces as `SQLITE_BUSY`, which the error handler maps to 503.
 */

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const config = require('./index');
const logger = require('./logger');

/** Tables the application expects. Shared by startup, readiness and verify. */
const EXPECTED_TABLES = Object.freeze([
  // Phase 1 baseline
  'users',
  'teams',
  'team_members',
  'tasks',
  'attachments',
  'comments',
  'activity_logs',
  'notifications',
  'tags',
  'task_tags',
  // Phase 2 — identity and organisation
  'roles',
  'permissions',
  'role_permissions',
  'departments',
  'user_sessions',
  'password_reset_tokens',
  // Phase 2 — delivery
  'projects',
  'project_members',
  'task_dependencies',
  'task_templates',
  'task_template_items',
  'task_history',
  // Phase 2 — work measurement
  'timesheets',
  'time_entries',
  // Phase 2 — governance
  'audit_logs',
  'task_approvals',
  'project_milestones',
  'ai_recommendations',
  'notification_preferences',
  // migration bookkeeping
  'schema_migrations',
]);

const STATEMENT_CACHE_LIMIT = 200;

/** @type {import('node:sqlite').DatabaseSync|null} */
let connection = null;
/** @type {Map<string, import('node:sqlite').StatementSync>} */
let statements = new Map();
let shuttingDown = false;

function isMemory() {
  return config.database.file === ':memory:';
}

/**
 * Open (or return) the single connection.
 *
 * The file is created on first use rather than at require time, so requiring
 * `app.js` in a test or linter does not leave a stray database behind.
 *
 * @returns {import('node:sqlite').DatabaseSync}
 */
function open() {
  if (connection) return connection;

  if (!isMemory()) {
    const directory = path.dirname(config.database.file);
    fs.mkdirSync(directory, { recursive: true });
  }

  connection = new DatabaseSync(config.database.file, {
    timeout: config.database.busyTimeoutMs,
  });

  // WAL: readers do not block the writer. Memory databases report "memory".
  connection.exec('PRAGMA journal_mode = WAL');
  connection.exec('PRAGMA synchronous = NORMAL');
  connection.exec('PRAGMA foreign_keys = ON');
  connection.exec(`PRAGMA busy_timeout = ${config.database.busyTimeoutMs}`);
  statements = new Map();

  logger.debug('db.opened', {
    file: isMemory() ? ':memory:' : config.database.file,
    journalMode: connection.prepare('PRAGMA journal_mode').get()?.journal_mode,
  });

  return connection;
}

/**
 * Convert JavaScript values into something the driver can bind.
 * @param {Array} params
 */
function bindable(params) {
  if (!params || params.length === 0) return [];

  return params.map((value) => {
    if (value === undefined) return null;
    if (typeof value === 'boolean') return value ? 1 : 0;
    if (value instanceof Date) return value.toISOString();
    return value;
  });
}

/** Prepare (and cache) a statement against the live connection. */
function prepare(sql) {
  const cached = statements.get(sql);
  if (cached) return cached;

  const statement = open().prepare(sql);
  if (statements.size >= STATEMENT_CACHE_LIMIT) {
    statements.delete(statements.keys().next().value);
  }
  statements.set(sql, statement);
  return statement;
}

function normalizeSql(sql) {
  return String(sql).replace(/\s+/g, ' ').trim();
}

/**
 * Run a statement and return its rows.
 * @param {string} sql SQL with `?` placeholders only.
 * @param {Array} [params]
 * @returns {Promise<Array<object>>}
 */
async function query(sql, params = []) {
  const startedAt = process.hrtime.bigint();
  try {
    const rows = prepare(sql).all(...bindable(params));
    const durationMs = Number(process.hrtime.bigint() - startedAt) / 1e6;

    logger.debug('sql.query', {
      durationMs: Math.round(durationMs * 10) / 10,
      rows: rows.length,
      sql: config.isProduction ? undefined : normalizeSql(sql).slice(0, 200),
    });

    return rows;
  } catch (error) {
    logger.error('sql.query.failed', {
      message: error.message,
      errcode: error.errcode,
      sql: normalizeSql(sql).slice(0, 300),
      paramCount: params.length,
    });
    throw error;
  }
}

/**
 * Query returning a single row (or null).
 * @returns {Promise<object|null>}
 */
async function queryOne(sql, params = []) {
  const startedAt = process.hrtime.bigint();
  try {
    const row = prepare(sql).get(...bindable(params));
    const durationMs = Number(process.hrtime.bigint() - startedAt) / 1e6;

    logger.debug('sql.queryOne', {
      durationMs: Math.round(durationMs * 10) / 10,
      found: Boolean(row),
      sql: config.isProduction ? undefined : normalizeSql(sql).slice(0, 200),
    });

    return row ?? null;
  } catch (error) {
    logger.error('sql.query.failed', {
      message: error.message,
      errcode: error.errcode,
      sql: normalizeSql(sql).slice(0, 300),
      paramCount: params.length,
    });
    throw error;
  }
}

/**
 * Execute a statement that does not return rows (INSERT/UPDATE/DELETE).
 * @returns {Promise<{insertId: number|null, affectedRows: number}>}
 */
async function execute(sql, params = []) {
  const startedAt = process.hrtime.bigint();
  try {
    const result = prepare(sql).run(...bindable(params));
    const durationMs = Number(process.hrtime.bigint() - startedAt) / 1e6;

    logger.debug('sql.execute', {
      durationMs: Math.round(durationMs * 10) / 10,
      affectedRows: result.changes,
      sql: config.isProduction ? undefined : normalizeSql(sql).slice(0, 200),
    });

    return {
      // `lastInsertRowid` is 0 for statements that insert nothing.
      insertId: result.changes > 0 ? Number(result.lastInsertRowid) : null,
      affectedRows: result.changes,
    };
  } catch (error) {
    logger.error('sql.execute.failed', {
      message: error.message,
      errcode: error.errcode,
      sql: normalizeSql(sql).slice(0, 300),
      paramCount: params.length,
    });
    throw error;
  }
}

/**
 * Run `work(connection)` inside a write transaction.
 * Commits on success, rolls back on any throw.
 */
async function transaction(work) {
  const db = open();
  db.exec('BEGIN IMMEDIATE');

  try {
    const result = await work(db);
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch (rollbackError) {
      logger.error('sql.rollback.failed', { message: rollbackError.message });
    }
    throw error;
  }
}

/**
 * Verify the database file is readable and the expected schema is present.
 * Used by startup, by the readiness endpoint and by `npm run db:verify`.
 */
async function probe() {
  const startedAt = Date.now();

  const row = await queryOne(
    `SELECT sqlite_version() AS version,
            strftime('%Y-%m-%dT%H:%M:%fZ','now') AS serverTime`
  );

  const present = await query(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
  );
  const found = new Set(present.map((table) => table.name));
  const missing = EXPECTED_TABLES.filter((table) => !found.has(table));

  return {
    ok: true,
    database: isMemory() ? ':memory:' : path.basename(config.database.file),
    file: isMemory() ? ':memory:' : config.database.file,
    engine: 'SQLite',
    version: row.version,
    serverTime: row.serverTime,
    latencyMs: Date.now() - startedAt,
    tables: EXPECTED_TABLES.length - missing.length,
    totalTables: found.size,
    missingTables: missing,
  };
}

/** Close the connection. Safe to call more than once. */
async function close() {
  if (shuttingDown) return;
  shuttingDown = true;

  statements.clear();

  if (connection) {
    try {
      connection.close();
    } finally {
      connection = null;
    }
  }

  logger.info('db.closed');
}

/** Escape a LIKE pattern so `%` and `_` typed by a user stay literal. */
function likeEscape(value) {
  return String(value).replace(/[\\%_]/g, (match) => '\\' + match);
}

module.exports = {
  EXPECTED_TABLES,
  open,
  query,
  queryOne,
  execute,
  transaction,
  probe,
  close,
  likeEscape,
};
