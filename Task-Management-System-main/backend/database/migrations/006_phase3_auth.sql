-- ============================================================================
-- Phase 3 - authentication, sessions and organization management
-- ============================================================================
-- Adds one-time password-reset tokens and migrates stored legacy role values
-- to the canonical six-role vocabulary. The schema already accepts both
-- vocabularies (Phase 2), so this migration is data-only for existing rows.
-- ============================================================================

PRAGMA foreign_keys = ON;

-- ── one-time password reset tokens ─────────────────────────────────────────
-- Only the SHA-256 hash of the token is stored. A database leak therefore does
-- not yield a usable reset link.
CREATE TABLE password_reset_tokens (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash   TEXT    NOT NULL UNIQUE,
  expires_at   TEXT    NOT NULL,
  used_at      TEXT,
  requested_ip TEXT,
  created_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX idx_password_reset_user   ON password_reset_tokens (user_id, created_at DESC);
CREATE INDEX idx_password_reset_expiry ON password_reset_tokens (expires_at);

-- ── canonical role values ──────────────────────────────────────────────────
-- `roles.legacy_code` remains the historical mapping for importers. The live
-- users table now uses the enterprise codes exclusively.
UPDATE users SET role = 'system_admin'    WHERE role = 'admin';
UPDATE users SET role = 'project_manager' WHERE role = 'task_manager';

-- Sessions are looked up by token id on every authenticated request.
CREATE INDEX IF NOT EXISTS idx_user_sessions_token
  ON user_sessions (token_id);

-- Department membership pages filter by active department.
CREATE INDEX IF NOT EXISTS idx_users_department_active
  ON users (department_id, is_active);

-- Timeline queries for the audit dashboard.
CREATE INDEX IF NOT EXISTS idx_audit_logs_created
  ON audit_logs (created_at DESC);
