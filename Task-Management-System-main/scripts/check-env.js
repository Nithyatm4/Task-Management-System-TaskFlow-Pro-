#!/usr/bin/env node
'use strict';

/**
 * Validate the current environment without starting the server.
 * Useful in deployment pipelines before restarting the service.
 *
 *   node --disable-warning=ExperimentalWarning scripts/check-env.js
 *
 * Prints only non-secret configuration facts. Exit 0 = valid.
 */

const path = require('path');

try {
  const config = require('../backend/config');
  config.assertValid();
  process.stdout.write(
    [
      'environment OK',
      `  NODE_ENV=${config.env}`,
      `  APP_URL=${config.server.appUrl}`,
      `  PORT=${config.server.port}`,
      `  DB_FILE=${config.database.file}`,
      `  UPLOAD_DIR=${config.uploads.root}`,
      `  CORS_ORIGINS=${config.cors.origins.length ? config.cors.origins.join(',') : '(same-origin only)'}`,
      `  EMAIL_ENABLED=${config.email.enabled}`,
      `  AI_ENABLED=${config.ai.enabled}`,
      `  JOBS_ENABLED=${config.jobs.enabled}`,
      '',
    ].join('\n')
  );
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
}
