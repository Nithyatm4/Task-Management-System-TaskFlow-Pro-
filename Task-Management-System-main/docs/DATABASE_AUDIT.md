# TaskFlow Pro — Database Audit

> **Post-audit change (2026-11-01):** this document describes the database of the
> project **as received**, which was MySQL. The Phase 1 backend has since moved to
> SQLite so that it can actually run without external credentials; the schema
> design here was preserved, only the dialect changed. See
> [`DATABASE_SQLITE.md`](DATABASE_SQLITE.md) for the mapping and the rationale.
> Everything below remains an accurate record of the original system.

> Phase 0 deliverable. Source of truth: `database/schema.sql` (100 lines, 8 tables).
>
> **Runtime status: NOT VERIFIED.**
> `node server.js` cannot start (no `package.json`, no dependencies — see
> `EXISTING_SYSTEM_AUDIT.md` §7). `tmp` MySQL 8.0.36 service (`MySQL80`) is
> installed and **running**, but `root@localhost` rejects both an empty password
> and password-less login with `ERROR 1045 (28000)`. Without credentials the
> `taskflow_pro` database could not be inspected, so every statement below is a
> **source-code observation**, not a live-schema verification.

## 1. Overview

| Property | Value |
|---|---|
| DBMS | MySQL (8.x assumed — `ENUM`, `TIMESTAMP ... ON UPDATE`, InnoDB FKs) |
| Database | `taskflow_pro` (created by `schema.sql:4`) |
| Tables | 8 |
| Views / procedures / triggers | none |
| Migration tooling | none — single idempotent `CREATE TABLE IF NOT EXISTS` script |
| Seed data | none in the repo (the `README.md` advertises `admin@taskflow.com / password`, which no file creates) |
| Character set / collation | **not specified** → server default (typically `utf8mb4` / `utf8mb4_0900_ai_ci`) |
| Storage engine | not specified → server default (InnoDB) |

Because no `DEFAULT CHARSET` is declared, the schema is **not reproducible**
across servers configured differently. This is the first thing to fix.

## 2. Table-by-table inventory

### 2.1 `users` (`schema.sql:7-17`)

| Column | Type | Constraints |
|---|---|---|
| `id` | INT AUTO_INCREMENT | PK |
| `name` | VARCHAR(100) | NOT NULL |
| `email` | VARCHAR(150) | NOT NULL, UNIQUE |
| `password_hash` | VARCHAR(255) | NOT NULL |
| `role` | ENUM('admin','task_manager','viewer') | DEFAULT 'viewer', **nullable** |
| `avatar` | VARCHAR(255) | DEFAULT NULL |
| `is_active` | TINYINT(1) | DEFAULT 1, **nullable** |
| `created_at` | TIMESTAMP | DEFAULT CURRENT_TIMESTAMP |
| `updated_at` | TIMESTAMP | DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP |

### 2.2 `teams` (`schema.sql:19-26`)

| Column | Type | Constraints |
|---|---|---|
| `id` | INT AUTO_INCREMENT | PK |
| `name` | VARCHAR(100) | NOT NULL, **not unique** |
| `description` | TEXT | nullable |
| `created_by` | INT | NOT NULL, FK → `users(id)` **ON DELETE CASCADE** |
| `created_at` | TIMESTAMP | DEFAULT CURRENT_TIMESTAMP |

No `updated_at`. No soft-delete.

### 2.3 `team_members` (`schema.sql:28-36`)

| Column | Type | Constraints |
|---|---|---|
| `id` | INT AUTO_INCREMENT | PK |
| `team_id` | INT | NOT NULL, FK → `teams(id)` CASCADE |
| `user_id` | INT | NOT NULL, FK → `users(id)` CASCADE |
| `joined_at` | TIMESTAMP | DEFAULT CURRENT_TIMESTAMP |

`UNIQUE KEY unique_team_member (team_id, user_id)`.

The surrogate `id` is redundant: `(team_id, user_id)` is already a valid natural
key. The junction table also carries no role (`lead`/`member`) or status, so team
leadership cannot be modelled.

### 2.4 `tasks` (`schema.sql:38-54`)

