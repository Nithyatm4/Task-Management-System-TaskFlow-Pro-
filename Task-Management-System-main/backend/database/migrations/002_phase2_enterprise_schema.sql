-- ============================================================================
-- TaskFlow Pro — Phase 2: enterprise relational schema (SQLite)
-- ============================================================================
-- Additive where possible. Three tables are rebuilt in place because SQLite
-- cannot alter a CHECK constraint:
--
--   users          role vocabulary + employee/organisation columns
--   tasks          project/subtask/template columns + lifecycle vocabulary
--   notifications  entity references, read timestamps, dedupe key
--
-- The migration runner disables `PRAGMA foreign_keys` around each migration and
-- runs `PRAGMA foreign_key_check` before committing, which is the documented
-- SQLite procedure for rebuilding a table that other tables reference.
--
-- LEGACY VOCABULARY
-- -----------------
-- The running Phase 1 API and frontend use `admin`, `task_manager`, `viewer`
-- and `done`. Those values remain valid so the application keeps working while
-- Phase 3 (roles) and Phase 5 (task lifecycle) migrate the code. The mapping
-- between legacy role codes and the six enterprise roles is stored in
-- `roles.legacy_code`, not duplicated in application code.
-- ============================================================================

-- ── roles / permissions ─────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS roles (
  code        TEXT    PRIMARY KEY,
  name        TEXT    NOT NULL,
  description TEXT,
  rank        INTEGER NOT NULL UNIQUE,
  legacy_code TEXT    UNIQUE,
  is_system   INTEGER NOT NULL DEFAULT 0 CHECK (is_system IN (0,1)),
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- The six enterprise roles. `rank` defines escalation order (1 = highest);
-- `legacy_code` maps the Phase 1 vocabulary onto the enterprise model.
INSERT OR IGNORE INTO roles (code, name, description, rank, legacy_code, is_system) VALUES
  ('system_admin',         'System Administrator',   'Platform owner: full access, user and role administration.', 1, 'admin',        1),
  ('organization_manager', 'Organization Manager',   'Owns departments, teams and cross-project delivery.',        2, NULL,           1),
  ('project_manager',      'Project Manager',        'Owns projects, members, tasks and approvals.',               3, 'task_manager', 1),
  ('team_leader',          'Team Leader',            'Leads a team: assigns work, approves completion.',           4, NULL,           1),
  ('employee',             'Employee',               'Works on assigned tasks, tracks time, collaborates.',        5, NULL,           1),
  ('viewer',               'Viewer',                 'Read-only access to work they are shared into.',             6, 'viewer',       1);

CREATE TABLE IF NOT EXISTS permissions (
  code        TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  category    TEXT NOT NULL,
  description TEXT
);

CREATE TABLE IF NOT EXISTS role_permissions (
  role_code       TEXT NOT NULL REFERENCES roles(code)       ON DELETE CASCADE ON UPDATE CASCADE,
  permission_code TEXT NOT NULL REFERENCES permissions(code) ON DELETE CASCADE ON UPDATE CASCADE,
  granted_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (role_code, permission_code)
);

CREATE INDEX IF NOT EXISTS idx_role_permissions_permission
  ON role_permissions (permission_code);

-- ── users (rebuild) ─────────────────────────────────────────────────────────
-- Rebuilt before `departments` so the self-referencing manager FK can be
-- created without a circular table dependency. `department_id` is added by
-- ALTER below, once `departments` exists.
DROP TABLE IF EXISTS users_new;

CREATE TABLE users_new (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT    NOT NULL COLLATE NOCASE,
  email         TEXT    NOT NULL COLLATE NOCASE,
  password_hash TEXT    NOT NULL,
  role          TEXT    NOT NULL DEFAULT 'viewer'
                        CHECK (role IN (
                          'system_admin','organization_manager','project_manager',
                          'team_leader','employee','viewer',
                          'admin','task_manager'
                        )),
  manager_id    INTEGER REFERENCES users_new(id) ON DELETE SET NULL,
  employee_code TEXT    COLLATE NOCASE,
  job_title     TEXT,
  phone         TEXT,
  hire_date     TEXT    DEFAULT NULL,           -- 'YYYY-MM-DD'
  timezone      TEXT    NOT NULL DEFAULT 'UTC',
  capacity_hours_per_week REAL NOT NULL DEFAULT 40
                        CHECK (capacity_hours_per_week > 0 AND capacity_hours_per_week <= 168),
  avatar        TEXT    DEFAULT NULL,
  is_active     INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  must_change_password INTEGER NOT NULL DEFAULT 0 CHECK (must_change_password IN (0,1)),
  last_login_at TEXT    DEFAULT NULL,
  created_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CONSTRAINT ck_users_not_own_manager CHECK (manager_id IS NULL OR manager_id <> id)
);

INSERT INTO users_new (id, name, email, password_hash, role, avatar, is_active, created_at, updated_at)
SELECT id, name, email, password_hash, role, avatar, is_active, created_at, updated_at
  FROM users;

DROP TABLE users;
ALTER TABLE users_new RENAME TO users;

CREATE UNIQUE INDEX IF NOT EXISTS uq_users_email ON users (email COLLATE NOCASE);
CREATE UNIQUE INDEX IF NOT EXISTS uq_users_employee_code
  ON users (employee_code COLLATE NOCASE) WHERE employee_code IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_users_role_active ON users (role, is_active);
CREATE INDEX IF NOT EXISTS idx_users_manager      ON users (manager_id);

-- ── departments ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS departments (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT    NOT NULL COLLATE NOCASE,
  code        TEXT    COLLATE NOCASE,
  description TEXT,
  manager_id  INTEGER REFERENCES users(id)        ON DELETE SET NULL,
  parent_id   INTEGER REFERENCES departments(id)  ON DELETE SET NULL,
  is_active   INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CONSTRAINT ck_departments_not_own_parent CHECK (parent_id IS NULL OR parent_id <> id)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_departments_name ON departments (name COLLATE NOCASE);
CREATE UNIQUE INDEX IF NOT EXISTS uq_departments_code
  ON departments (code COLLATE NOCASE) WHERE code IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_departments_parent  ON departments (parent_id);
CREATE INDEX IF NOT EXISTS idx_departments_manager ON departments (manager_id);

-- Added after `departments` exists: SQLite can add a nullable FK column to an
-- existing table, it cannot add a table constraint.
ALTER TABLE users ADD COLUMN department_id INTEGER
  REFERENCES departments(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_users_department ON users (department_id);

-- ── sessions / tokens ───────────────────────────────────────────────────────
-- Only the JWT id (`jti`) is stored, never the signed token or a password.
CREATE TABLE IF NOT EXISTS user_sessions (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_id       TEXT    NOT NULL UNIQUE,
  user_agent     TEXT,
  ip_address     TEXT,
  created_at     TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_used_at   TEXT,
  expires_at     TEXT    NOT NULL,
  revoked_at     TEXT,
  revoked_reason TEXT
);

CREATE INDEX IF NOT EXISTS idx_user_sessions_user    ON user_sessions (user_id, expires_at);
CREATE INDEX IF NOT EXISTS idx_user_sessions_expires ON user_sessions (expires_at);

-- ── task templates ──────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS task_templates (
  id                      INTEGER PRIMARY KEY AUTOINCREMENT,
  name                    TEXT    NOT NULL COLLATE NOCASE,
  description             TEXT,
  default_priority        TEXT    NOT NULL DEFAULT 'medium'
                          CHECK (default_priority IN ('low','medium','high','critical')),
  default_estimated_hours REAL    CHECK (default_estimated_hours IS NULL OR default_estimated_hours >= 0),
  created_by              INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  is_active               INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at              TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at              TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_task_templates_name ON task_templates (name COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS task_template_items (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  template_id      INTEGER NOT NULL REFERENCES task_templates(id) ON DELETE CASCADE,
  parent_item_id   INTEGER REFERENCES task_template_items(id)     ON DELETE CASCADE,
  title            TEXT    NOT NULL COLLATE NOCASE,
  description      TEXT,
  priority         TEXT    NOT NULL DEFAULT 'medium'
                   CHECK (priority IN ('low','medium','high','critical')),
  estimated_hours  REAL    CHECK (estimated_hours IS NULL OR estimated_hours >= 0),
  offset_days      INTEGER NOT NULL DEFAULT 0,
  position         INTEGER NOT NULL DEFAULT 0,
  created_at       TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CONSTRAINT ck_template_items_not_own_parent CHECK (parent_item_id IS NULL OR parent_item_id <> id)
);

CREATE INDEX IF NOT EXISTS idx_template_items_template ON task_template_items (template_id, position);
CREATE INDEX IF NOT EXISTS idx_template_items_parent   ON task_template_items (parent_item_id);

-- ── projects ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS projects (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT    NOT NULL COLLATE NOCASE,
  code          TEXT    COLLATE NOCASE,
  description   TEXT,
  department_id INTEGER REFERENCES departments(id) ON DELETE SET NULL,
  manager_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  status        TEXT    NOT NULL DEFAULT 'planning'
                CHECK (status IN ('planning','active','on_hold','completed','archived','cancelled')),
  priority      TEXT    NOT NULL DEFAULT 'medium'
                CHECK (priority IN ('low','medium','high','critical')),
  start_date    TEXT    DEFAULT NULL,
  end_date      TEXT    DEFAULT NULL,
  archived_at   TEXT    DEFAULT NULL,
  created_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CONSTRAINT ck_projects_date_order
    CHECK (end_date IS NULL OR start_date IS NULL OR end_date >= start_date)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_projects_name ON projects (name COLLATE NOCASE);
CREATE UNIQUE INDEX IF NOT EXISTS uq_projects_code
  ON projects (code COLLATE NOCASE) WHERE code IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_projects_status     ON projects (status);
CREATE INDEX IF NOT EXISTS idx_projects_manager    ON projects (manager_id);
CREATE INDEX IF NOT EXISTS idx_projects_department ON projects (department_id);
CREATE INDEX IF NOT EXISTS idx_projects_dates      ON projects (start_date, end_date);

CREATE TABLE IF NOT EXISTS project_members (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id   INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id      INTEGER NOT NULL REFERENCES users(id)    ON DELETE CASCADE,
  project_role TEXT    NOT NULL DEFAULT 'member'
               CHECK (project_role IN ('manager','lead','member','viewer')),
  added_by     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  joined_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CONSTRAINT uq_project_member UNIQUE (project_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_project_members_user ON project_members (user_id);
CREATE INDEX IF NOT EXISTS idx_project_members_role ON project_members (project_id, project_role);

-- ── tasks (rebuild) ─────────────────────────────────────────────────────────
DROP TABLE IF EXISTS tasks_new;

CREATE TABLE tasks_new (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  title               TEXT    NOT NULL COLLATE NOCASE,
  description         TEXT,
  project_id          INTEGER REFERENCES projects(id)         ON DELETE SET NULL,
  parent_task_id      INTEGER REFERENCES tasks_new(id)        ON DELETE CASCADE,
  priority            TEXT    NOT NULL DEFAULT 'medium'
                      CHECK (priority IN ('low','medium','high','critical')),
  status              TEXT    NOT NULL DEFAULT 'todo'
                      CHECK (status IN ('backlog','todo','inprogress','in_review',
                                        'blocked','completed','cancelled','done')),
  due_date            TEXT    DEFAULT NULL,           -- 'YYYY-MM-DD'
  start_date          TEXT    DEFAULT NULL,           -- 'YYYY-MM-DD'
  estimated_hours     REAL    CHECK (estimated_hours IS NULL OR estimated_hours >= 0),
  created_by          INTEGER REFERENCES users(id) ON DELETE SET NULL,
  assigned_to         INTEGER REFERENCES users(id) ON DELETE SET NULL,
  team_id             INTEGER REFERENCES teams(id) ON DELETE SET NULL,
  tags                TEXT    DEFAULT NULL,           -- legacy comma list; see task_tags
  template_id         INTEGER REFERENCES task_templates(id) ON DELETE SET NULL,
  recurrence_rule     TEXT    DEFAULT NULL,           -- iCalendar RRULE
  recurrence_parent_id INTEGER REFERENCES tasks_new(id) ON DELETE SET NULL,
  completed_at        TEXT    DEFAULT NULL,
  archived_at         TEXT    DEFAULT NULL,
  created_at          TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at          TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CONSTRAINT ck_tasks_date_order
    CHECK (due_date IS NULL OR start_date IS NULL OR due_date >= start_date),
  CONSTRAINT ck_tasks_not_own_parent
    CHECK (parent_task_id IS NULL OR parent_task_id <> id),
  CONSTRAINT ck_tasks_not_own_recurrence_parent
    CHECK (recurrence_parent_id IS NULL OR recurrence_parent_id <> id)
);

INSERT INTO tasks_new
  (id, title, description, priority, status, due_date,
   created_by, assigned_to, team_id, tags, created_at, updated_at)
SELECT id, title, description, priority, status, due_date,
       created_by, assigned_to, team_id, tags, created_at, updated_at
  FROM tasks;

-- Legacy `done` rows get a completion timestamp so reporting has a real value.
UPDATE tasks_new
   SET completed_at = updated_at
 WHERE status = 'done' AND completed_at IS NULL;

DROP TABLE tasks;
ALTER TABLE tasks_new RENAME TO tasks;

CREATE INDEX IF NOT EXISTS idx_tasks_status           ON tasks (status);
CREATE INDEX IF NOT EXISTS idx_tasks_due_date         ON tasks (due_date);
CREATE INDEX IF NOT EXISTS idx_tasks_assignee_status  ON tasks (assigned_to, status);
CREATE INDEX IF NOT EXISTS idx_tasks_team             ON tasks (team_id);
CREATE INDEX IF NOT EXISTS idx_tasks_creator          ON tasks (created_by);
CREATE INDEX IF NOT EXISTS idx_tasks_project_status   ON tasks (project_id, status);
CREATE INDEX IF NOT EXISTS idx_tasks_parent           ON tasks (parent_task_id);
CREATE INDEX IF NOT EXISTS idx_tasks_start_date       ON tasks (start_date);
CREATE INDEX IF NOT EXISTS idx_tasks_completed_at     ON tasks (completed_at);
CREATE INDEX IF NOT EXISTS idx_tasks_open_due
  ON tasks (due_date, status) WHERE due_date IS NOT NULL;

-- ── task dependencies ───────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS task_dependencies (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id             INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  depends_on_task_id  INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  dependency_type     TEXT    NOT NULL DEFAULT 'finish_to_start'
                      CHECK (dependency_type IN ('finish_to_start')),
  is_mandatory        INTEGER NOT NULL DEFAULT 1 CHECK (is_mandatory IN (0,1)),
  lag_days            INTEGER NOT NULL DEFAULT 0,
  waived_by           INTEGER REFERENCES users(id) ON DELETE SET NULL,
  waived_at           TEXT    DEFAULT NULL,
  waiver_reason       TEXT    DEFAULT NULL,
  created_by          INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at          TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CONSTRAINT uq_task_dependency UNIQUE (task_id, depends_on_task_id),
  CONSTRAINT ck_task_dependency_not_self CHECK (task_id <> depends_on_task_id)
);

CREATE INDEX IF NOT EXISTS idx_task_dependencies_dep ON task_dependencies (depends_on_task_id);

-- ── timesheets / time tracking ──────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS timesheets (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  week_start     TEXT    NOT NULL,               -- 'YYYY-MM-DD' (Monday)
  week_end       TEXT    NOT NULL,               -- 'YYYY-MM-DD' (Sunday)
  status         TEXT    NOT NULL DEFAULT 'draft'
                 CHECK (status IN ('draft','submitted','approved','rejected')),
  submitted_at   TEXT,
  reviewed_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at    TEXT,
  review_comment TEXT,
  created_at     TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at     TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CONSTRAINT uq_timesheet_user_week UNIQUE (user_id, week_start),
  CONSTRAINT ck_timesheet_week_order CHECK (week_end >= week_start)
);

CREATE INDEX IF NOT EXISTS idx_timesheets_status ON timesheets (status, week_start);

CREATE TABLE IF NOT EXISTS time_entries (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  task_id      INTEGER REFERENCES tasks(id)      ON DELETE SET NULL,
  project_id   INTEGER REFERENCES projects(id)   ON DELETE SET NULL,
  timesheet_id INTEGER REFERENCES timesheets(id) ON DELETE SET NULL,
  entry_date   TEXT    NOT NULL,                 -- 'YYYY-MM-DD'
  started_at   TEXT,
  ended_at     TEXT,
  minutes      INTEGER CHECK (minutes IS NULL OR minutes >= 0),
  description  TEXT,
  billable     INTEGER NOT NULL DEFAULT 0 CHECK (billable IN (0,1)),
  status       TEXT    NOT NULL DEFAULT 'draft'
               CHECK (status IN ('draft','submitted','approved','rejected')),
  approved_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  approved_at  TEXT,
  created_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CONSTRAINT ck_time_entry_interval
    CHECK (ended_at IS NULL OR started_at IS NULL OR ended_at >= started_at),
  -- a manual entry carries minutes; a running timer carries a start time
  CONSTRAINT ck_time_entry_value
    CHECK (minutes IS NOT NULL OR started_at IS NOT NULL),
  CONSTRAINT ck_time_entry_end_needs_start
    CHECK (ended_at IS NULL OR started_at IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_time_entries_user_date ON time_entries (user_id, entry_date);
CREATE INDEX IF NOT EXISTS idx_time_entries_task      ON time_entries (task_id, entry_date);
CREATE INDEX IF NOT EXISTS idx_time_entries_project   ON time_entries (project_id, entry_date);
CREATE INDEX IF NOT EXISTS idx_time_entries_sheet     ON time_entries (timesheet_id);

-- At most one running timer per user.
CREATE UNIQUE INDEX IF NOT EXISTS uq_time_entries_running
  ON time_entries (user_id)
  WHERE started_at IS NOT NULL AND ended_at IS NULL AND minutes IS NULL;

-- ── task history / audit ────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS task_history (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id     INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  changed_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  action      TEXT    NOT NULL,
  field_name  TEXT,
  old_value   TEXT,
  new_value   TEXT,
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_task_history_task ON task_history (task_id, created_at);
CREATE INDEX IF NOT EXISTS idx_task_history_user ON task_history (changed_by, created_at);

-- Append-only by design. `prev_hash`/`record_hash` let a periodic job prove the
-- chain was not rewritten out-of-band (Phase 9 fills them in).
--
-- `user_id` is intentionally NOT a foreign key: the actor id is historical
-- evidence, and an ON DELETE SET NULL would let deleting a user rewrite audit
-- rows, defeating append-only storage. It is validated when the row is written.
CREATE TABLE IF NOT EXISTS audit_logs (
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

CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs (created_at);
CREATE INDEX IF NOT EXISTS idx_audit_logs_entity  ON audit_logs (entity_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_user    ON audit_logs (user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_audit_logs_action  ON audit_logs (action, created_at);

-- ── approvals ───────────────────────────────────────────────────────────────
-- entity_id is polymorphic (task / project / milestone / timesheet) so it is
-- deliberately not a foreign key; the service layer validates existence.
CREATE TABLE IF NOT EXISTS task_approvals (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_type   TEXT    NOT NULL
                CHECK (entity_type IN ('task','project','project_milestone','timesheet')),
  entity_id     INTEGER NOT NULL,
  requested_by  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  approver_id   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  status        TEXT    NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending','approved','rejected','cancelled')),
  request_note  TEXT,
  decision_note TEXT,
  decided_at    TEXT,
  created_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_task_approvals_open
  ON task_approvals (entity_type, entity_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_task_approvals_approver ON task_approvals (approver_id, status);
CREATE INDEX IF NOT EXISTS idx_task_approvals_entity   ON task_approvals (entity_type, entity_id);

-- ── AI recommendations ──────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS ai_recommendations (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  kind           TEXT    NOT NULL
                 CHECK (kind IN ('task_generation','priority','deadline_risk','workload','summary')),
  project_id     INTEGER REFERENCES projects(id) ON DELETE CASCADE,
  task_id        INTEGER REFERENCES tasks(id)    ON DELETE CASCADE,
  requested_by   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  model          TEXT    NOT NULL,
  prompt_version TEXT,
  input_hash     TEXT    NOT NULL,
  output_json    TEXT    NOT NULL CHECK (json_valid(output_json)),
  status         TEXT    NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending','accepted','rejected','applied')),
  reviewed_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at    TEXT,
  review_note    TEXT,
  created_at     TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_ai_recommendations_project ON ai_recommendations (project_id, created_at);
CREATE INDEX IF NOT EXISTS idx_ai_recommendations_task    ON ai_recommendations (task_id, created_at);
CREATE INDEX IF NOT EXISTS idx_ai_recommendations_status  ON ai_recommendations (status);

-- ── notification preferences ────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS notification_preferences (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel    TEXT    NOT NULL CHECK (channel IN ('in_app','email')),
  event_type TEXT    NOT NULL,
  enabled    INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  updated_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (user_id, channel, event_type)
);

-- ── notifications (rebuild) ─────────────────────────────────────────────────
DROP TABLE IF EXISTS notifications_new;

CREATE TABLE notifications_new (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  task_id     INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
  entity_type TEXT,
  entity_id   INTEGER,
  message     TEXT    NOT NULL,
  type        TEXT    NOT NULL DEFAULT 'updated'
              CHECK (type IN (
                'deadline','assigned','updated','completed','comment',
                'reassigned','deadline_changed','deadline_approaching','mention',
                'approval_request','approval_result','project_update'
              )),
  is_read     INTEGER NOT NULL DEFAULT 0 CHECK (is_read IN (0,1)),
  read_at     TEXT,
  dedupe_key  TEXT,
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

INSERT INTO notifications_new (id, user_id, task_id, message, type, is_read, created_at)
SELECT id, user_id, task_id, message, type, is_read, created_at
  FROM notifications;

UPDATE notifications_new
   SET read_at = created_at
 WHERE is_read = 1 AND read_at IS NULL;

DROP TABLE notifications;
ALTER TABLE notifications_new RENAME TO notifications;

CREATE INDEX IF NOT EXISTS idx_notif_user_read    ON notifications (user_id, is_read);
CREATE INDEX IF NOT EXISTS idx_notif_user_created ON notifications (user_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS uq_notif_dedupe
  ON notifications (dedupe_key) WHERE dedupe_key IS NOT NULL;

-- ── additive columns on existing tables ─────────────────────────────────────
-- SQLite can add nullable columns (with FKs) to a populated table; it cannot
-- add table-level constraints, which is why the rules live in 003 triggers.
ALTER TABLE teams ADD COLUMN department_id INTEGER
  REFERENCES departments(id) ON DELETE SET NULL;

ALTER TABLE teams ADD COLUMN leader_id INTEGER
  REFERENCES users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_teams_department ON teams (department_id);
CREATE INDEX IF NOT EXISTS idx_teams_leader     ON teams (leader_id);

ALTER TABLE comments ADD COLUMN parent_comment_id INTEGER
  REFERENCES comments(id) ON DELETE CASCADE;

ALTER TABLE comments ADD COLUMN edited_at TEXT;

ALTER TABLE comments ADD COLUMN deleted_at TEXT;

CREATE INDEX IF NOT EXISTS idx_comments_parent ON comments (parent_comment_id);
