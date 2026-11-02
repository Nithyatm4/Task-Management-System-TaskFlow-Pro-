'use strict';

/**
 * Health endpoints.
 *
 * `GET /health`      → liveness. Answers "is this process running?" and must not
 *                      touch the database, so it stays cheap and cannot flap.
 * `GET /health/ready` → readiness. Answers "can this process serve traffic?" and
 *                      does check the database, which the original /api/health
 *                      did not — it reported `ok` while the database was
 *                      unreachable (BUG-19).
 */

const express = require('express');
const asyncHandler = require('../../utils/asyncHandler');
const db = require('../../config/database');
const config = require('../../config');

const router = express.Router();

const startedAt = Date.now();

router.get('/', (req, res) => {
  const body = {
    status: 'ok',
    time: new Date().toISOString(),
    // Legacy consumers (and the original contract) read `status` and `time`.
    ...(config.isProduction ? {} : { uptimeSeconds: Math.round((Date.now() - startedAt) / 1000) }),
  };

  res.status(200).json(body);
});

router.get(
  '/ready',
  asyncHandler(async (req, res) => {
    const payload = {
      status: 'ok',
      env: config.env,
      version: require('../../../package.json').version,
      uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
      database: null,
    };

    try {
      const probe = await db.probe();
      payload.database = {
        status: probe.missingTables.length ? 'degraded' : 'ok',
        name: probe.database,
        version: probe.version,
        latencyMs: probe.latencyMs,
        tables: probe.tables,
        missingTables: probe.missingTables,
      };

      const httpStatus = probe.missingTables.length ? 503 : 200;
      return res.status(httpStatus).json(payload);
    } catch (error) {
      payload.status = 'unavailable';
      payload.database = { status: 'down', error: error.code || error.name };
      return res.status(503).json(payload);
    }
  })
);

module.exports = router;