| Column | Type | Constraints |
|---|---|---|
| `id` | INT AUTO_INCREMENT | PK |
| `title` | VARCHAR(200) | NOT NULL |
| `description` | TEXT | nullable |
| `priority` | ENUM('high','medium','low') | DEFAULT 'medium', **nullable** |
| `status` | ENUM('todo','inprogress','done') | DEFAULT 'todo', **nullable** |
| `due_date` | DATE | nullable |
| `created_by` | INT | NOT NULL, FK → `users(id)` CASCADE |
| `assigned_to` | INT | nullable, FK → `users(id)` **SET NULL** |
| `team_id` | INT | nullable, FK → `teams(id)` **SET NULL** |
| `tags` | VARCHAR(255) | nullable — **comma-separated string** |
| `created_at` | TIMESTAMP | DEFAULT CURRENT_TIMESTAMP |
| `updated_at` | TIMESTAMP | DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP |

No `deleted_at`, no `completed_at`, no `position`/`rank` (so Kanban ordering is
`created_at DESC` and cannot be reordered), no `estimated_hours`/`story_points`.

### 2.5 `attachments` (`schema.sql:56-67`)

| Column | Type | Constraints |
|---|---|---|
| `id` | INT AUTO_INCREMENT | PK |
| `task_id` | INT | NOT NULL, FK → `tasks(id)` CASCADE |
| `uploaded_by` | INT | NOT NULL, FK → `users(id)` CASCADE |
| `file_name` | VARCHAR(255) | NOT NULL — stores the **raw client filename** |
| `file_path` | VARCHAR(500) | NOT NULL |
| `file_type` | VARCHAR(100) | nullable — client-supplied MIME |
| `file_size` | INT | nullable |
| `uploaded_at` | TIMESTAMP | DEFAULT CURRENT_TIMESTAMP |

No `checksum`, no `storage_key`, no `deleted_at`. `file_name` is never sanitised
(`upload.middleware.js:8` keeps `path.extname(originalname)` for the *stored* name
but writes the untouched `originalname` into the DB at `task.controller.js:278`).

### 2.6 `comments` (`schema.sql:69-77`)

| Column | Type | Constraints |
|---|---|---|
| `id` | INT AUTO_INCREMENT | PK |
| `task_id` | INT | NOT NULL, FK → `tasks(id)` CASCADE |
| `user_id` | INT | NOT NULL, FK → `users(id)` CASCADE |
| `comment_text` | TEXT | NOT NULL |
| `created_at` | TIMESTAMP | DEFAULT CURRENT_TIMESTAMP |

No `updated_at`, no `deleted_at`, no threading (`parent_id`).

### 2.7 `activity_logs` (`schema.sql:79-88`)

| Column | Type | Constraints |
|---|---|---|
| `id` | INT AUTO_INCREMENT | PK |
| `user_id` | INT | **NOT NULL**, FK → `users(id)` **CASCADE** |
| `task_id` | INT | nullable, FK → `tasks(id)` SET NULL |
| `action` | VARCHAR(100) | NOT NULL |
| `description` | TEXT | nullable |
| `created_at` | TIMESTAMP | DEFAULT CURRENT_TIMESTAMP |

`action` is a free-text `VARCHAR`, not an enum or lookup table — values written in
code are `created`, `updated`, `status_changed`, `commented`, `attachment_added`,
`deleted` (`task.controller.js:87,168,172,215,231,252,280`). Nothing constrains
the vocabulary, so typos silently produce new "actions".

### 2.8 `notifications` (`schema.sql:90-100`)

| Column | Type | Constraints |
|---|---|---|
| `id` | INT AUTO_INCREMENT | PK |
| `user_id` | INT | NOT NULL, FK → `users(id)` CASCADE |
| `task_id` | INT | nullable, FK → `tasks(id)` SET NULL |
| `message` | TEXT | NOT NULL |
| `type` | ENUM('deadline','assigned','updated','completed','comment') | DEFAULT 'updated' |
| `is_read` | TINYINT(1) | DEFAULT 0, **nullable** |
| `created_at` | TIMESTAMP | DEFAULT CURRENT_TIMESTAMP |

No `read_at`, no `href`/deep-link column, no retention policy. `sidebar.js:169`
renders `n.title`, a column that **does not exist** — the field is always
`undefined` and renders as the literal string `undefined`.

## 3. ER diagram (as-is)

