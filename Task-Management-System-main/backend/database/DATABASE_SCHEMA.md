# TaskFlow Pro — Database Schema (Phase 2)

Engine: **SQLite 3.51.2** through Node's built-in `node:sqlite` (no server, no
credentials). Source of truth: `backend/database/migrations/*.sql`. A generated
consolidated DDL dump lives in `backend/database/schema.sql`.

- 28 tables, 5 views, 20 triggers, 59 foreign keys, 67 explicit indexes.
- Normalised to 3NF; derived values are views (see §8).
- All timestamps are ISO-8601 UTC text (`strftime('%Y-%m-%dT%H:%M:%fZ','now')`).
- Booleans are `INTEGER` with `CHECK (col IN (0,1))`.
- Calendar dates are `TEXT` in `YYYY-MM-DD` form, the same representation the
  original MySQL `DATE` columns produced after JSON serialisation.
- Text columns that are compared case-insensitively (`email`, names, task
  titles, tags, project/department codes) use `COLLATE NOCASE`, preserving the
  MySQL `utf8mb4_unicode_ci` behaviour.

---

## 1. Table catalogue

| # | Table | Domain | Purpose |
|---|---|---|---|
| 1 | `users` | identity | Accounts, roles, reporting lines, capacity |
| 2 | `roles` | identity | The six enterprise roles + legacy alias mapping |
| 3 | `permissions` | identity | Permission catalogue |
| 4 | `role_permissions` | identity | Role → permission grants |
| 5 | `user_sessions` | identity | Revocable JWT sessions (`jti` only) |
| 6 | `departments` | organisation | Department hierarchy and managers |
| 7 | `teams` | organisation | Teams, department, leader |
| 8 | `team_members` | organisation | Team membership |
| 9 | `projects` | delivery | Projects, manager, dates, status |
| 10 | `project_members` | delivery | Project membership and project role |
| 11 | `tasks` | delivery | Tasks **and subtasks**, lifecycle, estimates |
| 12 | `task_dependencies` | delivery | Finish-to-start edges, mandatory flag, waiver |
| 13 | `tags` | delivery | Tag catalogue |
| 14 | `task_tags` | delivery | Task ↔ tag link |
| 15 | `task_templates` | delivery | Reusable task templates |
| 16 | `task_template_items` | delivery | Template task lines |
| 17 | `comments` | collaboration | Task comments and threaded replies |
| 18 | `attachments` | collaboration | Uploaded files |
| 19 | `timesheets` | work measurement | Weekly timesheet header |
| 20 | `time_entries` | work measurement | Manual entries and running timers |
| 21 | `notifications` | collaboration | In-app inbox, deduplicated |
| 22 | `notification_preferences` | collaboration | Per-user channel/event opt-in |
| 23 | `task_history` | governance | Per-field task timeline |
| 24 | `audit_logs` | governance | Append-only system audit |
| 25 | `task_approvals` | governance | Approval workflow (polymorphic) |
| 26 | `ai_recommendations` | governance | AI output + human review state |
| 27 | `activity_logs` | legacy | Phase 1 activity feed (kept for the UI) |
| 28 | `schema_migrations` | bookkeeping | Applied migration ledger |

---

## 2. Identity and access

### `users`

| Column | Type | Constraints |
|---|---|---|
| `id` | INTEGER | PK, AUTOINCREMENT |
| `name` | TEXT | NOT NULL, NOCASE |
| `email` | TEXT | NOT NULL, NOCASE, unique index |
| `password_hash` | TEXT | NOT NULL, bcrypt (`$2a$`/`$2b$`) |
| `role` | TEXT | NOT NULL, CHECK (8 values, see §9) |
| `manager_id` | INTEGER | FK → `users.id` SET NULL; not self |
| `department_id` | INTEGER | FK → `departments.id` SET NULL |
| `employee_code` | TEXT | unique where not NULL |
| `job_title`, `phone` | TEXT | nullable |
| `hire_date` | TEXT | `YYYY-MM-DD` |
| `timezone` | TEXT | NOT NULL, default `UTC` |
| `capacity_hours_per_week` | REAL | NOT NULL, default 40, `0 < x <= 168` |
| `avatar` | TEXT | nullable |
| `is_active` | INTEGER | NOT NULL, `IN (0,1)` |
| `must_change_password` | INTEGER | NOT NULL, `IN (0,1)` |
| `last_login_at` | TEXT | nullable |
| `created_at`, `updated_at` | TEXT | NOT NULL, ISO |

