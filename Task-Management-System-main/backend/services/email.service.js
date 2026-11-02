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

let transporter = null;

function getTransporter() {
  if (!config.email.enabled) return null;
  if (transporter) return transporter;

  transporter = nodemailer.createTransport({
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
 * Send an e-mail. Never throws — a failed notification must not fail a request.
 * @returns {Promise<boolean>} true when handed to the transport successfully
 */
async function send({ to, subject, html, text }) {
  if (!config.email.enabled) {
    logger.debug('email.skipped', { reason: 'disabled', to });
    return false;
  }

  const client = getTransporter();
  if (!client) return false;

  try {
    await client.sendMail({
      from: config.email.from,
      to,
      subject,
      html,
      text: text || String(html).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
    });
    logger.info('email.sent', { to, subject });
    return true;
  } catch (error) {
    logger.error('email.failed', { to, subject, message: error.message, code: error.code });
    return false;
  }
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
  sendPasswordResetEmail,
  verifyConnection,
  escapeHtml,
  layout,
};
