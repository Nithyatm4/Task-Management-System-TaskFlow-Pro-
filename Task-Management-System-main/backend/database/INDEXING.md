# TaskFlow Pro — Indexing and query plans (Phase 2)

> Verified with `EXPLAIN QUERY PLAN` on SQLite 3.51.2 against the demo dataset
> (4 projects, 14 tasks, 8 users, 5 time entries). Plans prove the **access
> path**; latency at this size is sub-millisecond and is not a meaningful
> benchmark. Re-run the plans after the data grows.

---

## 1. Principles

1. **Index the queries that exist.** Every index below is tied to a named query.
2. **Composite order follows the predicate.** Equality columns first, then the
   range/sort column (`(project_id, status)`, `(user_id, entry_date)`).
3. **Prefer partial indexes** when the predicate is a fixed business rule
   (`WHERE status = 'pending'`, `WHERE dedupe_key IS NOT NULL`).
4. **Every foreign key used in a join is indexed.** SQLite does not create these
   automatically.
5. **No index on low-selectivity columns alone** (`is_active`, `is_read`,
   `priority`). They appear only as the second column of a composite or inside a
   partial predicate.
6. **Not indexed:** `description`, `comment_text`, `message`, JSON payloads.
   Full-text search is an FTS5 decision for Phase 5, not an ordinary index.

---

## 2. Index catalogue

### Tasks (the hottest table)

| Index | Columns | Serves |
|---|---|---|
| `idx_tasks_project_status` | `(project_id, status)` | Project task list, progress view |
| `idx_tasks_assignee_status` | `(assigned_to, status)` | "My tasks", workload view |
| `idx_tasks_status` | `(status)` | Kanban column counts |
| `idx_tasks_due_date` | `(due_date)` | Deadline job, date filters |
| `idx_tasks_open_due` | `(due_date, status) WHERE due_date IS NOT NULL` | Overdue scan |
| `idx_tasks_parent` | `(parent_task_id)` | Subtask rollup, hierarchy |
| `idx_tasks_team` | `(team_id)` | Team task list |
| `idx_tasks_creator` | `(created_by)` | "Created by me" |
| `idx_tasks_start_date` | `(start_date)` | Timeline / Gantt |
| `idx_tasks_completed_at` | `(completed_at)` | Completion trend reports |

`idx_tasks_status` and `idx_tasks_open_due` overlap in spirit; the partial index
is used for the overdue predicate, while the plain one serves exact-status
counts. At this scale both are cheap.

### Projects and membership

| Index | Columns | Serves |
|---|---|---|
| `uq_projects_name` | `name COLLATE NOCASE` (unique) | Duplicate-name check |
| `uq_projects_code` | `code COLLATE NOCASE` unique, partial | Lookup by code |
| `idx_projects_status` | `(status)` | Dashboard counters |
| `idx_projects_manager` | `(manager_id)` | "Projects I manage" |
| `idx_projects_department` | `(department_id)` | Department dashboard |
| `idx_projects_dates` | `(start_date, end_date)` | Date-range filters |
| `idx_project_members_user` | `(user_id)` | "Projects I belong to", access checks |
| `idx_project_members_role` | `(project_id, project_role)` | Member list grouped by role |

`project_members` also has a table-level `UNIQUE (project_id, user_id)`, which
creates an automatic index on that pair — the duplicate-membership guarantee and
the project member list.

### Identity and organisation

| Index | Columns | Serves |
|---|---|---|
| `uq_users_email` | `email COLLATE NOCASE` (unique) | Login, duplicate registration |
| `uq_users_employee_code` | `employee_code` unique, partial | HR lookup |
| `idx_users_role_active` | `(role, is_active)` | Admin listings, escalation checks |
| `idx_users_manager` | `(manager_id)` | Direct reports |
| `idx_users_department` | `(department_id)` | Department members |
| `idx_teams_department` / `idx_teams_leader` | FK columns | Team lists |
| `idx_departments_parent` / `_manager` | FK columns | Hierarchy, manager view |
| `idx_user_sessions_user` | `(user_id, expires_at)` | Revocation, "my sessions" |
| `idx_user_sessions_expires` | `(expires_at)` | Cleanup job |

### Time tracking

| Index | Columns | Serves |
|---|---|---|
| `idx_time_entries_user_date` | `(user_id, entry_date)` | Weekly/monthly timesheet |
| `idx_time_entries_task` | `(task_id, entry_date)` | Time per task |
| `idx_time_entries_project` | `(project_id, entry_date)` | Time per project |
| `idx_time_entries_sheet` | `(timesheet_id)` | Sheet detail |
| `uq_time_entries_running` | `(user_id) WHERE running` | One timer per user |
| `idx_timesheets_status` | `(status, week_start)` | Approval queue |

### Collaboration and governance

