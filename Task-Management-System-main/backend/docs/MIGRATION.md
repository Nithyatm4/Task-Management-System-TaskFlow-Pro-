# TaskFlow Pro — Phase 1 Migration Notes

What changed between the audited original and this build, why, and how to run the
old frontend against the new backend.

## 1. What was preserved

| Preserved | Detail |
|---|---|
| Framework | Node.js + Express 4 + SQLite (`node:sqlite`) + JWT + bcrypt-family hashing |
| API paths | Every original path still resolves under `/api/*` |
| Response shapes | Legacy mount returns exactly what the old controllers returned (bare arrays, `{ message }`, `{ success, notifications, unread }`) |
| Frontend | `frontend/` was **not modified**. It runs against the new backend unchanged. |
| Database | Every original table, column, key and index is reproduced; changes are additive only. The dialect is SQLite (see `../../docs/DATABASE_SQLITE.md`). |
| Behaviour | Same role names, same flows, same e-mail/notification fan-out |

## 2. What was moved

Nothing was deleted. The originals are preserved byte-for-byte:

| Archive path | Contents |
|---|---|
| `archive/superseded/backend/` | the 14 original backend files, moved aside after confirming nothing in the new code references them |
| `archive/original/database/schema.sql` | the original DDL |

The check that cleared them for removal:

```powershell
Select-String -Path backend\app.js,backend\server.js,backend\modules\*\*.js,`
  backend\middleware\*.js,backend\services\*.js,backend\jobs\*.js,`
  backend\config\index.js,backend\config\database.js,backend\utils\*.js,`
  backend\validators\*.js `
  -Pattern "config/db\.config|config/email\.config|/routes/|/controllers/|auth\.middleware|upload\.middleware"
# → no matches
```

| Original | New location |
|---|---|
| `backend/config/db.config.js` | `backend/config/database.js` |
| `backend/config/email.config.js` | `backend/services/email.service.js` |
| `backend/controllers/auth.controller.js` | `backend/modules/auth/auth.{controller,service,repository,validation}.js` |
| `backend/controllers/task.controller.js` | `backend/modules/tasks/*` |
| `backend/controllers/user.controller.js` | `backend/modules/users/*` |
| `backend/controllers/team.controller.js` | `backend/modules/teams/*` |
| `backend/controllers/notification.controller.js` | `backend/modules/notifications/*` |
| `backend/middleware/auth.middleware.js` | `backend/middleware/{auth,authorize}.js` |
| `backend/middleware/upload.middleware.js` | `backend/middleware/upload.js` + `backend/services/storage.service.js` |
| inline cron in `server.js` | `backend/jobs/deadline-reminder.job.js` |
| `database/schema.sql` | `backend/database/migrations/001_phase1_baseline.sql` (superset) |

## 3. Behavioural changes the frontend can observe

These are intentional. Each one either fixes a bug or closes a security hole, and
each is listed here because a passing click-through test is not proof that
behaviour is unchanged.

| Change | Old behaviour | New behaviour | Why |
|---|---|---|---|
| Registration role | body's `role` accepted, including `admin` | forced to `viewer` | SEC-01, account takeover |
| `DELETE /users/:id` | hard delete, cascades to every task the user created | sets `is_active = 0` | SEC-10, irreversible data loss |
| Deactivated user | kept working until the JWT expired | locked out on the next request | SEC-05/SEC-11 |
| `PUT /users/:id` | wrote `name`, `role`, `is_active` unconditionally (a partial update nulled `name` → 500) | partial update, only supplied fields | BUG-24, SEC-13 |
| `PUT /users/:id` with `role` outside the enum | driver error → 500 | `422 VALIDATION_ERROR` | SEC-13 |
| Role changes on self / last admin | allowed, platform could be locked out | `400 SELF_DEMOTION` / `409 LAST_ADMIN` | availability |
| `PATCH /tasks/:id/status` | any token holder could move any task | creator/assignee, manager or admin only | SEC-03 |
| `GET /tasks/:id`, comments, attachments | any token holder, any id | creator/assignee, manager or admin; otherwise **404** | SEC-04 |
| Unknown `/api/*` route | `200 text/html` (the login page) | `404` JSON | BUG-09 |
| `POST /tasks` with `status` | silently ignored, always `todo` | honoured | BUG-05 |
| `GET /users` for a `task_manager` | `403` → empty assignee dropdown | `GET /users/assignable` returns active users | BUG-04 |
| Assignment e-mail | fire-and-forget, unescaped | escaped, awaited, failure logged | SEC-06 (mail side) |
| Deadline cron | UTC day boundary, no de-duplication | DB clock, per-user/task/day de-duplication, overlap guard | BUG-31 |
| Upload of `x.html` with `Content-Type: image/png` | stored as `.html`, served as `text/html` | `415 UNSUPPORTED_FILE_TYPE` | SEC-02 |
| Uploaded file download | inline, browser-inferred type | forced `attachment`, `nosniff`, sandbox CSP | SEC-02/SEC-09 |
| Error bodies | `{ message, error: <raw driver message> }` | `{ success:false, error:{ code, message }, requestId }` | SEC-12 |
| Login / register | unlimited attempts | 10 failures / 15 min / IP | SEC-08 |
| `GET /api/health` | always `ok` | unchanged for compatibility; `GET /api/health/ready` probes the database | BUG-19 |
| `GET /tasks?sort=&order=` | validated, then silently ignored — always newest-first | honoured; the sort key is resolved through a fixed column map | sorting never worked |

