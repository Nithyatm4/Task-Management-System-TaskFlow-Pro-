'use strict';

/**
 * Dedicated process so the low credential-attempt limit can be configured
 * before the app/config modules are loaded.
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createHarness } = require('./helpers/harness');

let h;

before(async () => {
  h = await createHarness({
    env: {
      AUTH_RATE_LIMIT_MAX: '3',
      AUTH_RATE_LIMIT_WINDOW_MS: '60000',
      RATE_LIMIT_MAX: '10000',
    },
  });
});

after(async () => {
  await h.close();
});

test('credential endpoints throttle failed attempts with 429 RATE_LIMITED', async () => {
  const good = await h.api('POST', '/auth/login', {
    body: { email: 'pm@test.local', password: h.users.pm.password },
  });
  assert.equal(good.status, 200, 'a successful login is not throttled');

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const failed = await h.api('POST', '/auth/login', {
      body: { email: 'pm@test.local', password: `WrongPassword!${attempt}` },
    });
    assert.equal(failed.status, 401, `failed attempt ${attempt} returns 401`);
    assert.equal(failed.body.error.code, 'INVALID_CREDENTIALS');
  }

  const blocked = await h.api('POST', '/auth/login', {
    body: { email: 'pm@test.local', password: h.users.pm.password },
  });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.body.error.code, 'RATE_LIMITED');
  assert.ok(blocked.headers.get('retry-after'), 'Retry-After header is sent');
  assert.ok(!blocked.text.includes(h.users.pm.password));

  // Throttling is shared by the credential endpoints (register/forgot/reset too).
  const blockedForgot = await h.api('POST', '/auth/forgot-password', {
    body: { email: 'pm@test.local' },
  });
  assert.equal(blockedForgot.status, 429);
});
