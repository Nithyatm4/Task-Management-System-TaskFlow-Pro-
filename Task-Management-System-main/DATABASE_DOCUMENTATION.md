# Database Documentation

TaskFlow Pro 3.0 stores all application data in a single **SQLite** database
file accessed through Node's built-in `node:sqlite` driver. This is a deliberate
replacement for the original MySQL design: zero external database service,
simple backups and one-file portability for a single-host deployment. The full
dialect mapping and rationale are in
[`docs/DATABASE_SQLITE.md`](docs/DATABASE_SQLITE.md).

Canonical deep references:

* [`backend/database/FINAL_ER_DIAGRAM.md`](backend/database/FINAL_ER_DIAGRAM.md) — full ER diagram and FK delete-behaviour matrix
* [`backend/database/DATABASE_SCHEMA.md`](backend/database/DATABASE_SCHEMA.md) — every table, column, constraint and derivation rule
* [`backend/database/SCHEMA_DECISIONS.md`](backend/database/SCHEMA_DECISIONS.md) — design decisions and rejected alternatives
* [`backend/database/INDEXING.md`](backend/database/INDEXING.md) — indexes and query plans
* [`backend/database/SAMPLE_QUERIES.md`](backend/database/SAMPLE_QUERIES.md) — reporting/workflow SQL
* [`backend/database/DATABASE_SETUP.md`](backend/database/DATABASE_SETUP.md) — database operations
* [`backend/database/schema.sql`](backend/database/schema.sql) — generated reference schema

---

## 1. Storage configuration and conventions

| Setting | Default / behaviour |
|---|---|
| File path | `DB_FILE` (default `data/taskflow.sqlite`; relative paths resolve from project root) |
| Engine | SQLite via `node:sqlite` (Node >= 22.13; verified SQLite 3.51.2) |
| Journal mode | `WAL` (readers do not block the single writer) |
| Foreign keys | `PRAGMA foreign_keys = ON` on every connection |
| Busy timeout | `DB_BUSY_TIMEOUT_MS` (default 5000 ms) |
| Transactions | `BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK` for multi-table writes |
| Timestamps | ISO-8601 UTC text, e.g. `2026-12-22T14:30:18.606Z` |
| Dates | `YYYY-MM-DD` text |
| Booleans | Integer `0` / `1` with `CHECK` constraints |
| Query safety | Parameter binding only; user `LIKE` patterns escaped via `db.likeEscape` |

Schema changes are versioned in `backend/database/migrations/` and tracked in
`schema_migrations` (unique migration name, applied timestamp).

---

## 2. Schema overview

The current schema contains **30 tables**, **5 reporting views**, and
trigger-enforced integrity rules (including 20 named application triggers in
migrations plus SQLite-managed indexes).

### Entity-relationship diagram (core)

```mermaid
erDiagram
    USERS ||--o{ USER_SESSIONS : has
    USERS ||--o{ PASSWORD_RESET_TOKENS : has
    ROLES ||--o{ ROLE_PERMISSIONS : grants
    PERMISSIONS ||--o{ ROLE_PERMISSIONS : included
    ROLES ||--o{ USERS : assigned

    DEPARTMENTS ||--o{ USERS : contains
    DEPARTMENTS ||--o{ TEAMS : contains
    USERS ||--o{ TEAMS : leads
    TEAMS ||--o{ TEAM_MEMBERS : has
    USERS ||--o{ TEAM_MEMBERS : belongs

    USERS ||--o{ PROJECTS : manages
    PROJECTS ||--o{ PROJECT_MEMBERS : has
    USERS ||--o{ PROJECT_MEMBERS : joins
    PROJECTS ||--o{ PROJECT_MILESTONES : tracks
    USERS ||--o{ PROJECT_MILESTONES : creates

    PROJECTS ||--o{ TASKS : contains
    TASKS ||--o{ TASKS : parent_of
    USERS ||--o{ TASKS : assigned
    TASKS ||--o{ TASK_DEPENDENCIES : requires
    TASKS ||--o{ TASK_DEPENDENCIES : blocks
    TASKS ||--o{ TASK_HISTORY : records
    TASKS ||--o{ COMMENTS : has
    COMMENTS ||--o{ COMMENTS : replies
    TASKS ||--o{ ATTACHMENTS : has
    TASKS ||--o{ TASK_TAGS : tagged
    TAGS ||--o{ TASK_TAGS : labels

    TASK_TEMPLATES ||--o{ TASK_TEMPLATE_ITEMS : contains
    USERS ||--o{ TASK_TEMPLATES : owns

    USERS ||--o{ TIMESHEETS : submits
    TIMESHEETS ||--o{ TIME_ENTRIES : groups
    USERS ||--o{ TIME_ENTRIES : logs
    TASKS ||--o{ TIME_ENTRIES : attributed
    PROJECTS ||--o{ TIME_ENTRIES : attributed

    USERS ||--o{ NOTIFICATIONS : receives
    USERS ||--o{ NOTIFICATION_PREFERENCES : configures
    TASKS ||--o{ NOTIFICATIONS : about

    USERS ||--o{ TASK_APPROVALS : requests
    USERS ||--o{ TASK_APPROVALS : decides
    USERS ||--o{ AI_RECOMMENDATIONS : requests
    USERS ||--o{ AI_RECOMMENDATIONS : reviews
    PROJECTS ||--o{ AI_RECOMMENDATIONS : affects
    TASKS ||--o{ AI_RECOMMENDATIONS : affects

    USERS ||--o{ ACTIVITY_LOGS : performs
    TASKS ||--o{ ACTIVITY_LOGS : about
    USERS ||--o{ AUDIT_LOGS : historical_actor
```

