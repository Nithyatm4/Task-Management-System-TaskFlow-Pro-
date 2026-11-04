'use strict';

/**
 * Process bootstrap.
 *
 * Order matters and is deliberate:
 *   1. validate configuration (fail before doing anything else),
 *   2. verify the database and the expected schema (fail fast rather than serve
 *      500s — the original build started even when the database was unreachable),
 *   3. verify SMTP (non-fatal, reminds are optional),
 *   4. bind the port,
 *   5. start background jobs,
 *   6. install signal handlers so shutdown closes the database handle cleanly.
 */

const config = require('./config');
const logger = require('./config/logger');

let server = null;
let shuttingDown = false;

function banner(probe) {
  const lines = [
    '',
    '  TaskFlow Pro · Enterprise Project & Work Management',
    `  environment   ${config.env}`,
    `  listening     ${config.server.appUrl}  (port ${config.server.port})`,
    `  database      ${probe.engine} ${probe.version}  ·  ${probe.database}`,
    `  file          ${probe.file}`,
    `  schema        ${probe.tables} tables  ·  ${probe.latencyMs} ms`,
    `  uploads       ${config.uploads.root}`,
    `  e-mail        ${config.email.enabled ? 'enabled' : 'disabled (in-app notifications only)'}`,
    '  realtime      Socket.IO /socket.io',
    `  jobs          ${config.jobs.enabled ? `${config.jobs.deadlineCron} (${config.jobs.timezone})` : 'disabled'}`,
    '',
    `  API           ${config.server.appUrl}/api/v1`,
    `  Health        ${config.server.appUrl}/api/health/ready`,
    '',
  ];
  process.stdout.write(lines.join('\n') + '\n');
}

async function start() {
  // ── 1. configuration ─────────────────────────────────────────────────────
  try {
    config.assertValid();
  } catch (error) {
    logger.error('startup.config_invalid', { message: error.message });
    process.stderr.write(error.message + '\n');
    process.exit(1);
  }

  logger.info('startup.begin', {
    env: config.env,
    node: process.version,
    pid: process.pid,
    envFile: config.envFileExists ? config.envPath : '(not found)',
  });

  // ── 2. database ──────────────────────────────────────────────────────────
  const db = require('./config/database');
  let probe;

  try {
    probe = await db.probe();
  } catch (error) {
    logger.error('startup.database_unreachable', {
      message: error.message,
      errcode: error.errcode,
      file: config.database.file,
      hint: 'Check DB_FILE in .env (the directory must be writable) and that the file is not read-only.',
    });
    process.exit(1);
  }

  if (probe.missingTables.length) {
    logger.error('startup.schema_incomplete', {
      file: probe.file,
      missing: probe.missingTables,
      hint: 'Run `npm run db:migrate` to create the schema.',
    });
    process.stderr.write(
      `\n  The database is not initialised: ${probe.missingTables.length} table(s) missing.\n` +
        '  Run `npm run db:migrate`, then start the server again.\n\n'
    );
    process.exit(1);
  }

  logger.info('startup.database_ready', {
    file: probe.file,
    engine: probe.engine,
    version: probe.version,
    tables: probe.tables,
    latencyMs: probe.latencyMs,
  });

  // ── 3. e-mail (best effort) ──────────────────────────────────────────────
  const emailService = require('./services/email.service');
  await emailService.verifyConnection();

  // ── 4. HTTP + WebSocket ──────────────────────────────────────────────────
  const http = require('http');
  const createApp = require('./app');
  const realtime = require('./services/realtime.service');
  const app = createApp();
  const httpServer = http.createServer(app);
  realtime.init(httpServer);

  await new Promise((resolve, reject) => {
    server = httpServer.listen(config.server.port, (error) => (error ? reject(error) : resolve()));
    server.on('error', reject);
  });

  banner(probe);

  // ── 5. jobs ──────────────────────────────────────────────────────────────
  require('./jobs').start();

  // ── 6. shutdown ──────────────────────────────────────────────────────────
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  process.on('unhandledRejection', (reason) => {
    logger.error('process.unhandled_rejection', {
      message: reason instanceof Error ? reason.message : String(reason),
      stack: reason instanceof Error ? reason.stack : undefined,
    });
  });

  process.on('uncaughtException', (error) => {
    logger.error('process.uncaught_exception', { message: error.message, stack: error.stack });
    shutdown('uncaughtException', 1);
  });

  return server;
}

async function shutdown(signal, exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;

  logger.info('shutdown.begin', { signal });

  const forceTimer = setTimeout(() => {
    logger.error('shutdown.forced', { signal, afterMs: 10_000 });
    process.exit(1);
  }, 10_000);
  forceTimer.unref();

  try {
    require('./jobs').stop();
  } catch (error) {
    logger.error('shutdown.jobs', { message: error.message });
  }

  try {
    await require('./services/realtime.service').close();
    logger.info('shutdown.realtime_closed');
  } catch (error) {
    logger.error('shutdown.realtime', { message: error.message });
  }

  if (server) {
    await new Promise((resolve) => server.close(resolve));
    logger.info('shutdown.http_closed');
  }

  try {
    await require('./config/database').close();
  } catch (error) {
    logger.error('shutdown.db', { message: error.message });
  }

  clearTimeout(forceTimer);
  logger.info('shutdown.complete', { signal });
  process.exit(exitCode);
}

if (require.main === module) {
  start().catch((error) => {
    logger.error('startup.failed', { message: error.message, stack: error.stack });
    process.exit(1);
  });
}

module.exports = { start, shutdown };
