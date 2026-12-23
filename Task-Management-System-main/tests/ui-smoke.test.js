'use strict';

/**
 * Real-browser smoke test using an installed Chrome/Edge via the Chrome
 * DevTools Protocol. No Playwright/Cypress dependency is required.
 *
 * The test is skipped when no Chromium-based browser is installed (or when
 * BROWSER_PATH does not point at one). Set BROWSER_PATH/CHROME_PATH to force a
 * specific executable. It uses the isolated test harness, a temporary browser
 * profile and a temporary user password only.
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const { createHarness } = require('./helpers/harness');

let h;

function findBrowser() {
  const explicit = process.env.BROWSER_PATH || process.env.CHROME_PATH;
  if (explicit && fs.existsSync(explicit)) return explicit;

  const candidates = [];
  if (process.platform === 'win32') {
    const roots = [
      process.env.PROGRAMFILES,
      process.env['PROGRAMFILES(X86)'],
      process.env.LOCALAPPDATA,
    ].filter(Boolean);
    for (const root of roots) {
      candidates.push(path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'));
      candidates.push(path.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
      candidates.push(path.join(root, 'Chromium', 'Application', 'chrome.exe'));
    }
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium'
    );
  } else {
    candidates.push(
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/usr/bin/microsoft-edge'
    );
  }
  return candidates.find((candidate) => fs.existsSync(candidate)) || null;
}

const browserPath = findBrowser();

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(check, label, timeoutMs = 15000) {
  const started = Date.now();
  let lastError = null;
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(50);
  }
  throw new Error(`Timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`);
}

class CdpClient {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = [];

    ws.addEventListener('message', (event) => {
      let message;
      try {
        message = JSON.parse(String(event.data));
      } catch (_) {
        return;
      }
      if (message.id) {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        if (message.error) {
          pending.reject(new Error(`${message.error.message} (${pending.method})`));
        } else {
          pending.resolve(message.result || {});
        }
        return;
      }
      for (const listener of this.listeners) listener(message);
    });

    ws.addEventListener('close', () => {
      for (const pending of this.pending.values()) {
        pending.reject(new Error(`CDP connection closed while waiting for ${pending.method}`));
      }
      this.pending.clear();
    });
  }

  static connect(url) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      const timer = setTimeout(() => reject(new Error('CDP WebSocket open timed out')), 10000);
      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve(new CdpClient(ws));
      });
      ws.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error('CDP WebSocket connection failed'));
      });
    });
  }

  onEvent(listener) {
    this.listeners.push(listener);
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (error) {
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true,
    });
    if (result.exceptionDetails) {
      const detail = result.exceptionDetails.exception?.description || result.exceptionDetails.text;
      throw new Error(`Browser evaluation failed: ${detail}`);
    }
    return result.result ? result.result.value : undefined;
  }

  close() {
    try { this.ws.close(); } catch (_) { /* already closed */ }
  }
}

async function readDevToolsPort(profileDir, child, stderr, timeoutMs = 20000) {
  const portFile = path.join(profileDir, 'DevToolsActivePort');
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (child.exitCode !== null) {
      throw new Error(`Browser exited early (${child.exitCode}): ${stderr().slice(-800)}`);
    }
    if (fs.existsSync(portFile)) {
      const lines = fs.readFileSync(portFile, 'utf8').trim().split(/\r?\n/);
      if (lines[0]) return Number(lines[0]);
    }
    await sleep(50);
  }
  throw new Error(`Browser DevTools port was not ready: ${stderr().slice(-800)}`);
}

async function stopBrowser(child, port) {
  if (!child || child.exitCode !== null) return;
  try {
    const versionResponse = await fetch(`http://127.0.0.1:${port}/json/version`);
    const version = await versionResponse.json();
    const browser = await CdpClient.connect(version.webSocketDebuggerUrl);
    try {
      // The browser closes the socket as part of shutdown; a rejected promise
      // here is expected.
      await browser.send('Browser.close');
    } catch (_) { /* expected on shutdown */ }
    browser.close();
  } catch (_) { /* fall through to kill */ }

  const exited = await Promise.race([
    new Promise((resolve) => child.once('exit', () => resolve(true))),
    sleep(3000).then(() => false),
  ]);
  if (exited) return;

  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    try { child.kill('SIGKILL'); } catch (_) { /* already gone */ }
  }
  await sleep(200);
}

