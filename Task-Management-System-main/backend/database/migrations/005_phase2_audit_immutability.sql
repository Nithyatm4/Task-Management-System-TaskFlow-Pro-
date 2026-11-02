-- ============================================================================
-- TaskFlow Pro — Phase 2: immutable audit storage
-- ============================================================================
-- 002 initially gave `audit_logs.user_id` a foreign key with ON DELETE SET NULL.
-- That is incompatible with append-only storage: deleting a user would issue an
-- UPDATE against audit rows. The column becomes a historical actor id with no
-- foreign key, and the append-only triggers are recreated because dropping the
-- table also drops its triggers.
--
-- This migration is safe on both fresh and existing databases (it rebuilds the
-- table from its own contents).
-- ============================================================================

DROP TABLE IF EXISTS audit_logs_new;

CREATE TABLE audit_logs_new (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER,
  action      TEXT    NOT NULL,
  entity_type TEXT    NOT NULL,
  entity_id   INTEGER,
  old_values  TEXT,
  new_values  TEXT,
  ip_address  TEXT,
  user_agent  TEXT,
  request_id  TEXT,
  prev_hash   TEXT,
  record_hash TEXT,
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

INSERT INTO audit_logs_new
  (id, user_id, action, entity_type, entity_id, old_values, new_values,
   ip_address, user_agent, request_id, prev_hash, record_hash, created_at)
SELECT id, user_id, action, entity_type, entity_id, old_values, new_values,
       ip_address, user_agent, request_id, prev_hash, record_hash, created_at
  FROM audit_logs;

DROP TABLE audit_logs;
ALTER TABLE audit_logs_new RENAME TO audit_logs;

CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs (created_at);
CREATE INDEX IF NOT EXISTS idx_audit_logs_entity  ON audit_logs (entity_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_user    ON audit_logs (user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_audit_logs_action  ON audit_logs (action, created_at);

CREATE TRIGGER IF NOT EXISTS trg_audit_logs_no_update
BEFORE UPDATE ON audit_logs
BEGIN
  SELECT RAISE(ABORT, 'audit_logs is append-only');
END;

CREATE TRIGGER IF NOT EXISTS trg_audit_logs_no_delete
BEFORE DELETE ON audit_logs
BEGIN
  SELECT RAISE(ABORT, 'audit_logs is append-only');
END;