### Two API-shape notes

- `GET /api/users/notifications/all` still returns a **bare array** — `layout.js`
  calls `.filter()` on it and would break on an envelope.
- `GET /api/users` still returns a **bare array** — `admin-dashboard.html`
  iterates it directly.

Both are asserted by the legacy adapters in the controllers.

## 4. Database migration

```powershell
npm run db:migrate
```

SQLite is embedded, so there is no server, no credentials and no `CREATE
DATABASE`. `backend/database/migrate.js`:

1. opens the file named by `DB_FILE`, creating `data/taskflow.sqlite` (and its
   directory) on a fresh checkout;
2. creates the `schema_migrations` ledger;
3. applies each unapplied `migrations/*.sql` in filename order, inside a
   transaction together with its ledger row, and records it.

The migration is safe on a populated database:

- every table is `CREATE TABLE IF NOT EXISTS`;
- every index is `CREATE INDEX IF NOT EXISTS` (SQLite supports the guard
  natively, so the `information_schema` dance MySQL required is gone);
- `NOT NULL` and `CHECK` constraints are part of the initial definition, so the
  NULL-repair pass the MySQL version needed is unnecessary;
- **no column is dropped, renamed or retyped destructively**; no `DELETE`.

The dialect translation (ENUM → CHECK, `AUTO_INCREMENT` → `AUTOINCREMENT`,
`ON UPDATE CURRENT_TIMESTAMP` → explicit `updated_at`, `FIELD()` → `CASE`,
`CURDATE()` → `date('now')`, `INSERT IGNORE` → `INSERT OR IGNORE`, timestamp
formatting) is documented in `../../docs/DATABASE_SQLITE.md` §2.

### Residual risk after Phase 2

`tasks.created_by` is now `ON DELETE SET NULL` (Phase 2 rebuild), so deleting an
author no longer destroys their tasks. Two cascades remain:

- `activity_logs.user_id` → `users.id` — the legacy Phase 1 feed; the audit trail
  that matters is `audit_logs`, which has no foreign key and is append-only.
- `attachments.uploaded_by` → `users.id` — removing the uploader removes their
  attachment rows.

Both are unreachable through the API today because `DELETE /users/:id`
deactivates rather than deletes. Changing them requires another table rebuild;
they are tracked in `../../docs/DATABASE_AUDIT.md` §8 and are safe to fix in a
later migration when attachments/activity retention is specified.

### `tasks.tags`

The comma-separated `tasks.tags` column is retained for compatibility (the old
frontend sends and renders it). The normalised `tags` / `task_tags` tables exist
and are indexed. The API accepts `tags` as a string today and returns it split
into an array in the v1 shape; Phase 5 writes both representations while the
legacy column is retired.

## 5. Seed

```powershell
npm run db:seed
```

Creates one administrator from `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD`, and
refuses to run when an active administrator already exists. This replaces the
original bootstrap path, which was "public registration accepts `admin`".

## 6. Verifying the migration

```powershell
npm run db:verify
```

Reports engine and file, journal mode, table inventory with row counts, foreign keys,
the indexes this migration adds, account counts, hash formats, `integrity_check` and
`foreign_key_check`. If any existing hash is not bcrypt, those accounts cannot sign
in until their password is reset — the report says so explicitly rather than letting
it surface as a mysterious `401`.

## 7. Frontend migration path (Phase 2, not done here)

The legacy mount exists so the frontend can be migrated page by page:

1. Point `frontend/assets/js/api.js` at `/api/v1` and read `json.data`.
2. Escape every interpolation (SEC-06) — 13 `innerHTML` sites.
3. Retire `users.html`, `sidebar.js`, `utils.js`, `kanban.css`, `admin.css`.
4. Add the team detail page now that `GET /teams/:id` exists (BUG-11).
5. Replace the 30-second full-list notification poll with
   `GET /notifications/unread-count` (BUG-32).

When step 1 is complete, delete the legacy mount in `backend/app.js` (three lines)
and every `legacy:` adapter becomes dead code that can be removed per module.