```mermaid
erDiagram
    users ||--o{ teams          : "created_by (CASCADE)"
    users ||--o{ team_members   : "user_id (CASCADE)"
    teams ||--o{ team_members   : "team_id (CASCADE)"
    users ||--o{ tasks          : "created_by (CASCADE)"
    users ||--o{ tasks          : "assigned_to (SET NULL)"
    teams ||--o{ tasks          : "team_id (SET NULL)"
    users ||--o{ attachments    : "uploaded_by (CASCADE)"
    tasks ||--o{ attachments    : "task_id (CASCADE)"
    users ||--o{ comments       : "user_id (CASCADE)"
    tasks ||--o{ comments       : "task_id (CASCADE)"
    users ||--o{ activity_logs  : "user_id (CASCADE)"
    tasks ||--o{ activity_logs  : "task_id (SET NULL)"
    users ||--o{ notifications  : "user_id (CASCADE)"
    tasks ||--o{ notifications  : "task_id (SET NULL)"

    users {
        int id PK
        varchar name
        varchar email UK
        varchar password_hash
        enum role
        varchar avatar
        tinyint is_active
        timestamp created_at
        timestamp updated_at
    }
    teams {
        int id PK
        varchar name
        text description
        int created_by FK
        timestamp created_at
    }
    team_members {
        int id PK
        int team_id FK
        int user_id FK
        timestamp joined_at
    }
    tasks {
        int id PK
        varchar title
        text description
        enum priority
        enum status
        date due_date
        int created_by FK
        int assigned_to FK
        int team_id FK
        varchar tags
        timestamp created_at
        timestamp updated_at
    }
    attachments {
        int id PK
        int task_id FK
        int uploaded_by FK
        varchar file_name
        varchar file_path
        varchar file_type
        int file_size
        timestamp uploaded_at
    }
    comments {
        int id PK
        int task_id FK
        int user_id FK
        text comment_text
        timestamp created_at
    }
    activity_logs {
        int id PK
        int user_id FK
        int task_id FK
        varchar action
        text description
        timestamp created_at
    }
    notifications {
        int id PK
        int user_id FK
        int task_id FK
        text message
        enum type
        tinyint is_read
        timestamp created_at
    }
```

### Cardinality summary

| Relationship | Type | Notes |
|---|---|---|
| `users` → `teams` | 1:N | a user creates many teams |
| `users` ↔ `teams` | **M:N** via `team_members` | correct junction modelling |
| `users` → `tasks` (`created_by`) | 1:N | mandatory |
| `users` → `tasks` (`assigned_to`) | 1:N | optional — so 0..1 assignee per task, N tasks per user |
| `teams` → `tasks` | 1:N | optional |
| `tasks` → `attachments` | 1:N | |
| `tasks` → `comments` | 1:N | |
| `tasks` → `activity_logs` | 1:N | |
| `tasks` → `notifications` (`task_id`) | 1:N | |
| `users` → `notifications` (`user_id`) | 1:N | |
| `users` → `users` (manager) | **absent** | no org hierarchy / reporting line |
| `tasks` → `tasks` (subtask / dependency) | **absent** | no `parent_id`, no dependency table |

There are **no 1:1 relationships** in the schema.

## 4. Constraint gaps

| # | Gap | Impact |
|---|---|---|
| C1 | `tasks.status`, `tasks.priority`, `users.role`, `users.is_active`, `notifications.is_read` are **nullable** despite having defaults | `INSERT ... (status) VALUES (NULL)` succeeds; a NULL status is invisible in every Kanban column (`kanban.html:25` skips it) |
| C2 | No `CHECK (due_date >= DATE(created_at))` | tasks can be created already overdue |
| C3 | `teams.name` not unique | duplicate team names |
| C4 | No FK on `activity_logs` for the actor's role at the time of the action | audit records show the *current* name, not the historical one |
| C5 | `activity_logs.user_id` is `NOT NULL` + `ON DELETE CASCADE` | **deleting a user destroys their entire audit trail** — the opposite of what an audit log must do |
| C6 | `tasks.created_by` is `ON DELETE CASCADE` | **deleting a user deletes every task they ever created**, cascading onward to comments, attachments and notifications |
| C7 | `attachments.uploaded_by` `ON DELETE CASCADE` | deleting a user silently deletes files other people depend on; the blob is orphaned on disk (`upload.middleware.js` never unlinks) |
| C8 | No `ON DELETE` policy for orphaned disk files | DB rows and `uploads/` drift apart permanently |
| C9 | `notifications.type` / `tasks.status` / `users.role` are `ENUM` | adding a value requires `ALTER TABLE` — schema change for a vocabulary change |
| C10 | `attachments.file_size INT` signed | negative sizes are representable (harmless in practice, sloppy) |
| C11 | No unique constraint on `(task_id, user_id, type, created_at)` for notifications | the 8 AM cron (`server.js:35-60`) inserts a new deadline notification **every day** a task remains due-tomorrow; re-running the job or running two instances duplicates rows |
| C12 | No `deleted_at` anywhere | "delete" means hard delete, so no undo and no soft-delete pattern |

