#!/usr/bin/env node
'use strict';

/**
 * Liveness + readiness monitor for cron, systemd timers, container health
 * checks or uptime monitoring.
 *
 * Usage:
 *   node --disable-warning=ExperimentalWarning scripts/check-health.js
 *   node ... scripts/check-health.js --url https://tasks.example.com --json
 *   node ... scripts/check-health.js --url http://127.0.0.1:5000 --timeout 3000
 *
 * Exit code 0 only when both liveness and database readiness pass. Output is
 * concise diagnostic text/JSON; environment secrets are never printed.
 */

const dotenv = require('dotenv');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
dotenv.config({ path: path.join(ROOT, '.env') });

function argument(name) {
  const index = process.argv.indexOf(name);
  if (index < 0) return undefined;
  return process.argv[index + 1];
}

async function requestJson(url, timeoutMs) {
  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    const text = await response.text();
    let body = null;
    try { body = JSON.parse(text); } catch (_) { body = null; }
    return {
      ok: response.ok,
      status: response.status,
      body,
      latencyMs: Date.now() - startedAt,
    };
  } catch (error) {
    return {
      ok: false,
      status: 0,
      body: null,
      latencyMs: Date.now() - startedAt,
      networkError: error?.name === 'AbortError' ? `timeout after ${timeoutMs}ms` : (error?.message || 'network error'),
    };
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const defaultBase = process.env.HEALTH_URL
    || process.env.APP_URL
    || `http://127.0.0.1:${process.env.PORT || 5000}`;
  const base = (argument('--url') || defaultBase).replace(/\/+$/, '');
  const timeoutMs = Number.parseInt(argument('--timeout') || process.env.HEALTH_TIMEOUT_MS || '5000', 10);
  if (!Number.isFinite(timeoutMs) || timeoutMs < 100) {
    process.stderr.write('health check failed: timeout must be >= 100ms\n');
    process.exitCode = 1;
    return;
  }

  const liveness = await requestJson(`${base}/api/v1/health`, timeoutMs);
  const readiness = await requestJson(`${base}/api/v1/health/ready`, timeoutMs);

  const liveOk = liveness.ok && liveness.body?.status === 'ok';
  const readyOk = readiness.ok
    && readiness.body?.status === 'ok'
    && readiness.body?.database?.status === 'ok'
    && Array.isArray(readiness.body?.database?.missingTables)
    && readiness.body.database.missingTables.length === 0;

  const report = {
    ok: liveOk && readyOk,
    url: base,
    liveness: {
      ok: liveOk,
      httpStatus: liveness.status,
      latencyMs: liveness.latencyMs,
      error: liveness.networkError || (!liveOk ? 'unexpected response' : undefined),
    },
    readiness: {
      ok: readyOk,
      httpStatus: readiness.status,
      latencyMs: readiness.latencyMs,
      status: readiness.body?.status ?? null,
      database: readiness.body?.database
        ? {
            status: readiness.body.database.status ?? null,
            version: readiness.body.database.version ?? null,
            latencyMs: readiness.body.database.latencyMs ?? null,
            tables: readiness.body.database.tables ?? null,
            missingTables: readiness.body.database.missingTables ?? null,
          }
        : null,
      error: readiness.networkError || (!readyOk ? 'unexpected response' : undefined),
    },
  };

  if (process.argv.includes('--json')) {
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  } else {
    process.stdout.write(`liveness:  ${liveOk ? 'ok' : 'FAIL'} (http ${liveness.status}, ${liveness.latencyMs}ms)\n`);
    if (readyOk) {
      process.stdout.write(
        `readiness: ok (http ${readiness.status}, db latency ${readiness.body.database.latencyMs}ms, ` +
        `${readiness.body.database.tables} tables)\n`
      );
    } else {
      const detail = report.readiness.error && report.readiness.error !== 'unexpected response'
        ? report.readiness.error
        : `http ${readiness.status}, status ${report.readiness.status}, db ${report.readiness.database?.status || 'unknown'}`;
      process.stdout.write(`readiness: FAIL (${detail})\n`);
    }
  }

  process.exitCode = report.ok ? 0 : 1;
}

main();
