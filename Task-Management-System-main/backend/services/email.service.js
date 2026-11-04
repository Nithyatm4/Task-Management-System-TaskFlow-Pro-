'use strict';

/**
 * E-mail delivery.
 *
 * Design points:
 *   - the transport is created once and reused;
 *   - when e-mail is disabled or unconfigured, every send is a logged no-op
 *     instead of an exception — notifications must never break a request;
 *   - all interpolated values are HTML-escaped, because the templates embed
 *     user-controlled task titles and names (the original templates did not,
 *     which was an XSS vector inside the mail client too).
 */

const nodemailer = require('nodemailer');
const config = require('../config');
const logger = require('../config/logger');

const MAX_ATTEMPTS = 3;
const RETRY_BASE_DELAY_MS = 250;

let transporter = null;
let transportFactory = (options) => nodemailer.createTransport(options);

function getTransporter() {
  if (!config.email.enabled) return null;
  if (transporter) return transporter;

  transporter = transportFactory({
    host: config.email.host,
    port: config.email.port,
    secure: config.email.secure || config.email.port === 465,
    auth: config.email.user
      ? { user: config.email.user, pass: config.email.pass }
      : undefined,
    pool: true,
    maxConnections: 3,
    connectionTimeout: 10_000,
  });

  return transporter;
}

/**
 * Dependency injection for tests. Production never calls this; the default
 * factory is Nodemailer's real transport.
 */
function setTransportFactory(factory) {
  transportFactory = typeof factory === 'function'
    ? factory
    : (options) => nodemailer.createTransport(options);
  transporter = null;
}

function delay(ms) {
  // Deliberately not unref'd: a retry must be able to finish even when the
  // process has no other work queued (for example a one-shot job or a test).
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function layout({ heading, intro, bodyHtml, ctaLabel, ctaUrl }) {
  return `<!doctype html>
<html><body style="margin:0;padding:24px;background:#f4f6f9;font-family:'Segoe UI',Arial,sans-serif">
  <div style="max-width:560px;margin:0 auto">
    <div style="background:#1F4E79;border-radius:10px;padding:20px;text-align:center">
      <span style="color:#fff;font-size:18px;font-weight:800">TaskFlow Pro</span>
    </div>
    <div style="background:#fff;border-radius:10px;padding:28px;margin-top:12px">
      <h2 style="margin:0 0 12px;font-size:17px;color:#1a1a2e">${escapeHtml(heading)}</h2>
      <p style="margin:0 0 16px;color:#555;font-size:14px">${escapeHtml(intro)}</p>
      ${bodyHtml || ''}
      ${ctaUrl ? `<a href="${escapeHtml(ctaUrl)}" style="display:inline-block;background:#1F4E79;color:#fff;text-decoration:none;padding:11px 22px;border-radius:8px;font-weight:700;font-size:14px">${escapeHtml(ctaLabel || 'Open')}</a>` : ''}
    </div>
    <p style="text-align:center;color:#aaa;font-size:11px;margin-top:14px">Automated message from TaskFlow Pro</p>
  </div>
</body></html>`;
}

/**
 * Send an e-mail with bounded retries. Never throws — a failed notification
 * must not fail a request.
 *
 * Duplicate prevention lives above this layer: every caller passes an event
 * that has already been deduplicated in `notifications` (or by the daily job),
 * so a retry here can never create a second notification for one event.
 *
 * @returns {Promise<boolean>} true when the transport accepted the message
 */
async function send({ to, subject, html, text }) {
  if (!config.email.enabled) {
    logger.debug('email.skipped', { reason: 'disabled', to });
    return false;
  }

  const client = getTransporter();
  if (!client) return false;

  const message = {
    from: config.email.from,
    to,
    subject,
    html,
    text: text || String(html).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
  };

  let lastError = null;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      await client.sendMail(message);
      logger.info('email.sent', { to, subject, attempt });
      return true;
    } catch (error) {
      lastError = error;
      const willRetry = attempt < MAX_ATTEMPTS;
      logger.warn('email.attempt_failed', {
        to,
        subject,
        attempt,
        maxAttempts: MAX_ATTEMPTS,
        willRetry,
        message: error.message,
        code: error.code,
      });
      if (willRetry) await delay(RETRY_BASE_DELAY_MS * attempt);
    }
  }

  logger.error('email.failed', {
    to,
    subject,
    attempts: MAX_ATTEMPTS,
    message: lastError?.message,
    code: lastError?.code,
  });
  return false;
}

