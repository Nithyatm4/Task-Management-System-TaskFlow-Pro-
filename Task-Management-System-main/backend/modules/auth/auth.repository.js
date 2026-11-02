'use strict';

/** Data access for the auth module. All SQL for authentication lives here. */

const db = require('../../config/database');

const PUBLIC_FIELDS = 'id, name, email, role, avatar, is_active, created_at, updated_at';

async function findByEmail(email, { includeHash = false } = {}) {
  const fields = includeHash ? `${PUBLIC_FIELDS}, password_hash` : PUBLIC_FIELDS;
  return db.queryOne(`SELECT ${fields} FROM users WHERE email = ? LIMIT 1`, [email]);
}

async function findById(id, { includeHash = false } = {}) {
  const fields = includeHash ? `${PUBLIC_FIELDS}, password_hash` : PUBLIC_FIELDS;
  return db.queryOne(`SELECT ${fields} FROM users WHERE id = ? LIMIT 1`, [id]);
}

async function emailExists(email) {
  const row = await db.queryOne('SELECT id FROM users WHERE email = ? LIMIT 1', [email]);
  return Boolean(row);
}

async function findProfile(userId) {
  return db.queryOne(
    `SELECT u.id, u.name, u.email, u.role, u.avatar, u.is_active,
            u.employee_code, u.job_title, u.phone, u.hire_date, u.timezone,
            u.capacity_hours_per_week, u.must_change_password, u.last_login_at,
            u.department_id, u.manager_id,
            u.created_at, u.updated_at,
            d.name AS department_name,
            m.name AS manager_name
       FROM users u
       LEFT JOIN departments d ON u.department_id = d.id
       LEFT JOIN users m ON u.manager_id = m.id
      WHERE u.id = ?
      LIMIT 1`,
    [userId]
  );
}

async function create({ name, email, passwordHash, role = 'viewer' }) {
  const { insertId } = await db.execute(
    'INSERT INTO users (name, email, password_hash, role, is_active) VALUES (?, ?, ?, ?, 1)',
    [name, email, passwordHash, role]
  );
  return findById(insertId);
}

async function updatePasswordHash(id, passwordHash) {
  const { affectedRows } = await db.execute(
    `UPDATE users
        SET password_hash = ?,
            must_change_password = 0,
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE id = ?`,
    [passwordHash, id]
  );
  return affectedRows > 0;
}

async function countUsers() {
  const row = await db.queryOne('SELECT COUNT(*) AS total FROM users');
  return Number(row?.total || 0);
}

// ── sessions ────────────────────────────────────────────────────────────────

async function createSession({ userId, tokenId, userAgent, ipAddress, expiresAt }) {
  const { insertId } = await db.execute(
    `INSERT INTO user_sessions
       (user_id, token_id, user_agent, ip_address, expires_at)
     VALUES (?, ?, ?, ?, ?)`,
    [userId, tokenId, userAgent ?? null, ipAddress ?? null, expiresAt]
  );
  return insertId;
}

async function findSession(tokenId) {
  return db.queryOne('SELECT * FROM user_sessions WHERE token_id = ? LIMIT 1', [tokenId]);
}

/**
 * Refresh `last_used_at` at most once per configured window, so a busy client
 * does not turn every read into a write.
 */
async function touchSession(tokenId, minutes = 5) {
  await db.execute(
    `UPDATE user_sessions
        SET last_used_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE token_id = ?
        AND (last_used_at IS NULL
             OR last_used_at < strftime('%Y-%m-%dT%H:%M:%fZ','now', ?))`,
    [tokenId, `-${Math.max(1, Number(minutes) || 5)} minutes`]
  );
}

async function revokeSession(tokenId, reason = 'logout') {
  const { affectedRows } = await db.execute(
    `UPDATE user_sessions
        SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
            revoked_reason = ?
      WHERE token_id = ? AND revoked_at IS NULL`,
    [reason, tokenId]
  );
  return affectedRows > 0;
}

async function revokeAllSessions(userId, { exceptTokenId = null, reason = 'password_changed' } = {}) {
  const params = [reason, userId];
  let except = '';
  if (exceptTokenId) {
    except = 'AND token_id <> ?';
    params.push(exceptTokenId);
  }

  const { affectedRows } = await db.execute(
    `UPDATE user_sessions
        SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
            revoked_reason = ?
      WHERE user_id = ? AND revoked_at IS NULL ${except}`,
    params
  );
  return affectedRows;
}

async function listSessions(userId) {
  return db.query(
    `SELECT id, user_id, token_id, user_agent, ip_address,
            created_at, last_used_at, expires_at, revoked_at, revoked_reason
       FROM user_sessions
      WHERE user_id = ?
      ORDER BY created_at DESC, id DESC`,
    [userId]
  );
}

async function findSessionById(id, userId) {
  return db.queryOne(
    'SELECT * FROM user_sessions WHERE id = ? AND user_id = ? LIMIT 1',
    [id, userId]
  );
}

async function revokeSessionById(id, userId, reason = 'revoked') {
  const { affectedRows } = await db.execute(
    `UPDATE user_sessions
        SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
            revoked_reason = ?
      WHERE id = ? AND user_id = ? AND revoked_at IS NULL`,
    [reason, id, userId]
  );
  return affectedRows > 0;
}

async function updateLastLogin(userId) {
  await db.execute(
    `UPDATE users
        SET last_login_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE id = ?`,
    [userId]
  );
}

async function deleteExpiredSessions() {
  const { affectedRows } = await db.execute(
    `DELETE FROM user_sessions
      WHERE expires_at < strftime('%Y-%m-%dT%H:%M:%fZ','now','-7 days')`
  );
  return affectedRows;
}

// ── password reset ──────────────────────────────────────────────────────────

async function createResetToken({ userId, tokenHash, expiresAt, requestedIp }) {
  const { insertId } = await db.execute(
    `INSERT INTO password_reset_tokens
       (user_id, token_hash, expires_at, requested_ip)
     VALUES (?, ?, ?, ?)`,
    [userId, tokenHash, expiresAt, requestedIp ?? null]
  );
  return insertId;
}

async function findResetToken(tokenHash) {
  return db.queryOne(
    `SELECT prt.*, u.email, u.name, u.is_active
       FROM password_reset_tokens prt
       JOIN users u ON prt.user_id = u.id
      WHERE prt.token_hash = ?
      LIMIT 1`,
    [tokenHash]
  );
}

async function markResetTokenUsed(id) {
  const { affectedRows } = await db.execute(
    `UPDATE password_reset_tokens
        SET used_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE id = ? AND used_at IS NULL`,
    [id]
  );
  return affectedRows > 0;
}

async function invalidateResetTokens(userId) {
  await db.execute(
    `UPDATE password_reset_tokens
        SET used_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE user_id = ? AND used_at IS NULL`,
    [userId]
  );
}

async function deleteExpiredResetTokens() {
  const { affectedRows } = await db.execute(
    `DELETE FROM password_reset_tokens
      WHERE expires_at < strftime('%Y-%m-%dT%H:%M:%fZ','now','-7 days')`
  );
  return affectedRows;
}

module.exports = {
  PUBLIC_FIELDS,
  findByEmail,
  findById,
  findProfile,
  emailExists,
  create,
  updatePasswordHash,
  countUsers,
  createSession,
  findSession,
  touchSession,
  revokeSession,
  revokeAllSessions,
  listSessions,
  findSessionById,
  revokeSessionById,
  updateLastLogin,
  deleteExpiredSessions,
  createResetToken,
  findResetToken,
  markResetTokenUsed,
  invalidateResetTokens,
  deleteExpiredResetTokens,
};