Indexes: `uq_users_email`, `uq_users_employee_code`, `idx_users_role_active`,
`idx_users_manager`, `idx_users_department`.

`users.role` is a controlled vocabulary enforced by CHECK, not a foreign key to
`roles.code`. Reason: the running Phase 1 API still writes the legacy codes
`admin` / `task_manager`, and a text FK would require both vocabularies to exist
as rows. The mapping between the two vocabularies lives in `roles.legacy_code`,
so there is one authoritative mapping, not duplicated application logic.

### `roles`, `permissions`, `role_permissions`

```text
roles(code PK, name, description, rank UNIQUE, legacy_code UNIQUE, is_system)
permissions(code PK, name, category, description)
role_permissions(role_code FK, permission_code FK, granted_at, PK(role_code, permission_code))
```

Six roles, ordered by `rank` (1 = highest):

| rank | code | legacy_code |
|---|---|---|
| 1 | `system_admin` | `admin` |
| 2 | `organization_manager` | — |
| 3 | `project_manager` | `task_manager` |
| 4 | `team_leader` | — |
| 5 | `employee` | — |
| 6 | `viewer` | `viewer` |

`role_permissions` is seeded by `seeds/001_reference_data.sql` (53 permissions,
193 grants). `system_admin` receives the `*` wildcard.

### `user_sessions`

Stores the JWT id (`jti`) — never the signed token and never a password.

Columns: `id`, `user_id` (FK CASCADE), `token_id` (UNIQUE), `user_agent`,
`ip_address`, `created_at`, `last_used_at`, `expires_at` (NOT NULL),
`revoked_at`, `revoked_reason`.

Indexes: `(user_id, expires_at)`, `(expires_at)`.

---

## 3. Organisation

### `departments`

Columns: `id`, `name` (NOT NULL, NOCASE, unique), `code` (unique where not NULL),
`description`, `manager_id` (FK users SET NULL), `parent_id` (FK departments SET
NULL, not self), `is_active`, timestamps.

Hierarchy cycle prevention: `trg_departments_parent_no_cycle`.

### `teams`

Phase 1 columns plus `department_id` (FK SET NULL) and `leader_id` (FK SET NULL).
Name is unique case-insensitively. `created_by` remains NOT NULL.

### `team_members`

`UNIQUE (team_id, user_id)`; both FKs CASCADE. `joined_at` defaults to now.

---

## 4. Projects

### `projects`

| Column | Notes |
|---|---|
| `manager_id` | NOT NULL, FK users **RESTRICT** — a project cannot lose its manager by deleting the user |
| `department_id` | FK SET NULL |
| `status` | `planning`, `active`, `on_hold`, `completed`, `archived`, `cancelled` |
| `priority` | `low`, `medium`, `high`, `critical` |
| `start_date`, `end_date` | `CHECK (end_date IS NULL OR start_date IS NULL OR end_date >= start_date)` |
| `archived_at` | soft retirement; projects are archived, not deleted |
| `created_by` | FK users SET NULL |

Business rules implemented in triggers:

- manager must exist and be **active** (`trg_projects_manager_active_*`);
- the manager is inserted into `project_members` with role `manager` on create
  and on manager change (`trg_projects_manager_membership_*`);
- the manager cannot be removed from membership or downgraded
  (`trg_project_members_keep_manager_*`).

### `project_members`

`UNIQUE (project_id, user_id)` prevents duplicate membership.
`project_role IN ('manager','lead','member','viewer')`.
Only active users may be added (`trg_project_members_active_user`).

---

## 5. Tasks and dependencies

### `tasks`

A subtask is a `tasks` row with `parent_task_id` set. There is no separate
`subtasks` table (see `SCHEMA_DECISIONS.md` §2).

| Column | Notes |
|---|---|
| `project_id` | FK projects SET NULL |
| `parent_task_id` | FK tasks CASCADE, not self |
| `status` | `backlog`, `todo`, `inprogress`, `in_review`, `blocked`, `completed`, `cancelled` + legacy `done` |
| `priority` | `low`, `medium`, `high`, `critical` |
| `start_date`, `due_date` | `CHECK (due_date >= start_date)` when both present |
| `estimated_hours` | REAL, `>= 0` |
| `created_by` | FK users SET NULL |
| `assigned_to` | FK users SET NULL; must be a project member when `project_id` is set |
| `team_id` | FK teams SET NULL |
| `template_id` | FK task_templates SET NULL |
| `recurrence_rule` | iCalendar RRULE text (Phase 5 consumes it) |
| `recurrence_parent_id` | FK tasks SET NULL |
| `completed_at`, `archived_at` | lifecycle timestamps |
| `tags` | legacy comma list; normalised form is `task_tags` |

