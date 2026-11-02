# Phase 2 — Schema decisions

Every non-obvious choice, the alternative that was rejected, and why. The goal is
that a reviewer can disagree with a decision without having to reverse-engineer
it from the DDL.

---

## 1. SQLite instead of MySQL/PostgreSQL

The Phase 0 audit could not connect to MySQL (`ERROR 1045`), and the project had
to run on a machine with no database server. SQLite via `node:sqlite` is
embedded, requires no credentials, and supports the features this schema needs:
foreign keys, CHECK constraints, partial indexes, recursive CTEs, JSON
validation and views.

Trade-off: single-writer concurrency. WAL mode plus a busy timeout covers this
application's read-heavy profile; `SQLITE_BUSY` maps to HTTP 503 instead of a
500. The full dialect mapping and the PostgreSQL migration path are in
`docs/DATABASE_SQLITE.md`.

**Rejected:** shipping MySQL credentials in `.env` (the original blocker),
MongoDB (the model is relational and normalised), Postgres (still needs a server).

---

## 2. Subtasks are tasks, not a `subtasks` table

The brief lists both `tasks` and `subtasks`. Implementing a separate table would
duplicate eleven columns (`title`, `description`, `priority`, `status`,
`due_date`, `assigned_to`, timestamps…), and every query would need a `UNION` or
two code paths.

**Chosen:** `tasks.parent_task_id` is a self-referencing FK
(`ON DELETE CASCADE`, `CHECK (parent_task_id <> id)`), with:

- `trg_tasks_parent_no_cycle` — a recursive-CTE trigger that rejects a move
  which would make a task its own ancestor;
- `trg_tasks_parent_same_project_*` — a subtask must live in the parent's
  project, so project progress is well-defined;
- an index on `parent_task_id` for hierarchy reads.

This supports arbitrary depth, which a fixed `subtasks` table would not.
Parent task progress is computed from children (Phase 5), never stored.

---

## 3. Six roles, kept compatible with the running three-role API

The Phase 1 code and the shipped frontend compare `user.role` against `admin`,
`task_manager` and `viewer` (login redirect, admin guard, create buttons). Phase 3
is where the six-role model is wired into authorization.

Replacing the values now would break the running UI between phases, violating
"preserve working functionality". Keeping only three values would mean the
database does not support the requested model.

**Chosen:** `roles` holds exactly the six enterprise roles. Each row carries a
`legacy_code` where one exists:

```text
system_admin         ← admin
project_manager      ← task_manager
viewer               ← viewer
organization_manager ← (new)
team_leader          ← (new)
employee             ← (new)
```

`users.role` accepts both vocabularies (CHECK). The mapping is data in
`roles.legacy_code`, so Phase 3 can migrate with:

```sql
UPDATE users SET role = (SELECT code FROM roles WHERE legacy_code = users.role)
WHERE role IN (SELECT legacy_code FROM roles WHERE legacy_code IS NOT NULL);
```

and then rebuild `users` with the six-value CHECK. No application logic needs to
know both vocabularies.

**Rejected:** two role columns (`role` + `role_id`) — duplicated state that can
disagree; a foreign key from `role` to `roles.code` — forces the legacy aliases
to exist as role rows, muddling the six-role model.

**Phase boundary:** the Phase 1 middleware still reads its inline permission map,
so enterprise-role users can authenticate and read their assigned work but cannot
use management routes until Phase 3 wires `role_permissions` into
`authorize.js`. The database side is complete; only the consumer changes.

---

## 4. Task status and priority: additive expansion

The lifecycle needs `backlog`, `in_review`, `blocked`, `completed`, `cancelled`;
the running API only knows `todo`, `inprogress`, `done`, and the kanban columns
are keyed by those strings.

**Chosen:** the CHECK accepts the seven lifecycle values **plus** the legacy
`done`; priority accepts `critical` in addition to the original three. Existing
rows and requests remain valid, so the Phase 1 API and frontend keep working.
Phase 5 migrates `done` → `completed` and widens zod validation.

`completed_at` is backfilled for legacy `done` rows so reporting has a real
timestamp instead of inferring completion from `updated_at`.

---

## 5. `activity_logs` vs `task_history` vs `audit_logs`

Three similar tables sounds like duplication. They answer different questions and
have different lifecycles:

| Table | Question | Writer | Mutability |
|---|---|---|---|
| `activity_logs` | "What happened recently?" (Phase 1 feed) | Phase 1 services | normal |
| `task_history` | "What changed on this task, field by field?" | Phase 5/9 | normal |
| `audit_logs` | "Who did what, from where, and can we prove it?" | Phase 9 | **append-only** |

`activity_logs` is retained because the shipped frontend and `/api/tasks/logs`
read it today; removing it would break a working contract. It is documented as
legacy and superseded by `audit_logs` for compliance. Phase 9 can project audit
rows into the feed, after which `activity_logs` can be retired.

**Rejected:** reshaping `activity_logs` into `audit_logs` now — Phase 1 writes
INSERTs into `activity_logs`, so it would require rewriting working code in a
database phase.

---

## 6. `audit_logs.user_id` has no foreign key

The first draft used `REFERENCES users(id) ON DELETE SET NULL`. That is
incompatible with append-only storage: deleting a user would issue an UPDATE
against audit rows, which the append-only trigger then blocks — or worse, if the
trigger were absent, silently rewrites history.

**Chosen:** `user_id` is a historical actor id with no FK. It is validated when
the row is written. Deleting a user cannot alter the audit trail. This is the
normal design for audit/event stores, where the actor is recorded rather than
referenced.

Migration `005_phase2_audit_immutability.sql` rebuilds the table for databases
that applied the earlier draft and recreates its triggers.

---

