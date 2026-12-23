'use strict';

/**
 * Regression coverage for the Phase 11 follow-up major dependency upgrades:
 * nodemailer 6 -> 11, node-cron 3 -> 4 and zod 3 -> 4.
 *
 * These tests use only a local JSON mail transport and a stopped scheduler
 * handle; no SMTP server, network provider or real credential is involved.
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createHarness } = require('./helpers/harness');

let h;

before(async () => {
  h = await createHarness({
    env: {
      EMAIL_ENABLED: 'true',
      EMAIL_HOST: 'smtp.test.local',
      EMAIL_PORT: '2525',
      EMAIL_USER: 'test-smtp-user',
      EMAIL_PASS: 'test-only-smtp-password',
      EMAIL_FROM: 'TaskFlow Pro <no-reply@test.local>',
      JOBS_ENABLED: 'true',
      DEADLINE_CRON: '0 8 * * *',
      TIMEZONE: 'UTC',
    },
  });
});

after(async () => {
  if (h) await h.close();
});

test('nodemailer v11 sends escaped password-reset mail through the real library', async () => {
  const emailService = require(path.join(h.root, 'backend/services/email.service'));
  const nodemailer = require('nodemailer');
  let captured = null;

  emailService.setTransportFactory((options) => {
    // JSON transport exercises nodemailer's message builder without network IO.
    const transport = nodemailer.createTransport({ jsonTransport: true });
    const originalSendMail = transport.sendMail.bind(transport);
    transport.sendMail = async (message) => {
      captured = { message, options };
      return originalSendMail(message);
    };
    return transport;
  });

  const token = 'ab'.repeat(32);
  const maliciousName = '<img src=x onerror=alert(1)>';
  const sent = await emailService.sendPasswordResetEmail({
    to: 'recipient@test.local',
    name: maliciousName,
    token,
    expiresMinutes: 30,
  });

  assert.equal(sent, true);
  assert.ok(captured, 'the injected transport received the message');
  assert.equal(captured.options.host, 'smtp.test.local');
  assert.equal(captured.options.port, 2525);
  assert.match(captured.message.subject, /Reset your password/);
  assert.equal(captured.message.to, 'recipient@test.local');
  assert.ok(
    captured.message.html.includes(`/pages/reset-password.html?token=${token}`),
    'reset e-mail points at the implemented reset page'
  );
  assert.ok(!captured.message.html.includes(maliciousName), 'unsafe HTML is escaped');
  assert.ok(captured.message.html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.match(captured.message.text, /Reset your TaskFlow Pro password/);

  // Restore the default factory so no test state leaks if more tests are added.
  emailService.setTransportFactory(null);
});

test('node-cron v4 schedules and cleanly stops the deadline reminder job', async () => {
  const cron = require('node-cron');
  const jobs = require(path.join(h.root, 'backend/jobs'));

  assert.equal(cron.validate('0 8 * * *'), true);
  assert.equal(cron.validate('not a cron expression'), false);

  const tasks = jobs.start();
  try {
    assert.equal(tasks.length, 1);
    assert.equal(typeof tasks[0].stop, 'function');
  } finally {
    jobs.stop();
  }
});