Indexes: `status`, `due_date`, `(assigned_to, status)`, `team_id`,
`created_by`, `(project_id, status)`, `parent_task_id`, `start_date`,
`completed_at`, and a partial `(due_date, status) WHERE due_date IS NOT NULL`
for overdue scans.

Rules:

- assignment must be a project member (`trg_tasks_assignee_is_member_*`);
- parent/child cycles rejected (`trg_tasks_parent_no_cycle`);
- a subtask must share its parent's project
  (`trg_tasks_parent_same_project_*`);
- a task cannot be completed while a mandatory, unwaived dependency is open
  (`trg_tasks_completion_requires_dependencies`).

### `task_dependencies`

`UNIQUE (task_id, depends_on_task_id)`, `CHECK (task_id <> depends_on_task_id)`.
Only `finish_to_start` is implemented now; the `dependency_type` column leaves
room for the others without a schema change.

Cycle prevention uses a recursive CTE inside a trigger: the proposed edge is
rejected if the prerequisite can already reach the dependent task.

A completion override is recorded on the edge (`waived_by`, `waived_at`,
`waiver_reason`) — the required "authorised override" from Phase 5.

### `tags` / `task_tags`

`tags.name` is unique case-insensitively; `task_tags` is a pure link table with
CASCADE on both sides.

### `task_templates` / `task_template_items`

Normalised instead of a JSON blob. A template has ordered items with an optional
`parent_item_id` (template subtasks), `offset_days` relative to the project
start, and default priority/estimate.

---

## 6. Collaboration

### `comments`

Phase 1 columns plus:

- `parent_comment_id` (FK comments CASCADE) — threaded replies;
- `edited_at`, `deleted_at` — edit/soft-delete markers.

Index: `(task_id, created_at)`, `(parent_comment_id)`.

### `attachments`

Unchanged from Phase 1: `task_id` and `uploaded_by` CASCADE, file metadata
columns, `file_size >= 0`.

### `notifications`

Rebuilt to support the Phase 7 event vocabulary:

- `type IN ('deadline','assigned','updated','completed','comment',
  'reassigned','deadline_changed','deadline_approaching','mention',
  'approval_request','approval_result','project_update')`;
- `entity_type` / `entity_id` for non-task events;
- `read_at` in addition to the legacy `is_read` flag;
- `dedupe_key` with a partial unique index — this is how the deadline job and
  the e-mail queue avoid duplicate sends.

Indexes: `(user_id, is_read)`, `(user_id, created_at)`, unique `dedupe_key`.

### `notification_preferences`

Primary key `(user_id, channel, event_type)`, `channel IN ('in_app','email')`,
`enabled IN (0,1)`. Absence of a row means "use the default" (enabled), so the
table only stores deviations.

---

## 7. Work measurement

### `timesheets`

`UNIQUE (user_id, week_start)` — one sheet per person per week.
`CHECK (week_end >= week_start)`.
`status IN ('draft','submitted','approved','rejected')`.
`reviewed_by` / `reviewed_at` / `review_comment` record the decision.

### `time_entries`

Supports both manual entries and live timers in one table:

| Mode | `started_at` | `ended_at` | `minutes` |
|---|---|---|---|
| manual | NULL | NULL | required |
| running | set | NULL | NULL |
| completed timer | set | set | NULL or computed |

Constraints:

- `minutes IS NULL OR minutes >= 0`;
- `ended_at IS NULL OR started_at IS NULL OR ended_at >= started_at`;
- `minutes IS NOT NULL OR started_at IS NOT NULL`;
- `ended_at IS NULL OR started_at IS NOT NULL`;
- partial unique index `(user_id) WHERE started_at IS NOT NULL AND ended_at IS
  NULL AND minutes IS NULL` — **at most one running timer per user**.

`status IN ('draft','submitted','approved','rejected')`, with `approved_by` /
`approved_at` for the audit trail. Submission and approval are separate from the
timesheet header so a rejected entry keeps its history.

