# Database decision: MySQL → SQLite

Status: **adopted** (replaces the MySQL 8 target of the Phase 1 build)
Date: 2026-11-01
Scope: `backend/config/database.js`, `backend/database/**`, all repositories

---

## 1. Why

The Phase 0 audit could not run the original application at all. Two independent
blockers were found:

1. the repository had no `package.json`, so `node server.js` failed with
   `Cannot find module 'express'`;
2. the MySQL instance rejected the only available account
   (`root@localhost` → `ERROR 1045 (28000)`), so no schema, seed or runtime check
   could be executed.

The first was fixed by the Phase 1 rewrite. The second cannot be fixed from inside
the repository: it needs a password the project does not own. Choosing an embedded
database removes that class of blocker permanently.

Secondary reasons:

- **Zero operations.** No service to start, no port, no credentials, no
  `CREATE DATABASE` privilege. `npm install && npm run db:migrate && npm start`
  works on any machine with Node.
- **Deterministic tests.** A test run can point `DB_FILE` at a temporary file (or
  `:memory:`) and get a clean database every time.
- **Same SQL, same design.** The schema stays relational: primary keys, foreign
  keys with `ON DELETE` rules, unique indexes, check constraints, normalised
  `tags`/`task_tags`. The ER model produced in Phase 0 is unchanged in substance.
- **No new dependency.** `node:sqlite` ships with Node 22.13+, so the change
  *removed* packages (`mysql2` and its 10 transitive dependencies) instead of
  adding a native module that would need a compiler on Windows.

## 2. What changed

| Concern | MySQL (before) | SQLite (now) |
|---|---|---|
| Connection | `mysql2/promise` pool, host/port/user/password | one `DatabaseSync` handle on a file |
| Identity | `INT AUTO_INCREMENT` | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| Enumerations | `ENUM(...)` | `TEXT` + `CHECK (col IN (...))` |
| Booleans | `TINYINT(1)` | `INTEGER CHECK (col IN (0,1))` |
| Timestamps | `TIMESTAMP DEFAULT CURRENT_TIMESTAMP`, `ON UPDATE` | `TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))`, written explicitly on update |
| Dates | `DATE`, returned as `YYYY-MM-DD` | `TEXT 'YYYY-MM-DD'` (identical wire format) |
| Case sensitivity | `utf8mb4_unicode_ci` | `COLLATE NOCASE` on `users.email`, `users.name`, `teams.name`, `tasks.title`, `tags.name` |
| Upsert-ish | `INSERT IGNORE` | `INSERT OR IGNORE` |
| Ordering helper | `FIELD(col, …)` | explicit `CASE … END` |
| Date arithmetic | `CURDATE()`, `DATE_ADD(…, INTERVAL 1 DAY)` | `date('now')`, `date('now','+1 day')` |
| Index guards | `information_schema` + `PREPARE` | `CREATE INDEX IF NOT EXISTS` |
| LIKE escaping | backslash by default | explicit `ESCAPE '\'` |
| Transactions | `BEGIN` per pooled connection | `BEGIN IMMEDIATE` on the single handle |
| Error codes | `ER_DUP_ENTRY`, `ER_NO_REFERENCED_ROW_2`, … | `errcode` 2067/1555, 787, 1299, 275, 5/6, … |
| Introspection | `information_schema.*` | `pragma_table_info`, `pragma_index_list`, `pragma_foreign_key_list`, `sqlite_master` |

What did **not** change:

- the module boundaries (routes → controller → service → repository);
- every SQL statement stays parameterised with `?` placeholders;
- the HTTP contract, including the legacy `/api` shapes;
- the response for a duplicate email (409), a missing reference (400) and a
  database outage (503).

## 3. Trade-offs accepted

- **One writer.** SQLite serialises writes. For this application (single process,
  human-paced requests) that is irrelevant. It would matter for a write-heavy
  multi-instance deployment.
- **No network access to the data.** The API process owns the file. A separate
  reporting service must read a copy, not connect remotely.