`TASK_APPROVALS` and `AUDIT_LOGS` deliberately have no foreign key on the
polymorphic/historical entity identifiers:

* `task_approvals.entity_type` (`task`, `project`, `project_milestone`,
  `timesheet`) + `entity_id` are validated by the service layer.
* `audit_logs.user_id` is historical evidence without an FK so deleting a user
  cannot mutate or null out audit rows. Audit rows are append-only (UPDATE and
  DELETE triggers abort).

### Table groups

| Group | Tables | Purpose / notable rules |
|---|---|---|
| Identity & access | `users`, `roles`, `permissions`, `role_permissions`, `user_sessions`, `password_reset_tokens` | canonical six roles, permission catalogue, live JWT session rows, hashed one-time reset tokens; last-admin guard trigger |
| Organization | `departments`, `teams`, `team_members` | hierarchical departments (`parent_id`), team leaders/members; parent cycle trigger |
| Projects | `projects`, `project_members`, `project_milestones` | manager must be an active member; membership trigger guards manager removal/role; milestones completed only via approval |
| Work | `tasks`, `task_dependencies`, `task_history`, `task_templates`, `task_template_items`, `tags`, `task_tags` | seven-state lifecycle, one-level subtasks, dependency cycle/completion triggers, same-project parent triggers, assignee-membership triggers, template trees |
| Collaboration | `comments`, `attachments` | one-level replies, task-scoped files with metadata |
| Time | `timesheets`, `time_entries` | unique (user, week_start), one running timer partial unique index, draft/submitted/approved/rejected states |
| Notifications | `notifications`, `notification_preferences` | dedupe_key unique partial index, per-event in-app/email preferences |
| Governance | `audit_logs`, `task_approvals`, `activity_logs`, `ai_recommendations` | hash-chained append-only audit, unified approvals, task activity feed, pending→reviewed→applied AI recommendations |
| Infrastructure | `schema_migrations` | applied migration ledger |

### Migration history

| Migration | Purpose |
|---|---|
| `001_phase1_baseline.sql` | users, teams, tasks, attachments, comments, activity, notifications, tags |
| `002_phase2_enterprise_schema.sql` | roles/permissions, sessions, departments, projects/members, rebuilt tasks, dependencies, timesheets/entries, history, approvals, notifications rebuild, AI recommendations, preferences |
| `003_phase2_business_rules.sql` | business-rule triggers (cycles, membership, last admin, etc.) |
| `004_phase2_reporting_views.sql` | five reporting views |
| `005_phase2_audit_immutability.sql` | rebuild audit_logs without user FK and add append-only triggers |
| `006_phase3_auth.sql` | `password_reset_tokens` |
| `007_phase9_milestones.sql` | `project_milestones` |
| `008_phase10_ai.sql` | AI role grant/index updates for existing databases |

The reference seed `backend/database/seeds/001_reference_data.sql` inserts the
six roles, 53 permissions and 194 role grants. The optional demo seed creates
sample business data.

---

## 3. Key constraints and derived data

* **Role/account integrity**: `users.role` references canonical `roles.code`;
  `trg_users_keep_last_admin_update/delete` abort if the last active
  `system_admin` would be removed or deactivated.
* **Project membership**: `projects.manager_id` must reference an active user and
  triggers maintain manager membership in `project_members`; manager cannot be
  removed from the project member list.
* **Task workflow**: `tasks.status` CHECK allows `backlog`, `todo`, `inprogress`,
  `in_review`, `blocked`, `completed`, `cancelled`, `done`; service normalizes
  `done` → `completed`. `tasks.parent_task_id` must be in the same project and
  not form a cycle; parent depth is service-enforced to one level.
