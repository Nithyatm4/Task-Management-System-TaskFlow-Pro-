'use strict';

/**
 * Background job registry.
 *
 * Jobs run in-process (as in the original build) but are explicit, isolated
 * modules with a name, a schedule and a stop handle, so moving them to a
 * separate worker later is a deployment change rather than a rewrite.
 */

const cron = require('node-cron');
const config = require('../config');
const logger = require('../config/logger');
const deadlineReminder = require('./deadline-reminder.job');

const registry = [];
let active = [];

function register(job, expression) {
  registry.push({ job, expression });
}

register(deadlineReminder, config.jobs.deadlineCron);

function start() {
  if (!config.jobs.enabled) {
    logger.info('jobs.disabled', { note: 'JOBS_ENABLED=false' });
    return [];
  }

  active = registry.map(({ job, expression }) => {
    if (!cron.validate(expression)) {
      logger.error('jobs.invalid_schedule', { job: job.name, expression });
      return null;
    }

    const task = cron.schedule(expression, () => {
      job.run().catch((error) => logger.error('jobs.unhandled', { job: job.name, message: error.message }));
    }, { timezone: config.jobs.timezone });

    logger.info('jobs.scheduled', { job: job.name, expression, timezone: config.jobs.timezone });
    return task;
  }).filter(Boolean);

  return active;
}

function stop() {
  for (const task of active) {
    try {
      task.stop();
    } catch {
      // ignore
    }
  }
  active = [];
  logger.info('jobs.stopped');
}

module.exports = { start, stop, registry, runNow: deadlineReminder.run };