## 5. Normalisation analysis

| Finding | Table | Normal form | Assessment |
|---|---|---|---|
| `tasks.tags` is a comma-separated `VARCHAR(255)` | `tasks` | Violates **1NF** | A multi-valued attribute in one column. Cannot index, cannot count, cannot join. `"bug, frontend"` and `"frontend,bug"` are different strings. Needs `tags` + `task_tags`. **This is the only true 1NF violation.** |
| `users.avatar` stores a path, not a blob | `users` | 1NF-safe | acceptable |
| `attachments.file_path` / `file_name` duplicated across rows if the same file is attached twice | `attachments` | 2NF-safe | storage duplication, not normalisation |
| `activity_logs.action` free text instead of a lookup table | `activity_logs` | 3NF-safe but weakly constrained | should be an enum or `actions` table |
| `teams.description` in `teams` | `teams` | 3NF-safe | fine |
| `notifications.message` denormalises task title into text | `notifications` | denormalised **by design** | acceptable — the message is a historical snapshot |
| `team_members.id` surrogate alongside a natural composite key | `team_members` | 3NF-safe | redundant key, not a violation |

No 2NF or 3NF violations were found. The schema is a reasonable 3NF design
except for `tasks.tags`.

## 6. Index analysis

InnoDB automatically creates an index on a foreign-key column when none exists,
so every `*_id` FK column **is** indexed implicitly. Counting them as "missing"
would be wrong. The genuinely unindexed access paths are:

| Missing index | Query that needs it | Frequency |
|---|---|---|
| `tasks (status)` | `WHERE t.status = ?` — `task.controller.js:118` | every filtered list |
| `tasks (assigned_to, status)` | `WHERE t.assigned_to = ?` + status filter + Kanban grouping | every viewer page load |
| `tasks (team_id)` | implied by team filtering; not yet implemented | future |
| `tasks (due_date)` | cron `WHERE t.due_date = ? AND t.status != 'done'` — `server.js:42` | daily full scan |
| `tasks (priority)` | `WHERE t.priority = ?` — `task.controller.js:119` | filtered list |
| `notifications (user_id, is_read)` | `WHERE user_id = ?` + client-side unread filter — `user.controller.js:35`; polling every 30 s per user (`layout.js:108`) | **highest-frequency query in the app** |
| `activity_logs (created_at)` | `ORDER BY al.created_at DESC LIMIT 100` — `task.controller.js:292` | every activity page |
| `activity_logs (task_id, created_at)` | task detail activity panel — `task.controller.js:141` | every task open |
| `comments (task_id, created_at)` | `task.controller.js:140` | every task open |
| `attachments (task_id)` | exists implicitly (FK) — OK | — |
| `users (role)` | admin user list filter (client-side today) | low |

`tasks (assigned_to)` and `tasks (created_by)` exist implicitly via FK.
`GET /api/tasks` runs **two correlated subqueries per row** for
`attachment_count` and `comment_count` (`task.controller.js:111-112`); with no
pagination this is O(rows × 2) subqueries on every dashboard load.

## 7. Data-integrity risks ranked

1. **C6 — cascade delete of tasks on user delete.** `admin-dashboard.html:130`
   warns "All their tasks will be affected" but the actual behaviour is total
   destruction of their created tasks. Irreversible, no confirmation of scope,
   and `DELETE /api/users/:id` requires only an admin token.
2. **C5 — cascade delete of the audit trail.** The one table meant to record
   history is the one that loses history on user deletion.