/** Notify an assignee that a task was assigned or reassigned to them. */
async function sendAssignmentEmail({ to, assigneeName, assignerName, task, isReassignment }) {
  if (!to) return false;

  const priorityColours = { high: '#dc2626', medium: '#d97706', low: '#16a34a' };
  const colour = priorityColours[task.priority] || priorityColours.medium;
  const dueLine = task.due_date
    ? `<p style="margin:8px 0 0;font-size:13px;color:#555"><strong>Due:</strong> ${escapeHtml(new Date(task.due_date).toDateString())}</p>`
    : '';

  const bodyHtml = `
    <div style="background:#f8faff;border-left:4px solid #2E75B6;border-radius:6px;padding:14px 16px;margin-bottom:20px">
      <div style="font-size:15px;font-weight:700;color:#1a1a2e">${escapeHtml(task.title)}</div>
      <span style="display:inline-block;margin-top:6px;background:${colour}18;color:${colour};border-radius:4px;padding:2px 8px;font-size:11px;font-weight:700;text-transform:uppercase">${escapeHtml(task.priority || 'medium')}</span>
      ${dueLine}
    </div>`;

  return send({
    to,
    subject: `[TaskFlow Pro] ${isReassignment ? 'Reassigned' : 'New task'}: "${task.title}"`,
    html: layout({
      heading: `Hi ${assigneeName},`,
      intro: `${assignerName} has ${isReassignment ? 'reassigned' : 'assigned'} a task to you.`,
      bodyHtml,
      ctaLabel: 'View task',
      ctaUrl: `${config.server.appUrl}/pages/task-detail.html?id=${encodeURIComponent(task.id)}`,
    }),
  });
}

/** Deadline reminder. */
async function sendDeadlineEmail({ to, userName, task, dueLabel }) {
  if (!to) return false;

  return send({
    to,
    subject: `[TaskFlow Pro] Deadline ${dueLabel}: "${task.title}"`,
    html: layout({
      heading: `Hi ${userName},`,
      intro: `The task below is due ${dueLabel}.`,
      bodyHtml: `
        <div style="background:#fff7ed;border-left:4px solid #ea580c;border-radius:6px;padding:14px 16px;margin-bottom:20px">
          <div style="font-size:15px;font-weight:700;color:#1a1a2e">${escapeHtml(task.title)}</div>
          <p style="margin:6px 0 0;font-size:13px;color:#555"><strong>Status:</strong> ${escapeHtml(task.status)}</p>
        </div>`,
      ctaLabel: 'Update task',
      ctaUrl: `${config.server.appUrl}/pages/task-detail.html?id=${encodeURIComponent(task.id)}`,
    }),
  });
}

function taskBlock(task, extra = '') {
  return `
    <div style="background:#f8faff;border-left:4px solid #2E75B6;border-radius:6px;padding:14px 16px;margin-bottom:20px">
      <div style="font-size:15px;font-weight:700;color:#1a1a2e">${escapeHtml(task.title)}</div>
      <p style="margin:6px 0 0;font-size:13px;color:#555"><strong>Status:</strong> ${escapeHtml(task.status || '—')}</p>
      ${extra}
    </div>`;
}

function taskUrl(task) {
  return `${config.server.appUrl}/pages/task-detail.html?id=${encodeURIComponent(task.id)}`;
}

/** Someone mentioned the recipient in a task comment. */
async function sendMentionEmail({ to, userName, actorName, task, commentText }) {
  if (!to) return false;
  const snippet = String(commentText || '').slice(0, 500);

  return send({
    to,
    subject: `[TaskFlow Pro] ${actorName} mentioned you in "${task.title}"`,
    html: layout({
      heading: `Hi ${userName},`,
      intro: `${actorName} mentioned you in a comment.`,
      bodyHtml: `${taskBlock(task)}<p style="margin:0 0 16px;color:#555;font-size:13px;white-space:pre-wrap">${escapeHtml(snippet)}</p>`,
      ctaLabel: 'Open task',
      ctaUrl: taskUrl(task),
    }),
  });
}

/** A task was sent for approval. */
async function sendApprovalRequestEmail({ to, approverName, requesterName, task, note }) {
  if (!to) return false;

  return send({
    to,
    subject: `[TaskFlow Pro] Approval requested: "${task.title}"`,
    html: layout({
      heading: `Hi ${approverName},`,
      intro: `${requesterName} requested your approval for this task.`,
      bodyHtml: `${taskBlock(task)}${note ? `<p style="margin:0 0 16px;color:#555;font-size:13px"><strong>Note:</strong> ${escapeHtml(note)}</p>` : ''}`,
      ctaLabel: 'Review task',
      ctaUrl: taskUrl(task),
    }),
  });
}

