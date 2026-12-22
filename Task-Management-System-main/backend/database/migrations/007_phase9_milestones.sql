-- ============================================================================
-- Phase 9 - approval and audit management
-- ============================================================================
-- Adds project milestones, the missing approval entity. The Phase 2
-- `task_approvals` table already accepts `entity_type = 'project_milestone'`,
-- so no approval-schema change is needed — only the milestone rows themselves.
--
-- Milestone lifecycle:
--   open -> pending_approval -> completed   (approved)
--        -> pending_approval -> rejected    (rejected, may resubmit)
-- Completion is never set directly; it is the result of an approval decision,
-- so the approval trail is always the source of truth for who signed off.
-- ============================================================================

PRAGMA foreign_keys = ON;

CREATE TABLE project_milestones (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id  INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name        TEXT    NOT NULL COLLATE NOCASE,
  description TEXT,
  due_date    TEXT    DEFAULT NULL,            -- 'YYYY-MM-DD'
  status      TEXT    NOT NULL DEFAULT 'open'
              CHECK (status IN ('open','pending_approval','completed','rejected')),
  completed_at TEXT   DEFAULT NULL,
  created_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX idx_milestones_project ON project_milestones (project_id, status);
CREATE INDEX idx_milestones_due     ON project_milestones (due_date);
