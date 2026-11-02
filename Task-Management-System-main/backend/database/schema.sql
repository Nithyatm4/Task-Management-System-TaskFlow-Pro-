-- ============================================================================
-- TaskFlow Pro - consolidated SQLite schema
-- ============================================================================
-- GENERATED FILE - do not edit by hand.
-- Regenerate with: npm run db:schema
--
-- Generated: 2026-11-01T15:46:03.983Z
-- Source of truth: backend/database/migrations/*.sql
--
-- Applying this file to an empty database produces the same schema as running
-- every migration in order. Reference data (permissions, grants) lives in
-- backend/database/seeds/ and is not part of the DDL dump.
-- ============================================================================

PRAGMA foreign_keys = ON;
-- table: activity_logs
CREATE TABLE activity_logs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL,
  task_id     INTEGER DEFAULT NULL,
  action      TEXT    NOT NULL,
  description TEXT,
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CONSTRAINT fk_actlog_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_actlog_task FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE SET NULL
);

-- table: ai_recommendations
CREATE TABLE ai_recommendations (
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

-- table: attachments
CREATE TABLE attachments (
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

-- table: audit_logs
CREATE TABLE "audit_logs" (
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

-- table: comments
CREATE TABLE comments (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id      INTEGER NOT NULL,
  user_id      INTEGER NOT NULL,
  comment_text TEXT    NOT NULL,
  created_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), parent_comment_id INTEGER
  REFERENCES comments(id) ON DELETE CASCADE, edited_at TEXT, deleted_at TEXT,
  CONSTRAINT fk_comments_task FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
  CONSTRAINT fk_comments_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- table: departments
CREATE TABLE departments (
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

-- table: notification_preferences
CREATE TABLE notification_preferences (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel    TEXT    NOT NULL CHECK (channel IN ('in_app','email')),
  event_type TEXT    NOT NULL,
  enabled    INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  updated_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (user_id, channel, event_type)
);

-- table: notifications
CREATE TABLE "notifications" (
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

-- table: permissions
CREATE TABLE permissions (
  code        TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  category    TEXT NOT NULL,
  description TEXT
);

-- table: project_members
CREATE TABLE project_members (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id   INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id      INTEGER NOT NULL REFERENCES users(id)    ON DELETE CASCADE,
  project_role TEXT    NOT NULL DEFAULT 'member'
               CHECK (project_role IN ('manager','lead','member','viewer')),
  added_by     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  joined_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CONSTRAINT uq_project_member UNIQUE (project_id, user_id)
);

-- table: projects
CREATE TABLE projects (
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

-- table: role_permissions
CREATE TABLE role_permissions (
  role_code       TEXT NOT NULL REFERENCES roles(code)       ON DELETE CASCADE ON UPDATE CASCADE,
  permission_code TEXT NOT NULL REFERENCES permissions(code) ON DELETE CASCADE ON UPDATE CASCADE,
  granted_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (role_code, permission_code)
);

-- table: roles
CREATE TABLE roles (
  code        TEXT    PRIMARY KEY,
  name        TEXT    NOT NULL,
  description TEXT,
  rank        INTEGER NOT NULL UNIQUE,
  legacy_code TEXT    UNIQUE,
  is_system   INTEGER NOT NULL DEFAULT 0 CHECK (is_system IN (0,1)),
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- table: schema_migrations
CREATE TABLE schema_migrations (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      name       TEXT    NOT NULL,
      applied_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );

-- table: tags
CREATE TABLE tags (
  id   INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT    NOT NULL COLLATE NOCASE
);

-- table: task_approvals
CREATE TABLE task_approvals (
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

-- table: task_dependencies
CREATE TABLE task_dependencies (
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

-- table: task_history
CREATE TABLE task_history (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id     INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  changed_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  action      TEXT    NOT NULL,
  field_name  TEXT,
  old_value   TEXT,
  new_value   TEXT,
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- table: task_tags
CREATE TABLE task_tags (
  task_id INTEGER NOT NULL,
  tag_id  INTEGER NOT NULL,
  PRIMARY KEY (task_id, tag_id),
  CONSTRAINT fk_tasktags_task FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
  CONSTRAINT fk_tasktags_tag  FOREIGN KEY (tag_id)  REFERENCES tags(id)  ON DELETE CASCADE
);

-- table: task_template_items
CREATE TABLE task_template_items (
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

-- table: task_templates
CREATE TABLE task_templates (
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

-- table: tasks
CREATE TABLE "tasks" (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  title               TEXT    NOT NULL COLLATE NOCASE,
  description         TEXT,
  project_id          INTEGER REFERENCES projects(id)         ON DELETE SET NULL,
  parent_task_id      INTEGER REFERENCES "tasks"(id)        ON DELETE CASCADE,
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
  recurrence_parent_id INTEGER REFERENCES "tasks"(id) ON DELETE SET NULL,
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

-- table: team_members
CREATE TABLE team_members (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id   INTEGER NOT NULL,
  user_id   INTEGER NOT NULL,
  joined_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CONSTRAINT uq_team_member UNIQUE (team_id, user_id),
  CONSTRAINT fk_tm_team FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE CASCADE,
  CONSTRAINT fk_tm_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- table: teams
CREATE TABLE teams (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT    NOT NULL COLLATE NOCASE,
  description TEXT,
  created_by  INTEGER NOT NULL,
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), department_id INTEGER
  REFERENCES departments(id) ON DELETE SET NULL, leader_id INTEGER
  REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_teams_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE
);

-- table: time_entries
CREATE TABLE time_entries (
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

-- table: timesheets
CREATE TABLE timesheets (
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

-- table: user_sessions
CREATE TABLE user_sessions (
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

-- table: users
CREATE TABLE "users" (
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
  manager_id    INTEGER REFERENCES "users"(id) ON DELETE SET NULL,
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
  updated_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), department_id INTEGER
  REFERENCES departments(id) ON DELETE SET NULL,
  CONSTRAINT ck_users_not_own_manager CHECK (manager_id IS NULL OR manager_id <> id)
);

-- index: idx_actlog_created
CREATE INDEX idx_actlog_created         ON activity_logs (created_at);

-- index: idx_actlog_task
CREATE INDEX idx_actlog_task            ON activity_logs (task_id, created_at);

-- index: idx_ai_recommendations_project
CREATE INDEX idx_ai_recommendations_project ON ai_recommendations (project_id, created_at);

-- index: idx_ai_recommendations_status
CREATE INDEX idx_ai_recommendations_status  ON ai_recommendations (status);

-- index: idx_ai_recommendations_task
CREATE INDEX idx_ai_recommendations_task    ON ai_recommendations (task_id, created_at);

-- index: idx_attachments_task
CREATE INDEX idx_attachments_task       ON attachments (task_id);

-- index: idx_audit_logs_action
CREATE INDEX idx_audit_logs_action  ON audit_logs (action, created_at);

-- index: idx_audit_logs_created
CREATE INDEX idx_audit_logs_created ON audit_logs (created_at);

-- index: idx_audit_logs_entity
CREATE INDEX idx_audit_logs_entity  ON audit_logs (entity_type, entity_id);

-- index: idx_audit_logs_user
CREATE INDEX idx_audit_logs_user    ON audit_logs (user_id, created_at);

-- index: idx_comments_parent
CREATE INDEX idx_comments_parent ON comments (parent_comment_id);

-- index: idx_comments_task
CREATE INDEX idx_comments_task          ON comments (task_id, created_at);

-- index: idx_departments_manager
CREATE INDEX idx_departments_manager ON departments (manager_id);

-- index: idx_departments_parent
CREATE INDEX idx_departments_parent  ON departments (parent_id);

-- index: idx_notif_user_created
CREATE INDEX idx_notif_user_created ON notifications (user_id, created_at);

-- index: idx_notif_user_read
CREATE INDEX idx_notif_user_read    ON notifications (user_id, is_read);

-- index: idx_project_members_role
CREATE INDEX idx_project_members_role ON project_members (project_id, project_role);

-- index: idx_project_members_user
CREATE INDEX idx_project_members_user ON project_members (user_id);

-- index: idx_projects_dates
CREATE INDEX idx_projects_dates      ON projects (start_date, end_date);

-- index: idx_projects_department
CREATE INDEX idx_projects_department ON projects (department_id);

-- index: idx_projects_manager
CREATE INDEX idx_projects_manager    ON projects (manager_id);

-- index: idx_projects_status
CREATE INDEX idx_projects_status     ON projects (status);

-- index: idx_role_permissions_permission
CREATE INDEX idx_role_permissions_permission
  ON role_permissions (permission_code);

-- index: idx_task_approvals_approver
CREATE INDEX idx_task_approvals_approver ON task_approvals (approver_id, status);

-- index: idx_task_approvals_entity
CREATE INDEX idx_task_approvals_entity   ON task_approvals (entity_type, entity_id);

-- index: idx_task_dependencies_dep
CREATE INDEX idx_task_dependencies_dep ON task_dependencies (depends_on_task_id);

-- index: idx_task_history_task
CREATE INDEX idx_task_history_task ON task_history (task_id, created_at);

-- index: idx_task_history_user
CREATE INDEX idx_task_history_user ON task_history (changed_by, created_at);

-- index: idx_task_tags_tag
CREATE INDEX idx_task_tags_tag          ON task_tags (tag_id);

-- index: idx_tasks_assignee_status
CREATE INDEX idx_tasks_assignee_status  ON tasks (assigned_to, status);

-- index: idx_tasks_completed_at
CREATE INDEX idx_tasks_completed_at     ON tasks (completed_at);

-- index: idx_tasks_creator
CREATE INDEX idx_tasks_creator          ON tasks (created_by);

-- index: idx_tasks_due_date
CREATE INDEX idx_tasks_due_date         ON tasks (due_date);

-- index: idx_tasks_open_due
CREATE INDEX idx_tasks_open_due
  ON tasks (due_date, status) WHERE due_date IS NOT NULL;

-- index: idx_tasks_parent
CREATE INDEX idx_tasks_parent           ON tasks (parent_task_id);

-- index: idx_tasks_project_status
CREATE INDEX idx_tasks_project_status   ON tasks (project_id, status);

-- index: idx_tasks_start_date
CREATE INDEX idx_tasks_start_date       ON tasks (start_date);

-- index: idx_tasks_status
CREATE INDEX idx_tasks_status           ON tasks (status);

-- index: idx_tasks_team
CREATE INDEX idx_tasks_team             ON tasks (team_id);

-- index: idx_teams_department
CREATE INDEX idx_teams_department ON teams (department_id);

-- index: idx_teams_leader
CREATE INDEX idx_teams_leader     ON teams (leader_id);

-- index: idx_template_items_parent
CREATE INDEX idx_template_items_parent   ON task_template_items (parent_item_id);

-- index: idx_template_items_template
CREATE INDEX idx_template_items_template ON task_template_items (template_id, position);

-- index: idx_time_entries_project
CREATE INDEX idx_time_entries_project   ON time_entries (project_id, entry_date);

-- index: idx_time_entries_sheet
CREATE INDEX idx_time_entries_sheet     ON time_entries (timesheet_id);

-- index: idx_time_entries_task
CREATE INDEX idx_time_entries_task      ON time_entries (task_id, entry_date);

-- index: idx_time_entries_user_date
CREATE INDEX idx_time_entries_user_date ON time_entries (user_id, entry_date);

-- index: idx_timesheets_status
CREATE INDEX idx_timesheets_status ON timesheets (status, week_start);

-- index: idx_tm_user
CREATE INDEX idx_tm_user                ON team_members (user_id);

-- index: idx_user_sessions_expires
CREATE INDEX idx_user_sessions_expires ON user_sessions (expires_at);

-- index: idx_user_sessions_user
CREATE INDEX idx_user_sessions_user    ON user_sessions (user_id, expires_at);

-- index: idx_users_department
CREATE INDEX idx_users_department ON users (department_id);

-- index: idx_users_manager
CREATE INDEX idx_users_manager      ON users (manager_id);

-- index: idx_users_role_active
CREATE INDEX idx_users_role_active ON users (role, is_active);

-- index: uq_departments_code
CREATE UNIQUE INDEX uq_departments_code
  ON departments (code COLLATE NOCASE) WHERE code IS NOT NULL;

-- index: uq_departments_name
CREATE UNIQUE INDEX uq_departments_name ON departments (name COLLATE NOCASE);

-- index: uq_notif_dedupe
CREATE UNIQUE INDEX uq_notif_dedupe
  ON notifications (dedupe_key) WHERE dedupe_key IS NOT NULL;

-- index: uq_projects_code
CREATE UNIQUE INDEX uq_projects_code
  ON projects (code COLLATE NOCASE) WHERE code IS NOT NULL;

-- index: uq_projects_name
CREATE UNIQUE INDEX uq_projects_name ON projects (name COLLATE NOCASE);

-- index: uq_schema_migrations_name
CREATE UNIQUE INDEX uq_schema_migrations_name ON schema_migrations (name);

-- index: uq_tags_name
CREATE UNIQUE INDEX uq_tags_name ON tags (name COLLATE NOCASE);

-- index: uq_task_approvals_open
CREATE UNIQUE INDEX uq_task_approvals_open
  ON task_approvals (entity_type, entity_id) WHERE status = 'pending';

-- index: uq_task_templates_name
CREATE UNIQUE INDEX uq_task_templates_name ON task_templates (name COLLATE NOCASE);

-- index: uq_teams_name
CREATE UNIQUE INDEX uq_teams_name ON teams (name COLLATE NOCASE);

-- index: uq_time_entries_running
CREATE UNIQUE INDEX uq_time_entries_running
  ON time_entries (user_id)
  WHERE started_at IS NOT NULL AND ended_at IS NULL AND minutes IS NULL;

-- index: uq_users_email
CREATE UNIQUE INDEX uq_users_email ON users (email COLLATE NOCASE);

-- index: uq_users_employee_code
CREATE UNIQUE INDEX uq_users_employee_code
  ON users (employee_code COLLATE NOCASE) WHERE employee_code IS NOT NULL;

-- view: v_employee_workload
CREATE VIEW v_employee_workload AS
SELECT
  u.id                                                        AS user_id,
  u.name                                                      AS user_name,
  u.role,
  u.department_id,
  u.capacity_hours_per_week,
  COUNT(t.id)                                                 AS open_tasks,
  COALESCE(SUM(t.estimated_hours), 0)                         AS estimated_hours,
  SUM(CASE WHEN t.due_date IS NOT NULL AND t.due_date < date('now')
           THEN 1 ELSE 0 END)                                 AS overdue_tasks,
  SUM(CASE WHEN t.priority IN ('high','critical')
           THEN 1 ELSE 0 END)                                 AS high_priority_tasks
FROM users u
LEFT JOIN tasks t
  ON t.assigned_to = u.id
 AND t.status NOT IN ('completed','done','cancelled')
 AND t.archived_at IS NULL
WHERE u.is_active = 1
GROUP BY u.id;

-- view: v_project_members_detail
CREATE VIEW v_project_members_detail AS
SELECT
  pm.id,
  pm.project_id,
  p.name                                                      AS project_name,
  pm.user_id,
  u.name                                                      AS user_name,
  u.email,
  u.role                                                      AS system_role,
  pm.project_role,
  u.is_active,
  pm.joined_at
FROM project_members pm
JOIN projects p ON p.id = pm.project_id
JOIN users u    ON u.id = pm.user_id;

-- view: v_project_progress
CREATE VIEW v_project_progress AS
SELECT
  p.id                                                        AS project_id,
  p.name                                                      AS project_name,
  p.status                                                    AS project_status,
  COUNT(t.id)                                                 AS total_tasks,
  SUM(CASE WHEN t.status IN ('completed','done') THEN 1 ELSE 0 END)    AS completed_tasks,
  SUM(CASE WHEN t.status NOT IN ('completed','done','cancelled','backlog')
           THEN 1 ELSE 0 END)                                 AS active_tasks,
  SUM(CASE WHEN t.status = 'blocked' THEN 1 ELSE 0 END)       AS blocked_tasks,
  SUM(CASE WHEN t.status NOT IN ('completed','done','cancelled')
             AND t.due_date IS NOT NULL
             AND t.due_date < date('now') THEN 1 ELSE 0 END)  AS overdue_tasks,
  COALESCE(SUM(t.estimated_hours), 0)                         AS estimated_hours,
  COALESCE(ROUND(
    100.0 * SUM(CASE WHEN t.status IN ('completed','done') THEN 1 ELSE 0 END)
          / NULLIF(SUM(CASE WHEN t.status <> 'cancelled' THEN 1 ELSE 0 END), 0)
  , 2), 0)                                                    AS progress_percent
FROM projects p
LEFT JOIN tasks t
  ON t.project_id = p.id
 AND t.archived_at IS NULL
 AND NOT EXISTS (SELECT 1 FROM tasks child WHERE child.parent_task_id = t.id)
GROUP BY p.id;

-- view: v_task_dependency_status
CREATE VIEW v_task_dependency_status AS
SELECT
  d.id,
  d.task_id,
  d.depends_on_task_id,
  d.dependency_type,
  d.is_mandatory,
  d.waived_at,
  dep.title                                                   AS prerequisite_title,
  dep.status                                                  AS prerequisite_status,
  CASE WHEN dep.status IN ('completed','done','cancelled') THEN 0 ELSE 1 END
                                                              AS is_blocking
FROM task_dependencies d
JOIN tasks dep ON dep.id = d.depends_on_task_id;

-- view: v_timesheet_summary
CREATE VIEW v_timesheet_summary AS
SELECT
  ts.id,
  ts.user_id,
  u.name                                                      AS user_name,
  ts.week_start,
  ts.week_end,
  ts.status,
  COUNT(te.id)                                                AS entry_count,
  COALESCE(SUM(te.minutes), 0)                                AS total_minutes,
  ROUND(COALESCE(SUM(te.minutes), 0) / 60.0, 2)               AS total_hours
FROM timesheets ts
JOIN users u            ON u.id = ts.user_id
LEFT JOIN time_entries te ON te.timesheet_id = ts.id
GROUP BY ts.id;

-- trigger: trg_audit_logs_no_delete
CREATE TRIGGER trg_audit_logs_no_delete
BEFORE DELETE ON audit_logs
BEGIN
  SELECT RAISE(ABORT, 'audit_logs is append-only');
END;

-- trigger: trg_audit_logs_no_update
CREATE TRIGGER trg_audit_logs_no_update
BEFORE UPDATE ON audit_logs
BEGIN
  SELECT RAISE(ABORT, 'audit_logs is append-only');
END;

-- trigger: trg_departments_parent_no_cycle
CREATE TRIGGER trg_departments_parent_no_cycle
BEFORE UPDATE OF parent_id ON departments
WHEN NEW.parent_id IS NOT NULL AND EXISTS (
  WITH RECURSIVE ancestors(id, parent) AS (
    SELECT id, parent_id FROM departments WHERE id = NEW.parent_id
    UNION ALL
     SELECT d.id, d.parent_id
       FROM departments d
       JOIN ancestors a ON d.id = a.parent
      WHERE a.parent IS NOT NULL
  )
  SELECT 1 FROM ancestors WHERE id = NEW.id OR parent = NEW.id
)
BEGIN
  SELECT RAISE(ABORT, 'circular department hierarchy');
END;

-- trigger: trg_project_members_active_user
CREATE TRIGGER trg_project_members_active_user
BEFORE INSERT ON project_members
WHEN NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.user_id AND is_active = 1)
BEGIN
  SELECT RAISE(ABORT, 'project member must be an active user');
END;

-- trigger: trg_project_members_keep_manager_delete
CREATE TRIGGER trg_project_members_keep_manager_delete
BEFORE DELETE ON project_members
WHEN EXISTS (
  SELECT 1 FROM projects p
   WHERE p.id = OLD.project_id AND p.manager_id = OLD.user_id
)
BEGIN
  SELECT RAISE(ABORT, 'the project manager cannot be removed from the project');
END;

-- trigger: trg_project_members_keep_manager_role
CREATE TRIGGER trg_project_members_keep_manager_role
BEFORE UPDATE OF project_role ON project_members
WHEN OLD.project_role = 'manager'
 AND NEW.project_role <> 'manager'
 AND EXISTS (
   SELECT 1 FROM projects p
    WHERE p.id = OLD.project_id AND p.manager_id = OLD.user_id
 )
BEGIN
  SELECT RAISE(ABORT, 'the project manager role cannot be downgraded');
END;

-- trigger: trg_projects_manager_active_insert
CREATE TRIGGER trg_projects_manager_active_insert
BEFORE INSERT ON projects
WHEN NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.manager_id AND is_active = 1)
BEGIN
  SELECT RAISE(ABORT, 'project manager must be an active user');
END;

-- trigger: trg_projects_manager_active_update
CREATE TRIGGER trg_projects_manager_active_update
BEFORE UPDATE OF manager_id ON projects
WHEN NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.manager_id AND is_active = 1)
BEGIN
  SELECT RAISE(ABORT, 'project manager must be an active user');
END;

-- trigger: trg_projects_manager_membership_insert
CREATE TRIGGER trg_projects_manager_membership_insert
AFTER INSERT ON projects
BEGIN
  INSERT OR IGNORE INTO project_members (project_id, user_id, project_role, added_by)
  VALUES (NEW.id, NEW.manager_id, 'manager', NEW.created_by);
END;

-- trigger: trg_projects_manager_membership_update
CREATE TRIGGER trg_projects_manager_membership_update
AFTER UPDATE OF manager_id ON projects
WHEN OLD.manager_id <> NEW.manager_id
BEGIN
  INSERT OR IGNORE INTO project_members (project_id, user_id, project_role, added_by)
  VALUES (NEW.id, NEW.manager_id, 'manager', NEW.created_by);

  UPDATE project_members
     SET project_role = 'member'
   WHERE project_id = NEW.id
     AND user_id = OLD.manager_id
     AND project_role = 'manager';
END;

-- trigger: trg_task_dependencies_no_cycle_insert
CREATE TRIGGER trg_task_dependencies_no_cycle_insert
BEFORE INSERT ON task_dependencies
WHEN EXISTS (
  WITH RECURSIVE reach(id) AS (
    SELECT depends_on_task_id
      FROM task_dependencies
     WHERE task_id = NEW.depends_on_task_id
    UNION
    SELECT d.depends_on_task_id
      FROM task_dependencies d
      JOIN reach r ON d.task_id = r.id
  )
  SELECT 1 FROM reach WHERE id = NEW.task_id
)
BEGIN
  SELECT RAISE(ABORT, 'circular task dependency');
END;

-- trigger: trg_task_dependencies_no_cycle_update
CREATE TRIGGER trg_task_dependencies_no_cycle_update
BEFORE UPDATE OF task_id, depends_on_task_id ON task_dependencies
WHEN EXISTS (
  WITH RECURSIVE reach(id) AS (
    SELECT depends_on_task_id
      FROM task_dependencies
     WHERE task_id = NEW.depends_on_task_id AND id <> OLD.id
    UNION
    SELECT d.depends_on_task_id
      FROM task_dependencies d
      JOIN reach r ON d.task_id = r.id
     WHERE d.id <> OLD.id
  )
  SELECT 1 FROM reach WHERE id = NEW.task_id
)
BEGIN
  SELECT RAISE(ABORT, 'circular task dependency');
END;

-- trigger: trg_tasks_assignee_is_member_insert
CREATE TRIGGER trg_tasks_assignee_is_member_insert
BEFORE INSERT ON tasks
WHEN NEW.project_id IS NOT NULL AND NEW.assigned_to IS NOT NULL
 AND NOT EXISTS (
   SELECT 1 FROM project_members pm
    WHERE pm.project_id = NEW.project_id AND pm.user_id = NEW.assigned_to
 )
BEGIN
  SELECT RAISE(ABORT, 'assignee is not a member of the project');
END;

-- trigger: trg_tasks_assignee_is_member_update
CREATE TRIGGER trg_tasks_assignee_is_member_update
BEFORE UPDATE OF project_id, assigned_to ON tasks
WHEN NEW.project_id IS NOT NULL AND NEW.assigned_to IS NOT NULL
 AND NOT EXISTS (
   SELECT 1 FROM project_members pm
    WHERE pm.project_id = NEW.project_id AND pm.user_id = NEW.assigned_to
 )
BEGIN
  SELECT RAISE(ABORT, 'assignee is not a member of the project');
END;

-- trigger: trg_tasks_completion_requires_dependencies
CREATE TRIGGER trg_tasks_completion_requires_dependencies
BEFORE UPDATE OF status ON tasks
WHEN NEW.status IN ('completed','done')
 AND OLD.status NOT IN ('completed','done')
 AND EXISTS (
   SELECT 1
     FROM task_dependencies d
     JOIN tasks dep ON dep.id = d.depends_on_task_id
    WHERE d.task_id = NEW.id
      AND d.is_mandatory = 1
      AND d.waived_at IS NULL
      AND dep.status NOT IN ('completed','done','cancelled')
 )
BEGIN
  SELECT RAISE(ABORT, 'task has unfinished dependencies');
END;

-- trigger: trg_tasks_parent_no_cycle
CREATE TRIGGER trg_tasks_parent_no_cycle
BEFORE UPDATE OF parent_task_id ON tasks
WHEN NEW.parent_task_id IS NOT NULL AND EXISTS (
  WITH RECURSIVE ancestors(id, parent) AS (
    SELECT id, parent_task_id FROM tasks WHERE id = NEW.parent_task_id
    UNION ALL
    SELECT t.id, t.parent_task_id
      FROM tasks t
      JOIN ancestors a ON t.id = a.parent
     WHERE a.parent IS NOT NULL
  )
  SELECT 1 FROM ancestors WHERE id = NEW.id OR parent = NEW.id
)
BEGIN
  SELECT RAISE(ABORT, 'circular task hierarchy');
END;

-- trigger: trg_tasks_parent_same_project_insert
CREATE TRIGGER trg_tasks_parent_same_project_insert
BEFORE INSERT ON tasks
WHEN NEW.parent_task_id IS NOT NULL
 AND IFNULL((SELECT project_id FROM tasks WHERE id = NEW.parent_task_id), -1)
     <> IFNULL(NEW.project_id, -1)
BEGIN
  SELECT RAISE(ABORT, 'subtask must belong to the same project as its parent');
END;

-- trigger: trg_tasks_parent_same_project_update
CREATE TRIGGER trg_tasks_parent_same_project_update
BEFORE UPDATE OF parent_task_id, project_id ON tasks
WHEN NEW.parent_task_id IS NOT NULL
 AND IFNULL((SELECT project_id FROM tasks WHERE id = NEW.parent_task_id), -1)
     <> IFNULL(NEW.project_id, -1)
BEGIN
  SELECT RAISE(ABORT, 'subtask must belong to the same project as its parent');
END;

-- trigger: trg_users_keep_last_admin_delete
CREATE TRIGGER trg_users_keep_last_admin_delete
BEFORE DELETE ON users
WHEN OLD.role IN ('admin','system_admin')
 AND OLD.is_active = 1
 AND NOT EXISTS (
   SELECT 1 FROM users
    WHERE id <> OLD.id
      AND role IN ('admin','system_admin')
      AND is_active = 1
 )
BEGIN
  SELECT RAISE(ABORT, 'cannot remove the last active administrator');
END;

-- trigger: trg_users_keep_last_admin_update
CREATE TRIGGER trg_users_keep_last_admin_update
BEFORE UPDATE OF role, is_active ON users
WHEN OLD.role IN ('admin','system_admin')
 AND OLD.is_active = 1
 AND NOT (NEW.role IN ('admin','system_admin') AND NEW.is_active = 1)
 AND NOT EXISTS (
   SELECT 1 FROM users
    WHERE id <> OLD.id
      AND role IN ('admin','system_admin')
      AND is_active = 1
 )
BEGIN
  SELECT RAISE(ABORT, 'cannot remove the last active administrator');
END;
