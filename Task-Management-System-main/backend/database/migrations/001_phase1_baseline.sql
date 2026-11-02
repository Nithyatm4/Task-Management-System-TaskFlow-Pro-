-- ============================================================================
-- TaskFlow Pro — Phase 1 baseline migration (SQLite)
-- ============================================================================
-- Additive and idempotent: every object is created with IF NOT EXISTS, so
-- applying this file twice is harmless and an existing database is never
-- dropped, renamed or retyped.
--
-- Dialect notes versus the original MySQL schema:
--   * ENUM(...)                  → TEXT + CHECK (col IN (...))
--   * INT AUTO_INCREMENT PK      → INTEGER PRIMARY KEY AUTOINCREMENT
--   * TIMESTAMP ON UPDATE        → updated_at is written explicitly by the
--                                  repositories; no trigger magic
--   * TIMESTAMP DEFAULT NOW()    → TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ'))
--                                  so API timestamps stay ISO-8601 UTC, exactly
--                                  what the MySQL driver produced when serialised
--   * utf8mb4_unicode_ci          → COLLATE NOCASE on the columns that are
--                                  compared or sorted as text (email, names,
--                                  task titles, tag names), preserving
--                                  case-insensitive uniqueness and ordering
--   * information_schema guards  → CREATE INDEX IF NOT EXISTS
--
-- The original migration had to repair NULLs before adding NOT NULL, because
-- MySQL had accepted `INSERT ... VALUES (NULL)`. Here NOT NULL and CHECK are
-- part of the initial definition, so no repair pass is needed.
-- ============================================================================

-- ── users ───────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT    NOT NULL COLLATE NOCASE,
  email         TEXT    NOT NULL COLLATE NOCASE,
  password_hash TEXT    NOT NULL,
  role          TEXT    NOT NULL DEFAULT 'viewer'
                        CHECK (role IN ('admin','task_manager','viewer')),
  avatar        TEXT    DEFAULT NULL,
  is_active     INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_users_email ON users (email COLLATE NOCASE);

-- ── teams ───────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS teams (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT    NOT NULL COLLATE NOCASE,
  description TEXT,
  created_by  INTEGER NOT NULL,
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CONSTRAINT fk_teams_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_teams_name ON teams (name COLLATE NOCASE);

-- ── team_members ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS team_members (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id   INTEGER NOT NULL,
  user_id   INTEGER NOT NULL,
  joined_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CONSTRAINT uq_team_member UNIQUE (team_id, user_id),
  CONSTRAINT fk_tm_team FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE CASCADE,
  CONSTRAINT fk_tm_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- ── tasks ───────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS tasks (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  title       TEXT    NOT NULL COLLATE NOCASE,
  description TEXT,
  priority    TEXT    NOT NULL DEFAULT 'medium'
                      CHECK (priority IN ('high','medium','low')),
  status      TEXT    NOT NULL DEFAULT 'todo'
                      CHECK (status IN ('todo','inprogress','done')),
  due_date    TEXT    DEFAULT NULL,           -- 'YYYY-MM-DD', same as MySQL DATE
  created_by  INTEGER NOT NULL,
  assigned_to INTEGER DEFAULT NULL,
  team_id     INTEGER DEFAULT NULL,
  tags        TEXT    DEFAULT NULL,           -- legacy comma list; see task_tags
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CONSTRAINT fk_tasks_creator  FOREIGN KEY (created_by)  REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_tasks_assignee FOREIGN KEY (assigned_to) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_tasks_team     FOREIGN KEY (team_id)     REFERENCES teams(id) ON DELETE SET NULL
);

-- ── attachments ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS attachments (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id     INTEGER NOT NULL,
  uploaded_by INTEGER NOT NULL,
  file_name   TEXT    NOT NULL,
  file_path   TEXT    NOT NULL,
  file_type   TEXT    DEFAULT NULL,
  file_size   INTEGER DEFAULT NULL CHECK (file_size IS NULL OR file_size >= 0),
  uploaded_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CONSTRAINT fk_att_task     FOREIGN KEY (task_id)     REFERENCES tasks(id) ON DELETE CASCADE,
  CONSTRAINT fk_att_uploader FOREIGN KEY (uploaded_by) REFERENCES users(id) ON DELETE CASCADE
);

-- ── comments ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS comments (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id      INTEGER NOT NULL,
  user_id      INTEGER NOT NULL,
  comment_text TEXT    NOT NULL,
  created_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CONSTRAINT fk_comments_task FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
  CONSTRAINT fk_comments_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- ── activity_logs ───────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS activity_logs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL,
  task_id     INTEGER DEFAULT NULL,
  action      TEXT    NOT NULL,
  description TEXT,
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CONSTRAINT fk_actlog_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_actlog_task FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE SET NULL
);

-- ── notifications ───────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS notifications (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL,
  task_id    INTEGER DEFAULT NULL,
  message    TEXT    NOT NULL,
  type       TEXT    NOT NULL DEFAULT 'updated'
                     CHECK (type IN ('deadline','assigned','updated','completed','comment')),
  is_read    INTEGER NOT NULL DEFAULT 0 CHECK (is_read IN (0,1)),
  created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CONSTRAINT fk_notif_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_notif_task FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE SET NULL
);

-- ── tags (resolves the 1NF violation in tasks.tags) ─────────────────────────
CREATE TABLE IF NOT EXISTS tags (
  id   INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT    NOT NULL COLLATE NOCASE
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_tags_name ON tags (name COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS task_tags (
  task_id INTEGER NOT NULL,
  tag_id  INTEGER NOT NULL,
  PRIMARY KEY (task_id, tag_id),
  CONSTRAINT fk_tasktags_task FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
  CONSTRAINT fk_tasktags_tag  FOREIGN KEY (tag_id)  REFERENCES tags(id)  ON DELETE CASCADE
);

-- ============================================================================
-- Indexes
-- ============================================================================
-- SQLite, unlike MySQL 8, supports `CREATE INDEX IF NOT EXISTS`, so no
-- information_schema guard is required.

CREATE INDEX IF NOT EXISTS idx_tasks_status           ON tasks (status);
CREATE INDEX IF NOT EXISTS idx_tasks_due_date         ON tasks (due_date);
CREATE INDEX IF NOT EXISTS idx_tasks_assignee_status  ON tasks (assigned_to, status);
CREATE INDEX IF NOT EXISTS idx_tasks_team             ON tasks (team_id);
CREATE INDEX IF NOT EXISTS idx_tasks_creator          ON tasks (created_by);
CREATE INDEX IF NOT EXISTS idx_task_tags_tag          ON task_tags (tag_id);
CREATE INDEX IF NOT EXISTS idx_tm_user                ON team_members (user_id);
CREATE INDEX IF NOT EXISTS idx_notif_user_read        ON notifications (user_id, is_read);
CREATE INDEX IF NOT EXISTS idx_actlog_created         ON activity_logs (created_at);
CREATE INDEX IF NOT EXISTS idx_actlog_task            ON activity_logs (task_id, created_at);
CREATE INDEX IF NOT EXISTS idx_comments_task          ON comments (task_id, created_at);
CREATE INDEX IF NOT EXISTS idx_attachments_task       ON attachments (task_id);
