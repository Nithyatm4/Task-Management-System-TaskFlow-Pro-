'use strict';

/**
 * Deadline reminder job.
 *
 * Differences from the original inline cron (BUG-31):
 *   - works off the database clock (`date('now')`), not `toISOString()`, so the
 *     day boundary is not shifted by the server's UTC offset;
 *   - reminds for tasks due *tomorrow* and *today*;
 *   - deduplicated per user/task/day, so re-running is harmless;
 *   - guarded against overlapping runs;
 *   - returns a result object instead of only writing to the console.
 */

const db = require('../config/database');
const logger = require('../config/logger');
const notifications = require('../services/notification.service');
const emailService = require('../services/email.service');

let running = false;

async function run() {
  if (running) {
    logger.warn('job.deadline.skipped', { reason: 'previous run still in progress' });
    return { skipped: true };
  }

  running = true;
  const startedAt = Date.now();

  try {
    const tasks = await db.query(
      `SELECT t.id, t.title, t.status, t.due_date, t.assigned_to,
              u.email, u.name AS assignee_name,
              CASE WHEN t.due_date = date('now') THEN 'today' ELSE 'tomorrow' END AS due_label
         FROM tasks t
         JOIN users u ON t.assigned_to = u.id
        WHERE t.status NOT IN ('done', 'completed', 'cancelled')
          AND u.is_active = 1
          AND (t.due_date = date('now') OR t.due_date = date('now','+1 day'))`
    );

    let inApp = 0;
    let emails = 0;

    for (const task of tasks) {
      const dueLabel = task.due_label;

      const message = dueLabel === 'tomorrow'
        ? `Task "${task.title}" is due tomorrow!`
        : `Task "${task.title}" is due today!`;

      const result = await notifications.createDailyOnce({
        userId: task.assigned_to,
        taskId: task.id,
        message,
        type: notifications.TYPES.DEADLINE,
      });
      if (result.created) inApp += 1;

      // E-mail is throttled to one per user/task/day as well: only send when the
      // in-app row was newly created, so a retry cannot send a second message.
      const emailWanted =
        result.created &&
        task.email &&
        (await notifications.isEnabled(task.assigned_to, 'email', notifications.TYPES.DEADLINE));

      if (emailWanted) {
        const sent = await emailService.sendDeadlineEmail({
          to: task.email,
          userName: task.assignee_name,
          task,
          dueLabel,
        });
        if (sent) emails += 1;
      }
    }

    const summary = {
      candidates: tasks.length,
      inApp,
      emails,
      durationMs: Date.now() - startedAt,
    };

    logger.info('job.deadline.completed', summary);
    return summary;
  } catch (error) {
    logger.error('job.deadline.failed', { message: error.message, stack: error.stack });
    return { error: error.message };
  } finally {
    running = false;
  }
}

module.exports = { run, name: 'deadline-reminder' };