before(async () => {
  h = await createHarness();
});

after(async () => {
  if (h) await h.close();
});

test(
  'browser smoke: real login, forgot-password form, dashboard render and one-time reset flow',
  { skip: browserPath ? false : 'No Chromium-based browser found; set BROWSER_PATH to enable' },
  async () => {
    // Seed one task so the dashboard's authenticated API call renders real data.
    const pmApi = await h.loginKey('pm');
    const project = await h.createProject(pmApi.token, {
      name: 'Browser Smoke Project',
      code: h.uniqueCode('UI'),
    });
    await h.createTask(pmApi.token, {
      title: 'Browser smoke task',
      project_id: project.id,
    });

    const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taskflow-browser-'));
    let child = null;
    let cdp = null;
    let devToolsPort = null;
    let browserStderr = '';
    const runtimeErrors = [];

    try {
      const args = [
        '--headless=new',
        '--disable-gpu',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-extensions',
        '--disable-background-networking',
        '--disable-component-update',
        '--disable-sync',
        '--metrics-recording-only',
        '--mute-audio',
        '--remote-debugging-port=0',
        `--user-data-dir=${profileDir}`,
        '--window-size=1280,900',
        'about:blank',
      ];
      if (process.platform === 'linux' && typeof process.getuid === 'function' && process.getuid() === 0) {
        args.unshift('--no-sandbox');
      }

      child = spawn(browserPath, args, { stdio: ['ignore', 'ignore', 'pipe'] });
      child.stderr.on('data', (chunk) => {
        browserStderr = `${browserStderr}${chunk}`.slice(-4000);
      });

      devToolsPort = await readDevToolsPort(profileDir, child, () => browserStderr);
      const targets = await waitFor(
        async () => {
          const response = await fetch(`http://127.0.0.1:${devToolsPort}/json/list`);
          const list = await response.json();
          return list.some((target) => target.type === 'page' && target.webSocketDebuggerUrl) ? list : null;
        },
        'browser page target'
      );
      const pageTarget = targets.find((target) => target.type === 'page' && target.webSocketDebuggerUrl);
      cdp = await CdpClient.connect(pageTarget.webSocketDebuggerUrl);
      await cdp.send('Page.enable');
      await cdp.send('Runtime.enable');
      await cdp.send('Log.enable');

      cdp.onEvent((message) => {
        if (message.method === 'Runtime.exceptionThrown') {
          const details = message.params.exceptionDetails;
          runtimeErrors.push(details.exception?.description || details.text);
        }
        if (message.method === 'Log.entryAdded') {
          const entry = message.params.entry;
          if (entry.level === 'error' && entry.source === 'javascript') {
            runtimeErrors.push(entry.text);
          }
        }
      });

      const navigate = async (url, readyExpression, label) => {
        await cdp.send('Page.navigate', { url });
        await waitFor(() => cdp.evaluate(readyExpression), label);
      };

      // 1. Login page + enumeration-safe forgot-password form.
      await navigate(
        `${h.origin}/`,
        "document.readyState !== 'loading' && !!document.getElementById('loginForm')",
        'login page'
      );
      assert.equal(await cdp.evaluate("document.title.includes('TaskFlow Pro')"), true);

      await cdp.evaluate("document.querySelector('#loginForm .auth-link a[onclick]').click(); true");
      await waitFor(
        () => cdp.evaluate("document.getElementById('forgotForm').style.display === 'block'"),
        'forgot-password form'
      );
      await cdp.evaluate(`
        document.getElementById('forgotEmail').value = ${JSON.stringify(h.users.pm.email)};
        document.getElementById('forgotBtn').click();
        true;
      `);
      await waitFor(
        () =>
          cdp.evaluate(
            "document.getElementById('okMsg').style.display === 'block' && document.getElementById('loginForm').style.display !== 'none'"
          ),
        'forgot-password generic confirmation and return to sign in'
      );
      const forgotMessage = await cdp.evaluate("document.getElementById('okMsg').textContent");
      assert.match(forgotMessage, /If the account exists/);

      // 2. Real UI sign-in as project manager, token storage and dashboard fetch.
      await cdp.evaluate(`
        document.getElementById('email').value = ${JSON.stringify(h.users.pm.email)};
        document.getElementById('password').value = ${JSON.stringify(h.users.pm.password)};
        document.getElementById('loginBtn').click();
        true;
      `);
      await waitFor(
        () => cdp.evaluate("location.pathname.endsWith('/pages/admin-dashboard.html')"),
        'redirect to admin dashboard'
      );
      await waitFor(() => cdp.evaluate("!!localStorage.getItem('tf_token')"), 'stored session token');
      await waitFor(
        () =>
          cdp.evaluate(
            "!!document.querySelector('#page-content .stats-grid') && document.getElementById('page-content').innerText.includes('Browser smoke task')"
          ),
        'dashboard to render fetched task data'
      );

      // 3. Password reset page with a real one-time token from the DB (email
      // delivery is mocked separately; this verifies the click-through page).
      const resetToken = crypto.randomBytes(32).toString('hex');
      const tokenHash = crypto.createHash('sha256').update(resetToken).digest('hex');
      const expiresAt = new Date(Date.now() + 30 * 60_000).toISOString();
      await h.db.execute(
        `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at, requested_ip)
         VALUES (?, ?, ?, ?)`,
        [h.users.employee.id, tokenHash, expiresAt, '127.0.0.1']
      );

      await navigate(
        `${h.origin}/pages/reset-password.html?token=${resetToken}`,
        "document.readyState !== 'loading' && document.getElementById('resetForm').style.display === 'block'",
        'reset-password page'
      );
      assert.equal(
        await cdp.evaluate(`document.body.innerText.includes(${JSON.stringify(resetToken)})`),
        false,
        'the raw token must not be rendered into the page'
      );

      const newPassword = 'BrowserReset!9876';
      await cdp.evaluate(`
        document.getElementById('password').value = ${JSON.stringify(newPassword)};
        document.getElementById('confirmPassword').value = 'Different!9876';
        document.getElementById('resetBtn').click();
        true;
      `);
      await waitFor(
        () => cdp.evaluate("document.getElementById('errorMsg').style.display === 'block'"),
        'mismatched password validation message'
      );
      assert.equal(
        await cdp.evaluate("document.getElementById('errorMsg').textContent"),
        'Passwords do not match'
      );

      await cdp.evaluate(`
        document.getElementById('password').value = ${JSON.stringify(newPassword)};
        document.getElementById('confirmPassword').value = ${JSON.stringify(newPassword)};
        document.getElementById('resetBtn').click();
        true;
      `);
      await waitFor(
        () =>
          cdp.evaluate(
            "document.getElementById('donePanel').style.display === 'block' && document.getElementById('okMsg').style.display === 'block'"
          ),
        'successful password reset panel'
      );
      assert.equal(
        await cdp.evaluate("localStorage.getItem('tf_token') === null"),
        true,
        'reset clears the local session like the server revoked sessions'
      );

      // 4. Sign in through the UI with the new password after the reset.
      await navigate(
        `${h.origin}/index.html`,
        "document.readyState !== 'loading' && document.getElementById('loginForm').style.display !== 'none'",
        'login page after reset'
      );
      await cdp.evaluate(`
        document.getElementById('email').value = ${JSON.stringify(h.users.employee.email)};
        document.getElementById('password').value = ${JSON.stringify(newPassword)};
        document.getElementById('loginBtn').click();
        true;
      `);
      await waitFor(
        () => cdp.evaluate("location.pathname.endsWith('/pages/dashboard.html')"),
        'employee dashboard after reset login'
      );
      await waitFor(() => cdp.evaluate("!!localStorage.getItem('tf_token')"), 'new session token');
      assert.equal(await cdp.evaluate("document.title.includes('TaskFlow Pro')"), true);

      assert.deepEqual(runtimeErrors, [], `browser runtime errors: ${runtimeErrors.join(' | ')}`);
    } finally {
      if (cdp) cdp.close();
      await stopBrowser(child, devToolsPort);
      await sleep(150);
      try {
        fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
      } catch (_) {
        // Best-effort cleanup on Windows if a browser helper still holds a file.
      }
    }
  }
);