- **`updated_at` is explicit.** MySQL maintained it automatically. Here the
  repositories set it in the `UPDATE` statement, which is one line each and
  removes hidden behaviour.
- **`DATE('now')` is UTC**, like `CURRENT_TIMESTAMP`. The previous MySQL
  configuration also pinned the connection to UTC (`timezone: 'Z'`), so day
  boundaries behave the same. This is documented rather than silently different.
- **Node version floor rises to 22.13.** `node:sqlite` is marked experimental and
  still emits a warning on some versions; the npm scripts suppress it explicitly.

## 4. Operational notes

- **WAL mode** is enabled on open (`journal_mode = wal`), with
  `synchronous = normal` and `foreign_keys = on`. Readers do not block the writer.
- **Busy timeout** (`DB_BUSY_TIMEOUT_MS`, default 5000) makes a concurrent writer
  wait instead of failing. Exhausting it surfaces as `SQLITE_BUSY` → `503`.
- **Integrity** is checked by `npm run db:verify`
  (`PRAGMA integrity_check`, `PRAGMA foreign_key_check`).
- **Backup while running:**

  ```powershell
  node -e "const {DatabaseSync}=require('node:sqlite'); const db=new DatabaseSync('data/taskflow.sqlite'); db.exec(\"VACUUM INTO 'data/backup.sqlite'\"); db.close();"
  ```

  `VACUUM INTO` produces a consistent copy without stopping the server.
- **Do not put `data/` under a web root.** It is git-ignored and never routed by
  `app.js`.

## 5. Verification performed

Against a real file (`data/taskflow.sqlite`, SQLite 3.51.2):

| Check | Result |
|---|---|
| `npm run db:migrate` | applies `001`–`005`; re-run is a no-op |
| `npm run db:seed` | created the administrator, bcrypt `$2a$` hash |
| `npm run db:seed:reference` | 6 roles, 53 permissions, 193 grants |
| `npm run db:seed:demo` | 4 departments, 3 teams, 7 users, 4 projects, 14 tasks, 5 dependencies, 5 time entries |
| `npm run db:verify` | 28 tables, 5 views, 20 triggers, 59 foreign keys, integrity ok, no NOT NULL gaps |
| `npm run db:schema` | 120 schema objects dumped from `sqlite_master` |
| Phase 2 integrity suite | 49/49 — FKs, CHECKs, uniques, triggers, cascades, rollback, joins, aggregates, views, EXPLAIN plans |
| Phase 1 API regression | 28/28 on the migrated schema — auth, legacy shapes, tasks, teams, comments, RBAC, IDOR, validation |
| `npm start` | boots, readiness reports `database.status = ok` with 28 tables |
| Unmigrated `DB_FILE` | exits 1 with "run `npm run db:migrate`" |
| Phase 1 API end-to-end (pre-Phase 2) | 53/53 checks (auth, RBAC, IDOR, validation, tasks, teams, comments, uploads, notifications, legacy shapes) |
| Deadline job | today + tomorrow reminders, deduplicated on a second run |
| Constraint mapping | concurrent duplicate email → one 201 + one 409 `DUPLICATE_ENTRY`, no 500, no SQL text leaked |
| Transaction helper | inserts rolled back on throw |

## 6. If you later outgrow SQLite

The schema is ordinary SQL. Moving to PostgreSQL means:

1. replace `backend/config/database.js` with a `pg` pool exposing the same five
   functions;
2. translate `AUTOINCREMENT` → `GENERATED … AS IDENTITY`, `TEXT` timestamps →
   `TIMESTAMPTZ`, `strftime(...)` → `now()`, `date('now')` → `CURRENT_DATE`,
   `CHECK (col IN (...))` → a real `ENUM` or keep the `CHECK`;
3. update `migrate.js`/`verify.js` introspection (`information_schema` instead of
   `pragma_*`);
4. map `23505`/`23503`/`23502` in `error-handler.js`.

No controller, service, validator, route or frontend file needs to change.