/** An approval request was accepted or rejected. */
async function sendApprovalResultEmail({ to, userName, task, approved, note, decidedByName }) {
  if (!to) return false;
  const outcome = approved ? 'approved' : 'rejected';
  const colour = approved ? '#16a34a' : '#dc2626';

  return send({
    to,
    subject: `[TaskFlow Pro] Approval ${outcome}: "${task.title}"`,
    html: layout({
      heading: `Hi ${userName},`,
      intro: `${decidedByName} ${outcome} your approval request.`,
      bodyHtml: `${taskBlock(task, `<p style="margin:6px 0 0;font-size:13px;color:${colour}"><strong>${outcome.toUpperCase()}</strong></p>`)}
        ${note ? `<p style="margin:0 0 16px;color:#555;font-size:13px"><strong>Comment:</strong> ${escapeHtml(note)}</p>` : ''}`,
      ctaLabel: 'Open task',
      ctaUrl: taskUrl(task),
    }),
  });
}

/** The task deadline changed. */
async function sendDeadlineChangedEmail({ to, userName, task, oldDue, newDue, actorName }) {
  if (!to) return false;

  return send({
    to,
    subject: `[TaskFlow Pro] Deadline changed: "${task.title}"`,
    html: layout({
      heading: `Hi ${userName},`,
      intro: `${actorName} changed the deadline for this task.`,
      bodyHtml: `${taskBlock(task, `
        <p style="margin:6px 0 0;font-size:13px;color:#555"><strong>Previous:</strong> ${escapeHtml(oldDue || '—')}</p>
        <p style="margin:4px 0 0;font-size:13px;color:#dc2626"><strong>New:</strong> ${escapeHtml(newDue || '—')}</p>`)}`,
      ctaLabel: 'Open task',
      ctaUrl: taskUrl(task),
    }),
  });
}

/** An important project update (status, manager or dates). */
async function sendProjectUpdateEmail({ to, userName, project, summary, actorName }) {
  if (!to) return false;
  const url = `${config.server.appUrl}/pages/projects.html?project=${encodeURIComponent(project.id)}`;

  return send({
    to,
    subject: `[TaskFlow Pro] Project update: "${project.name}"`,
    html: layout({
      heading: `Hi ${userName},`,
      intro: `${actorName} updated the project.`,
      bodyHtml: `
        <div style="background:#f8faff;border-left:4px solid #2E75B6;border-radius:6px;padding:14px 16px;margin-bottom:20px">
          <div style="font-size:15px;font-weight:700;color:#1a1a2e">${escapeHtml(project.name)}</div>
          <p style="margin:6px 0 0;font-size:13px;color:#555">${escapeHtml(summary)}</p>
        </div>`,
      ctaLabel: 'Open project',
      ctaUrl: url,
    }),
  });
}

/** Password reset link. The raw token is never stored server-side. */
async function sendPasswordResetEmail({ to, name, token, expiresMinutes }) {
  if (!to) return false;

  const url = `${config.server.appUrl}/pages/reset-password.html?token=${encodeURIComponent(token)}`;

  return send({
    to,
    subject: '[TaskFlow Pro] Reset your password',
    html: layout({
      heading: `Hi ${name},`,
      intro: `We received a request to reset your TaskFlow Pro password. This link expires in ${expiresMinutes} minutes and can be used once.`,
      bodyHtml: `<p style="margin:0 0 16px;color:#555;font-size:13px">If you did not request this, you can safely ignore this message. Your password will not change.</p>`,
      ctaLabel: 'Reset password',
      ctaUrl: url,
    }),
    text: `Reset your TaskFlow Pro password (expires in ${expiresMinutes} minutes): ${url}`,
  });
}

/** Verify SMTP connectivity at startup (non-fatal). */
async function verifyConnection() {
  if (!config.email.enabled) {
    logger.info('email.disabled', { note: 'EMAIL_ENABLED=false — notifications are in-app only' });
    return false;
  }
  try {
    const client = getTransporter();
    await client.verify();
    logger.info('email.ready', { host: config.email.host, port: config.email.port });
    return true;
  } catch (error) {
    logger.warn('email.verify.failed', { message: error.message });
    return false;
  }
}

module.exports = {
  send,
  sendAssignmentEmail,
  sendDeadlineEmail,
  sendMentionEmail,
  sendApprovalRequestEmail,
  sendApprovalResultEmail,
  sendDeadlineChangedEmail,
  sendProjectUpdateEmail,
  sendPasswordResetEmail,
  verifyConnection,
  setTransportFactory,
  escapeHtml,
  layout,
};