---

## 8. Derived data (views)

Stored percentages drift; these are always correct.

### `v_project_progress`

```text
progress_percent = completed_leaf_tasks / (non-cancelled leaf_tasks) * 100
```

- only **leaf** tasks are counted (`NOT EXISTS child`), so a parent with
  subtasks is never double-counted;
- `archived_at IS NOT NULL` and `cancelled` are excluded;
- `done` is treated as `completed` for legacy rows;
- also exposes `total_tasks`, `completed_tasks`, `active_tasks`,
  `blocked_tasks`, `overdue_tasks`, `estimated_hours`.

### `v_employee_workload`

Per active user: `open_tasks`, `estimated_hours`, `overdue_tasks`,
`high_priority_tasks`, `capacity_hours_per_week`. Open means not
`completed`/`done`/`cancelled` and not archived.

### `v_timesheet_summary`

Per timesheet: `entry_count`, `total_minutes`, `total_hours`.

### `v_task_dependency_status`

Joins each edge to its prerequisite and exposes `is_blocking` (1 when the
prerequisite is not completed/cancelled and the edge is mandatory and unwaived).

### `v_project_members_detail`

Project membership joined to user, system role and project role — the natural
read model for the members page and for authorisation checks.

---

## 9. Vocabularies

### Roles (8 accepted values = 6 enterprise + 2 legacy aliases)

`system_admin`, `organization_manager`, `project_manager`, `team_leader`,
`employee`, `viewer`, `admin`*, `task_manager`*.

`*` legacy Phase 1 values. Phase 3 migrates stored rows to the enterprise codes
and the aliases can then be removed with one rebuild. Until then both work, which
is why the current UI keeps functioning.

### Task status (8 accepted values = 7 lifecycle + 1 legacy alias)

`backlog`, `todo`, `inprogress`, `in_review`, `blocked`, `completed`,
`cancelled`, `done`*.

Phase 5 migrates `done` → `completed` and switches validation to the full set.

### Priority

`low`, `medium`, `high`, `critical`.

### Approval status

`pending`, `approved`, `rejected`, `cancelled`.
At most one **pending** approval per `(entity_type, entity_id)` (partial unique
index), so resubmission requires deciding or cancelling the previous request.

### AI recommendation status

`pending`, `accepted`, `rejected`, `applied`. AI never writes business tables
directly; a human moves the recommendation to `accepted`/`applied`.

---

## 10. Business rules enforced by the database

| Trigger | Rule |
|---|---|
| `trg_audit_logs_no_update` / `_no_delete` | Audit rows are append-only |
| `trg_task_dependencies_no_cycle_insert` / `_update` | No circular dependencies |
| `trg_tasks_completion_requires_dependencies` | No completion with open mandatory dependencies unless waived |
| `trg_tasks_parent_no_cycle` | No circular task hierarchy |
| `trg_tasks_parent_same_project_insert` / `_update` | A subtask shares its parent's project |
| `trg_tasks_assignee_is_member_insert` / `_update` | Assignee must be a project member |
| `trg_project_members_active_user` | Only active users join projects |
| `trg_projects_manager_active_insert` / `_update` | Manager must be active |
| `trg_projects_manager_membership_insert` / `_update` | Manager is always a member |
| `trg_project_members_keep_manager_delete` / `_role` | Manager cannot be removed or downgraded |
| `trg_departments_parent_no_cycle` | No circular department hierarchy |
| `trg_users_keep_last_admin_update` / `_delete` | The last active administrator cannot be removed |

Everything else — valid status transitions, role escalation, timesheet approval
sequence — is enforced in the service layer in Phases 3–9, because it depends on
the caller's role and on the current state, not only on the row.

---

## 11. What Phase 2 deliberately does not do

| Item | Phase |
|---|---|
| Migrate stored role values to `system_admin` etc. | 3 |
| Read `role_permissions` in middleware | 3 |
| Migrate `done` → `completed`, enable the other statuses in the API | 5 |
| `project_milestones` table (`project_milestone` approval type is reserved) | 4/9 |
| Write `task_history` / `audit_logs` from services | 5/9 |
| Hash-chain population and verification job | 9 |
| AI provider integration | 10 |
| Full-text search index (FTS5) | 5, if the LIKE plan proves insufficient |

No table from this list is stubbed with mock data; the columns simply exist and
are unused until their phase.
