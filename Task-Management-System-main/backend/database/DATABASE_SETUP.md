# TaskFlow Pro — Database setup and operations

SQLite is embedded: the database is **one file**, with no server, user or
password. Everything below is Windows PowerShell; bash equivalents are the same
commands without `Copy-Item`.

---

## 1. Prerequisites

| Requirement | Version |
|---|---|
| Node.js | ≥ 22.13 (verified on 24.14.0) — first release with unflagged `node:sqlite` |
| npm | ≥ 9 (verified on 11.16.0) |
| Disk | ~1 MB for the database plus WAL files while running |

No database driver is compiled and no database server is installed.

---

## 2. Environment variables

Add these to `.env` (copy `.env.example`):

| Variable | Default | Purpose |
|---|---|---|
| `DB_FILE` | `data/taskflow.sqlite` | Database file. Relative paths resolve from the project root, never the process CWD |
| `DB_BUSY_TIMEOUT_MS` | `5000` | How long a writer waits for the write lock |
| `SEED_ADMIN_EMAIL` | `admin@taskflow.local` | First administrator |
| `SEED_ADMIN_PASSWORD` | *(empty)* | Required by `npm run db:seed`; ≥ 8 chars |
| `SEED_DEMO_PASSWORD` | *(empty)* | Required by `npm run db:seed:demo`; ≥ 8 chars |
| `SEED_DEMO_FORCE` | `false` | Allow demo data in production |

`.env` is git-ignored. Never commit it. The demo password is not a production
credential; it only creates local demonstration accounts.

---

## 3. Fresh install

```powershell
cd "D:\OneDrive\Documents\Default Project\Task-Management-System-main"
npm install
Copy-Item .env.example .env
# edit .env: set JWT_SECRET, SEED_ADMIN_PASSWORD (and optionally SEED_DEMO_PASSWORD)

npm run db:migrate             # creates data/taskflow.sqlite and applies 001–005
npm run db:seed:reference      # roles/permissions already exist; adds the 53 permissions and 193 grants
npm run db:seed                # first administrator
npm run db:seed:demo           # OPTIONAL sample departments/teams/projects/tasks

npm run db:verify
npm start                      # http://localhost:5000
```

`db:migrate` is idempotent: a second run reports “nothing to do”. The ledger is
`schema_migrations`.

### What each migration does

| File | Content |
|---|---|
| `001_phase1_baseline.sql` | Phase 1 tables (users, teams, tasks, comments, attachments, notifications, tags, activity logs) |
| `002_phase2_enterprise_schema.sql` | 17 new tables, rebuilds `users`/`tasks`/`notifications`, adds columns and indexes |
| `003_phase2_business_rules.sql` | Trigger-enforced integrity (cycles, membership, last admin, append-only audit) |
| `004_phase2_reporting_views.sql` | 5 reporting views |
| `005_phase2_audit_immutability.sql` | Removes the audit actor FK so audit rows are truly append-only |

---

## 4. Upgrading an existing Phase 1 database

```powershell
# 1. Back up first (see §7)
npm run db:migrate
npm run db:seed:reference
npm run db:verify
```

The Phase 2 migration is additive apart from three table rebuilds (`users`,
`tasks`, `notifications`). Existing rows are copied by `INSERT … SELECT`; legacy
`admin`/`task_manager`/`viewer` roles and `todo`/`inprogress`/`done` statuses
remain valid, so the running Phase 1 API and frontend continue to work.

If `db:verify` reports a foreign-key violation, the migration transaction would
already have rolled back; re-run it and read the error. Do not hand-edit the
file.

---

## 5. Seeds

| Command | File | Idempotent | Creates |
|---|---|---|---|
| `npm run db:seed:reference` | `seeds/001_reference_data.sql` | yes (`INSERT OR IGNORE`) | 53 permissions, 193 role grants |
| `npm run db:seed` | `seed.js` | yes (refuses if an active admin exists) | first administrator only |
| `npm run db:seed:demo` | `seeds/002_demo_data.js` | yes (skips when projects exist) | departments, teams, 7 users, 4 projects, 14 tasks, dependencies, timesheets, notifications, approvals, audit rows |

Demo accounts (all use `SEED_DEMO_PASSWORD`):

| Email | Role |
|---|---|
| `org.manager@taskflow.local` | organization_manager |
| `pm@taskflow.local` | project_manager |
| `lead@taskflow.local` | team_leader |
| `dev1@taskflow.local`, `dev2@taskflow.local`, `design@taskflow.local` | employee |
| `viewer@taskflow.local` | viewer |

The administrator created by `db:seed` keeps the configured `SEED_ADMIN_EMAIL`
and role `admin` (the Phase 3 alias for `system_admin`).

> **Phase 2 boundary:** the Phase 1 middleware still uses its inline
> `admin`/`task_manager`/`viewer` permission map. Demo accounts with the new
> enterprise roles can sign in and read work assigned to them, but task/team
> management routes stay restricted to the legacy roles until Phase 3 reads
> `role_permissions`. Use the administrator for full functionality today.

---

## 6. Inspect and verify

```powershell
npm run db:verify     # tables, FKs, indexes, roles, views, triggers, integrity
npm run db:schema     # regenerates backend/database/schema.sql from the live DB
```

`db:verify` exits non-zero when a table, index, role, view or trigger is missing,
a NOT NULL guarantee is absent, `PRAGMA integrity_check` fails, or
`PRAGMA foreign_key_check` finds a violation.

Useful SQLite one-liners:

```powershell
# row counts
node -e "const{DatabaseSync}=require('node:sqlite');const d=new DatabaseSync('data/taskflow.sqlite');for(const t of d.prepare(\"SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'\").all())console.log(t.name,d.prepare('SELECT COUNT(*) n FROM \"'+t.name+'\"').get().n)"

# query plan
node -e "const{DatabaseSync}=require('node:sqlite');const d=new DatabaseSync('data/taskflow.sqlite');console.table(d.prepare('EXPLAIN QUERY PLAN SELECT id FROM tasks WHERE project_id=1 AND status=?').all('todo'))"
```

---

## 7. Backup and restore

The database file plus its WAL is the whole database. For a consistent online
copy, let SQLite write it:

```powershell
node -e "const{DatabaseSync}=require('node:sqlite');const d=new DatabaseSync('data/taskflow.sqlite');d.exec(\"VACUUM INTO 'backups/taskflow-2026-11-01.sqlite'\")"
```

Restore:

```powershell
Copy-Item backups\taskflow-2026-11-01.sqlite data\taskflow.sqlite -Force
Remove-Item data\taskflow.sqlite-wal, data\taskflow.sqlite-shm -ErrorAction SilentlyContinue
npm run db:verify
```

Do not copy a live `.sqlite`, `-wal` and `-shm` file independently while writes
are happening; copy all three or use `VACUUM INTO`.

---

## 8. Reset (development only)

```powershell
Stop-Process -Name node -ErrorAction SilentlyContinue   # ensure nothing holds the file
Remove-Item data\taskflow.sqlite, data\taskflow.sqlite-wal, data\taskflow.sqlite-shm -ErrorAction SilentlyContinue
npm run db:migrate
npm run db:seed:reference
npm run db:seed
```

This destroys all data. Take a backup first if it matters.

---

## 9. Authoring a migration

1. Create `backend/database/migrations/NNN_description.sql` (zero-padded, sorted
   by filename).
2. Use `CREATE TABLE IF NOT EXISTS` / `CREATE INDEX IF NOT EXISTS` for new
   objects.
3. To change a CHECK constraint or a column type, use the SQLite 12-step rebuild.
   The runner already disables foreign keys and runs `PRAGMA foreign_key_check`
   before committing; do **not** put `PRAGMA foreign_keys` inside the migration.
4. After the migration, run `npm run db:migrate`, `npm run db:seed:reference`
   (if reference data changed), `npm run db:schema`, and `npm run db:verify`.
5. Never edit an already-applied migration in a deployed environment; add a new
   one. The ledger records filenames, not checksums, so a changed file will not
   re-run.

Test a migration on a copy or a `DB_FILE` in the temp directory before running it
on the real database:

```powershell
$env:DB_FILE = "$env:TEMP\taskflow-migration-test.sqlite"
npm run db:migrate
```

---

## 10. Production notes

- **File location:** keep `data/` on local disk, not a network share. SQLite
  locking is unreliable on SMB/NFS.
- **Permissions:** the process user needs read/write on the database file and its
  directory (for `-wal`/`-shm`).
- **Backups:** schedule `VACUUM INTO` (or the SQLite backup API) and copy the
  result off-box. WAL files are transient.
- **Concurrency:** one writer at a time. WAL allows concurrent readers. Expect
  `SQLITE_BUSY` under sustained write load; the API maps it to `503` with a
  retry hint.
- **`PRAGMA synchronous=NORMAL`** with WAL is the documented durability/throughput
  trade-off. Use `FULL` if losing the last transaction on power loss is
  unacceptable.
- **Do not** run `ANALYZE` on every request; schedule it after bulk imports.
- **Never** expose the database file through the static server. `data/` is
  git-ignored and not mounted.

---

## 11. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `The database is not initialised: 28 table(s) missing` | Schema not created | `npm run db:migrate` |
| `SQLITE_BUSY` / HTTP 503 | Another writer holds the lock | Retry; raise `DB_BUSY_TIMEOUT_MS`; keep transactions short |
| `FOREIGN KEY constraint failed` | Bad id or a delete blocked by RESTRICT | Check the referenced row; deactivate users instead of deleting |
| `circular task dependency` | Edge would close a loop | Remove one edge; see query §8 in `SAMPLE_QUERIES.md` |
| `task has unfinished dependencies` | Completing a blocked task | Finish the prerequisite or record a waiver (`waived_by`, `waived_at`, `waiver_reason`) |
| `assignee is not a member of the project` | Assigning outside the project | Add the user to `project_members` first |
| `the project manager cannot be removed` | Membership delete/downgrade | Change `projects.manager_id` first |
| `cannot remove the last active administrator` | Deactivating/demoting the only admin | Promote another active admin first |
| `audit_logs is append-only` | UPDATE/DELETE on audit rows | Insert a compensating audit event instead |
| `database disk image is malformed` | Corruption / partial copy | Restore the latest `VACUUM INTO` backup; run `PRAGMA integrity_check` |
| `no such table` after a manual copy | Copied the DB without WAL, or wrong `DB_FILE` | Check `DB_FILE`; restore both files; re-run `db:verify` |

---

## 12. Where to read next

- `FINAL_ER_DIAGRAM.md` — entity relationships.
- `DATABASE_SCHEMA.md` — columns, constraints, rules, derivation formulas.
- `SCHEMA_DECISIONS.md` — why the schema looks like this.
- `INDEXING.md` — every index, its query and its EXPLAIN plan.
- `SAMPLE_QUERIES.md` — reporting and workflow SQL.
- `docs/DATABASE_SQLITE.md` — SQLite decision record and PostgreSQL path.