## 7. Progress and workload are views, not columns

`projects.progress_percent` is the obvious column, and it is always wrong after
the next task update unless something maintains it.

**Chosen:** `v_project_progress` computes:

```text
completed leaf tasks / (all non-cancelled leaf tasks) × 100
```

Leaf-only counting avoids double-counting a parent and its subtask. The same
principle produces `v_employee_workload` and `v_timesheet_summary`.

If a dashboard ever needs a materialised value, it should be a cache with an
explicit invalidation path, not a second source of truth. The EXPLAIN plans in
`INDEXING.md` show the view queries use the intended indexes at this data size.

---

## 8. One `time_entries` table for timers and manual entry

Separate `timers` and `manual_entries` tables would fork every report and
approval query.

**Chosen:** one table, with a CHECK shape:

- manual: `minutes` set, no start/end;
- running: `started_at` set, `ended_at` and `minutes` NULL;
- completed timer: `started_at` and `ended_at` set.

A partial unique index enforces one running timer per user:

```sql
CREATE UNIQUE INDEX uq_time_entries_running
  ON time_entries (user_id)
  WHERE started_at IS NOT NULL AND ended_at IS NULL AND minutes IS NULL;
```

`timesheets` is a separate header because a week can be submitted, rejected and
resubmitted as a unit; approval state does not belong on each entry.

---

## 9. Templates are normalised, not JSON

`task_templates.items_json` would be simpler to write and impossible to query or
constrain.

**Chosen:** `task_templates` + `task_template_items` with `position`,
`offset_days`, and a self-referencing `parent_item_id` for template subtasks.
Phase 5 materialises a template into real tasks inside one transaction.

---

## 10. Notification deduplication

Deadline jobs and e-mail retries are the classic duplicate-notification source.
The brief explicitly requires "avoid duplicate notifications".

**Chosen:** `notifications.dedupe_key` with a partial unique index. Producers
derive a deterministic key (`deadline:<taskId>:<date>`,
`assignment:<taskId>:<userId>`), and an `INSERT OR IGNORE` becomes idempotent.
`notification_preferences` stores only deviations from the default (absence =
enabled), keeping the table small.

---

## 11. Polymorphic approvals, with the target validated in the service

Approvals cover tasks, projects, milestones and timesheets. Four nullable FKs
would need a CHECK that exactly one is set, and every query would need four
`COALESCE`s.

**Chosen:** `entity_type` + `entity_id` with a CHECK on the type. The service
validates that the target exists and that the caller may request/decide it.
A partial unique index allows only one pending approval per entity, which makes
resubmission an explicit transition (decide/cancel, then request again).

`project_milestone` is accepted as a type but there is no milestone table until
Phase 4; the value is reserved and documented as unsupported.

---

## 12. Foreign-key delete policy

The rule applied throughout:

- **link rows** (`team_members`, `project_members`, `task_tags`,
  `role_permissions`) → CASCADE;
- **owned children** (`comments`, `attachments`, `task_dependencies`,
  `task_history`, `timesheets`, `time_entries`, `notifications`) → CASCADE when
  the parent is meaningless without the child;
- **historical/financial** (`time_entries.task_id`, `time_entries.project_id`,
  notifications) → SET NULL, so deleting the subject does not erase time or
  inbox history;
- **people** (`tasks.assigned_to`, `tasks.created_by`, `users.manager_id`) → SET
  NULL, because deleting an employee must not delete their work;
- **required relationships** (`projects.manager_id`) → RESTRICT, because a
  project without a manager violates the business rule.

Users are deactivated, not deleted, by the API. The policies above still hold if
a hard delete is ever performed.

---

## 13. Migration runner disables FKs during a migration

SQLite cannot `ALTER TABLE` a CHECK constraint, so `users`, `tasks` and
`notifications` are rebuilt with the documented 12-step procedure. `PRAGMA
foreign_keys` is a no-op inside a transaction, so the runner:

1. sets `PRAGMA foreign_keys = OFF`;
2. opens the transaction;
3. executes the migration;
4. runs `PRAGMA foreign_key_check`;
5. rolls back instead of committing if any violation exists;
6. re-enables foreign keys in a `finally` block.

This is the only safe way to rebuild a referenced table, and it means a broken
migration cannot leave dangling rows.

---

## 14. Index strategy

Indexes are added for queries that exist today (task list filters, unread
notifications, audit lookup, time entries per user/week) and for the foreign
keys used in joins. Every index is justified in `INDEXING.md` with the query it
serves and its EXPLAIN plan.

Deliberately **not** indexed: low-selectivity booleans (`is_active`, `is_read`
alone), `description`, and columns never used in a predicate. Partial indexes
are preferred where the predicate is known (`uq_time_entries_running`,
`uq_notif_dedupe`, `idx_tasks_open_due`).

---

## 15. What was reused rather than recreated

| Requirement | Reused | Added |
|---|---|---|
| Users and roles | `users` | `roles`, `permissions`, `role_permissions`, `user_sessions` |
| Teams | `teams`, `team_members` | department/leader columns |
| Tasks and subtasks | `tasks` | project, parent, dates, estimate, template, recurrence, lifecycle timestamps |
| Task tags | `tags`, `task_tags` | — |
| Comments/attachments | `comments`, `attachments` | threaded replies, edit/soft-delete |
| Notifications | `notifications` | entity refs, read timestamp, dedupe key, preferences |
| Activity/audit | `activity_logs` | `task_history`, `audit_logs` |
| Time tracking | — | `timesheets`, `time_entries` |
| Approvals | — | `task_approvals` |
| AI | — | `ai_recommendations` |
| Templates | — | `task_templates`, `task_template_items` |

No duplicate task, project or user table was created.
