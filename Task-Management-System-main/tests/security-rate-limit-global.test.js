'use strict';

/**
 * Dedicated process for the global API limiter. Health endpoints still sit
 * behind the global limiter so a probe loop cannot bypass abuse protection.
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createHarness } = require('./helpers/harness');

let h;

before(async () => {
  h = await createHarness({
    env: {
      RATE_LIMIT_MAX: '4',
      RATE_LIMIT_WINDOW_MS: '60000',
      AUTH_RATE_LIMIT_MAX: '1000',
    },
  });
});

after(async () => {
  await h.close();
});

test('global API limiter rejects requests beyond the configured budget', async () => {
  for (let i = 1; i <= 4; i += 1) {
    const allowed = await h.api('GET', '/health');
    assert.equal(allowed.status, 200, `request ${i} is allowed`);
  }

  const blocked = await h.api('GET', '/health');
  assert.equal(blocked.status, 429);
  assert.equal(blocked.body.error.code, 'RATE_LIMITED');
  assert.ok(blocked.headers.get('retry-after'), 'Retry-After header is sent');

  // Authenticated API routes share the same global limiter.
  const alsoBlocked = await h.api('GET', '/tasks');
  assert.equal(alsoBlocked.status, 429);
});