| Index | Columns | Serves |
|---|---|---|
| `idx_notif_user_read` | `(user_id, is_read)` | Unread badge |
| `idx_notif_user_created` | `(user_id, created_at)` | Notification history |
| `uq_notif_dedupe` | `(dedupe_key) WHERE NOT NULL` | Duplicate suppression |
| `idx_comments_task` | `(task_id, created_at)` | Task thread |
| `idx_comments_parent` | `(parent_comment_id)` | Replies |
| `idx_attachments_task` | `(task_id)` | Attachment list |
| `idx_task_history_task` | `(task_id, created_at)` | Task timeline |
| `idx_task_history_user` | `(changed_by, created_at)` | User activity |
| `idx_audit_logs_created` | `(created_at)` | Date-filtered audit |
| `idx_audit_logs_entity` | `(entity_type, entity_id)` | Entity history |
| `idx_audit_logs_user` | `(user_id, created_at)` | User activity report |
| `idx_audit_logs_action` | `(action, created_at)` | Action report |
| `idx_task_approvals_approver` | `(approver_id, status)` | My approval queue |
| `uq_task_approvals_open` | `(entity_type, entity_id) WHERE pending` | One open request |
| `idx_ai_recommendations_project` | `(project_id, created_at)` | Project AI history |
| `idx_ai_recommendations_status` | `(status)` | Review queue |
| `idx_task_dependencies_dep` | `(depends_on_task_id)` | Reverse edge lookup (cycle check) |

`task_dependencies` has a `UNIQUE (task_id, depends_on_task_id)` automatic index
for forward lookups; the explicit index covers the reverse direction used by the
cycle trigger and "what does this block?".

---

## 3. Verified plans

```text
task list by project + status
  SEARCH tasks USING COVERING INDEX idx_tasks_project_status (project_id=? AND status=?)

task list by assignee + status
  SEARCH tasks USING COVERING INDEX idx_tasks_assignee_status (assigned_to=?)

overdue open tasks
  SEARCH tasks USING COVERING INDEX idx_tasks_open_due (due_date>? AND due_date<?)

unread notifications
  SEARCH notifications USING COVERING INDEX idx_notif_user_read (user_id=? AND is_read=?)

audit by entity
  SEARCH audit_logs USING COVERING INDEX idx_audit_logs_entity (entity_type=? AND entity_id=?)

time entries by user/date
  SEARCH time_entries USING COVERING INDEX idx_time_entries_user_date (user_id=? AND entry_date>?)

project members by user
  SEARCH project_members USING INDEX idx_project_members_user (user_id=?)

task dependencies by prerequisite
  SEARCH task_dependencies USING INDEX idx_task_dependencies_dep (depends_on_task_id=?)

user login by email
  SEARCH users USING COVERING INDEX uq_users_email (email=?)

tags for a task
  SEARCH task_tags USING COVERING INDEX sqlite_autoindex_task_tags_1 (task_id=?)

project progress view
  CO-ROUTINE v_project_progress
  SEARCH p USING INTEGER PRIMARY KEY (rowid=?)
  SEARCH t USING INDEX idx_tasks_project_status (project_id=?) LEFT-JOIN
  CORRELATED SCALAR SUBQUERY 3
  SEARCH child USING COVERING INDEX idx_tasks_parent (parent_task_id=?)
  SCAN v_project_progress

employee workload view
  CO-ROUTINE v_employee_workload
  SEARCH u USING INTEGER PRIMARY KEY (rowid=?)
  SEARCH t USING INDEX idx_tasks_assignee_status (assigned_to=?) LEFT-JOIN
  SCAN v_employee_workload
```

Every plan uses an index or an integer primary key; there is no full table scan
on `tasks`, `notifications`, `audit_logs` or `time_entries` for these queries.
`SCAN v_project_progress` is the outer scan of the already-narrowed CTE, not a
base-table scan.

Reproduce with:

```powershell
# any SQLite client, or:
node -e "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync('data/taskflow.sqlite');console.table(db.prepare('EXPLAIN QUERY PLAN SELECT id FROM tasks WHERE project_id=1 AND status=\'todo\'').all())"
```

---

## 4. Indexes intentionally not created

| Candidate | Why not |
|---|---|
| `tasks(priority)` | Four low-cardinality values; used with other filters, which already have composite indexes |
| `users(is_active)` | Two values; always combined with role or department |
| `notifications(is_read)` | `idx_notif_user_read` already covers the real query (`user_id` + flag) |
| `tasks(description)` | LIKE `%term%` cannot use a B-tree index; FTS5 is the correct tool |
| `audit_logs(old_values)` | Never used in a predicate |
| Every FK "just in case" | Unused indexes slow writes and consume space; only join/filter columns are indexed |

---

## 5. Maintenance

- `ANALYZE` after large data imports so the planner has statistics. The SQLite
  CLI `PRAGMA optimize` is a reasonable shutdown hook in production.
- `EXPLAIN QUERY PLAN` is part of the review checklist for any new repository
  query with a `WHERE` or `JOIN`.
- The verification suite (`backend/database/verify.js`) asserts that the named
  indexes exist, so a migration cannot silently drop one.
- Partial indexes must be reproduced in any future PostgreSQL migration; the
  predicates are documented in the DDL.