3. **C1 — nullable enum columns.** Any `NULL status` task disappears from the
   Kanban board silently.
4. **C11 — duplicate deadline notifications.** The cron has no idempotency key.
5. **C3 — duplicate team names.** `team_members` dedupe works, but two "Design"
   teams are indistinguishable in `teams.html`.
6. **1NF — `tasks.tags`.** Blocks any real tagging feature.

## 8. Schema changes required before any feature work

Non-destructive, additive only. No column is dropped or retyped in Phase 1.

```sql
-- 1NF: tags
CREATE TABLE tags (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(50) NOT NULL,
  UNIQUE KEY uq_tag_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE task_tags (
  task_id INT NOT NULL,
  tag_id  INT NOT NULL,
  PRIMARY KEY (task_id, tag_id),
  KEY idx_task_tags_tag (tag_id),
  CONSTRAINT fk_tt_task FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
  CONSTRAINT fk_tt_tag  FOREIGN KEY (tag_id)  REFERENCES tags(id)  ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- C1: NOT NULL on enum-like columns
ALTER TABLE tasks         MODIFY status  ENUM('todo','inprogress','done')  NOT NULL DEFAULT 'todo';
ALTER TABLE tasks         MODIFY priority ENUM('high','medium','low')      NOT NULL DEFAULT 'medium';
ALTER TABLE users         MODIFY role      ENUM('admin','task_manager','viewer') NOT NULL DEFAULT 'viewer';
ALTER TABLE users         MODIFY is_active TINYINT(1) NOT NULL DEFAULT 1;
ALTER TABLE notifications MODIFY is_read   TINYINT(1) NOT NULL DEFAULT 0;

-- missing indexes
CREATE INDEX idx_tasks_status        ON tasks (status);
CREATE INDEX idx_tasks_due_date      ON tasks (due_date);
CREATE INDEX idx_tasks_assignee_stat ON tasks (assigned_to, status);
CREATE INDEX idx_notif_user_read     ON notifications (user_id, is_read);
CREATE INDEX idx_actlog_created      ON activity_logs (created_at);
CREATE INDEX idx_actlog_task         ON activity_logs (task_id, created_at);
CREATE INDEX idx_comments_task       ON comments (task_id, created_at);

-- C3
ALTER TABLE teams ADD UNIQUE KEY uq_team_name (name);

-- C5/C6: preserve history (applied when the delete endpoints are reworked)
-- ALTER TABLE activity_logs DROP FOREIGN KEY activity_logs_ibfk_1;  -- user_id
-- ALTER TABLE activity_logs MODIFY user_id INT NULL;
-- ALTER TABLE tasks DROP FOREIGN KEY tasks_ibfk_1;                  -- created_by
-- ALTER TABLE tasks MODIFY created_by INT NULL;
```

Everything above is additive or widens nullability, so it is safe to apply to a
populated database. The two `DROP FOREIGN KEY` statements are commented out
because they change existing constraints and must not be applied without a
backup — they are Phase 2 work, not Phase 0.

## 9. Verification checklist (pending DB credentials)

Run once `root` credentials are supplied:

```sql
SHOW VARIABLES LIKE 'character_set_server';
SELECT TABLE_NAME, ENGINE, TABLE_COLLATION
  FROM information_schema.TABLES WHERE TABLE_SCHEMA='taskflow_pro';
SELECT TABLE_NAME, COLUMN_NAME, IS_NULLABLE, COLUMN_TYPE
  FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA='taskflow_pro' ORDER BY TABLE_NAME, ORDINAL_POSITION;
SELECT TABLE_NAME, INDEX_NAME, COLUMN_NAME, NON_UNIQUE
  FROM information_schema.STATISTICS WHERE TABLE_SCHEMA='taskflow_pro';
SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
 WHERE TABLE_SCHEMA='taskflow_pro' AND CONSTRAINT_TYPE='FOREIGN KEY';
SELECT * FROM users LIMIT 5;   -- confirm password_hash format is bcrypt ($2a$/$2b$)
```

The last query matters: `auth.controller.js:12` uses `bcrypt.hash(password, 10)`
from **`bcryptjs`**, so existing hashes must start with `$2a$`/`$2b$` and be
verifiable by `bcrypt` as well. If the live DB holds plaintext or MD5 hashes, the
login flow would be silently broken for every pre-existing account.