* **Dependencies**: `task_dependencies` unique `(task_id, depends_on_task_id)`,
  no self-dependency, cycle triggers on insert/update; completion trigger blocks
  completing a task with open mandatory dependencies unless waived.
* **Timers**: partial unique index
  `uq_time_entries_running(user_id) WHERE started_at IS NOT NULL AND ended_at IS
  NULL AND minutes IS NULL` guarantees at most one running timer per user.
* **Notifications**: `dedupe_key` unique partial index prevents duplicate
  reminder/approval notifications.
* **Audit chain**: each audit row carries `prev_hash` and `record_hash`; the
  verifier recomputes the chain and reports the first broken row if tampered.
* **AI quota/index**: `idx_ai_recommendations_requester` backs per-requester
  daily quota and history queries; kind/status CHECK constraints bound values.

### Reporting views

| View | Purpose |
|---|---|
| `v_project_progress` | project task counts and derived completion progress |
| `v_employee_workload` | per-user estimated/logged hours and workload inputs |
| `v_timesheet_summary` | weekly timesheet totals and status summary |
| `v_task_dependency_status` | dependency/waiver/completion readiness |
| `v_project_members_detail` | joined project membership with user details |

### Hot-path indexes

Examples verified by `npm run db:verify` and the performance suite:
`idx_tasks_status`, `idx_tasks_due_date`, `idx_tasks_project_status`,
`idx_tasks_assignee_status`, `idx_tasks_parent`, `idx_notif_user_read`,
`uq_notif_dedupe`, `idx_time_entries_user_date`, `idx_audit_logs_entity`,
`idx_projects_status`, `idx_projects_manager`, `idx_milestones_project`,
`idx_ai_recommendations_requester`.

---

## 4. Database lifecycle commands

```powershell
npm run env:check          # verify DB_FILE/config before migrating
npm run db:migrate         # create/upgrade schema; idempotent
npm run db:seed:reference  # permissions + role grants (idempotent)
npm run db:seed            # first administrator (requires SEED_ADMIN_PASSWORD)
npm run db:seed:demo       # optional local demo data
npm run db:verify          # tables, FKs, indexes, views, triggers, RBAC, integrity
npm run db:schema          # regenerate backend/database/schema.sql reference
```

For isolated/CI work set `DB_FILE` to a temporary path and a throwaway
`JWT_SECRET`. Tests never touch the configured development database.

---

## 5. Backup, restore and integrity

### Online backup

Do **not** copy only the `.sqlite` file while the server is writing: recent
commits may still be in `-wal`. Use the provided script, which keeps the server
online:

```bash
npm run backup
# or explicit paths:
node --disable-warning=ExperimentalWarning scripts/backup-database.js \
  --db /var/lib/taskflow/taskflow.sqlite \
  --out /var/backups/taskflow --keep 14
```

The script:

1. opens the live DB and executes `VACUUM INTO <timestamp>.sqlite.partial`;
2. opens the partial snapshot read-only and requires `PRAGMA integrity_check` = `ok`;
3. atomically renames it to `taskflow-<UTC>.sqlite`;
4. keeps the newest `BACKUP_KEEP` (default 14) matching snapshots.

It captures committed WAL data and does **not** include uploaded files; back up
`UPLOAD_DIR` separately (see [`DEPLOYMENT_GUIDE.md`](DEPLOYMENT_GUIDE.md)).

### Restore drill

1. Stop `taskflow.service` so no process holds the database.
2. Keep a copy of the current DB/WAL files for investigation.
3. Copy the chosen snapshot to `DB_FILE` and ensure the service user can read it.
4. Remove stale sibling `DB_FILE-wal` and `DB_FILE-shm` files from the replaced
   database (do not delete the snapshot itself).
5. Run `npm run db:verify`; start the service and run `npm run health:check`.
6. Verify login and a sample project/task read, then resume writes.

Test restores periodically on a separate host/directory; a backup that has not
been restored is unverified. The deployment test suite exercises the backup
script's integrity, WAL visibility and retention behavior on throwaway files.

### Integrity verification

`npm run db:verify` checks required tables, foreign keys, indexes, RBAC grants,
views, triggers, NOT NULL coverage, and `PRAGMA integrity_check`. Separately,
administrators can call `GET /api/v1/audit/verify` to validate the audit hash
chain.

---

## 6. Known database limitations

* SQLite is single-writer and intended for one application host; horizontal
  scaling requires a PostgreSQL adapter.
* The database file must be on a local filesystem, not a network share/SMB/NFS
  with unreliable locking.
* There is no point-in-time recovery beyond periodic online snapshots plus
  off-host retention.
* Schema migrations are forward-only; restore from backup to roll back.
* Uploaded files are filesystem objects outside transactional database
  consistency and are backed up separately.
