'use strict';

/**
 * Seed script.
 *
 *   npm run db:seed
 *
 * Creates the initial administrator so a fresh install is usable without either
 * (a) shipping a hard-coded account in the UI, or (b) letting the public
 * registration form mint admins. The original project had neither a seed nor a
 * working demo account, and "solved" bootstrap by accepting `role: "admin"` from
 * anonymous users.
 *
 * Idempotent: refuses to run when an active administrator already exists.
 */

const bcrypt = require('bcryptjs');
const config = require('../config');
const db = require('../config/database');
const logger = require('../config/logger');

async function main() {
  config.assertValid();

  if (!config.seed.adminPassword) {
    throw new Error('SEED_ADMIN_PASSWORD is not set — add it to .env before seeding');
  }

  if (config.seed.adminPassword.length < 8) {
    throw new Error('SEED_ADMIN_PASSWORD must be at least 8 characters');
  }

  const existingAdmin = await db.queryOne(
    "SELECT id, email FROM users WHERE role IN ('system_admin','admin') AND is_active = 1 LIMIT 1"
  );

  if (existingAdmin) {
    logger.info('seed.skipped', {
      reason: 'an active administrator already exists',
      email: existingAdmin.email,
    });
    return;
  }

  const existingUser = await db.queryOne('SELECT id FROM users WHERE email = ? LIMIT 1', [
    config.seed.adminEmail,
  ]);

  if (existingUser) {
    await db.execute(
      `UPDATE users
          SET role = 'system_admin',
              is_active = 1,
              updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE id = ?`,
      [existingUser.id]
    );
    logger.info('seed.promoted', { email: config.seed.adminEmail });
    return;
  }

  const passwordHash = await bcrypt.hash(config.seed.adminPassword, config.auth.bcryptRounds);

  const { insertId } = await db.execute(
    'INSERT INTO users (name, email, password_hash, role, is_active) VALUES (?, ?, ?, ?, 1)',
    [config.seed.adminName, config.seed.adminEmail, passwordHash, 'system_admin']
  );

  logger.info('seed.created', { id: insertId, email: config.seed.adminEmail, role: 'system_admin' });
  process.stdout.write(
    `\n  Administrator created\n    email    ${config.seed.adminEmail}\n    password the value of SEED_ADMIN_PASSWORD in .env\n\n  Change this password after signing in.\n\n`
  );
}

main()
  .catch((error) => {
    logger.error('seed.failed', { message: error.message });
    process.exit(1);
  })
  .finally(async () => {
    await db.close().catch(() => {});
  });
