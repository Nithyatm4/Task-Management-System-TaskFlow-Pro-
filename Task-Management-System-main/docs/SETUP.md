# TaskFlow Pro — Setup

Enterprise project and work management system. Node.js + Express + SQLite.

> **Read first:** `docs/EXISTING_SYSTEM_AUDIT.md` is the audit of the project as it
> was received (it used MySQL). `backend/docs/ARCHITECTURE.md` describes the
> redesigned backend. `docs/DATABASE_SQLITE.md` explains the move to SQLite.
> The Phase 2 schema is documented in `backend/database/` (ER diagram, table
> reference, decisions, indexing, sample queries, operations).
> `backend/docs/API.md` and `backend/docs/openapi.yaml` are the API contract.

---

## Prerequisites

| Requirement | Version |
|---|---|
| Node.js | ≥ 22.13 (verified on 24.14.0) |
| npm | ≥ 9 (verified on 11.16.0) |
| Database server | **none** — SQLite is embedded in Node |

Node 22.13 is the first release where `node:sqlite` is available without a CLI
flag. The application prints an `ExperimentalWarning` on Node versions that still
emit it; the npm scripts suppress it with `--disable-warning=ExperimentalWarning`.

---

## 1. Install

```powershell
cd "D:\OneDrive\Documents\Default Project\Task-Management-System-main"
npm install
```

There is no database driver to compile and no database to install.

## 2. Configure

```powershell
Copy-Item .env.example .env
```

Then edit `.env`:

| Variable | Required | Notes |
|---|---|---|
| `JWT_SECRET` | **yes** | ≥ 32 chars. Generate: `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"` |
| `DB_FILE` | no | default `data/taskflow.sqlite`. Relative paths resolve from the project root |
| `DB_BUSY_TIMEOUT_MS` | no | default `5000` — how long a writer waits for the file lock |
| `PORT` | no | default `5000` |
| `SEED_ADMIN_PASSWORD` | for seeding | ≥ 8 chars |
| `SEED_DEMO_PASSWORD` | for demo seeding | ≥ 8 chars; local development only |
| `EMAIL_ENABLED` | no | default `false`. When `false`, notifications are in-app only and every e-mail send is a logged no-op |
| `EMAIL_HOST`, `EMAIL_PORT`, `EMAIL_SECURE`, `EMAIL_USER`, `EMAIL_PASS`, `EMAIL_FROM` | for e-mail | required only when `EMAIL_ENABLED=true` (`EMAIL_HOST` is mandatory); the transport is verified at startup and failures never break a request |
| `AI_ENABLED` | no | default `false`. When `false`, no external AI provider is called: generation uses the deterministic local rule engine and results are labelled `local_rule_engine` (never presented as AI output) |
| `AI_PROVIDER`, `AI_API_BASE_URL`, `AI_API_KEY`, `AI_MODEL` | when `AI_ENABLED=true` | provider must be `openai-compatible`; base URL must be a valid http(s) URL; model and API key are required. The key is sent only in the provider Authorization header and never returned, logged, stored or committed |
| `AI_TIMEOUT_MS`, `AI_MAX_INPUT_CHARS`, `AI_MAX_OUTPUT_TOKENS`, `AI_MAX_TASKS_PER_GENERATION`, `AI_DAILY_REQUEST_LIMIT` | no | bounded defaults: `15000` ms, `12000` prompt chars, `1200` output tokens, `8` task suggestions per plan, `50` stored recommendations per user per UTC day (quota is checked before provider calls) |

The app **refuses to start** if a required variable is missing, and it tells you
which ones in one block. This is deliberate: the original build started happily
and then failed at request time.

`.env` and `data/` are git-ignored. Never commit either.

## 3. Create the schema

```powershell
npm run db:migrate
```

Creates the database **file** if it does not exist, applies every migration
(`001`–`008`), and records it in a `schema_migrations` ledger. Safe to re-run and
safe on an existing file.

The result is 30 tables, 5 reporting views and 20 triggers. Migration `007`
adds `project_milestones` for Phase 9; milestone approvals reuse the existing
`task_approvals` table. Migration `008` adds the `ai:review` grant for
`project_manager` on older databases and the `idx_ai_recommendations_requester`
index for recommendation quota/history lookups.

## 4. Seed

```powershell
npm run db:seed:reference   # permissions + role grants (idempotent)
npm run db:seed             # first administrator
npm run db:seed:demo        # OPTIONAL demo dataset
```

`db:seed` never prints the password it set (Phase 3 change: secrets stay in
`.env` via `SEED_ADMIN_PASSWORD`). Change the password after the first sign-in
if you seeded with a temporary value.

`db:seed:demo` needs `SEED_DEMO_PASSWORD` (≥ 8 chars). It creates departments,
teams, seven users covering every enterprise role except `system_admin`, four
projects, fourteen tasks (with subtasks and dependencies), timesheets, a running
timer, notifications, an approval and an AI recommendation. It refuses to run in
production unless `SEED_DEMO_FORCE=true`, and skips when projects already exist.

> The admin seed is the **only** way to obtain a `system_admin`. Public
> registration always produces a `viewer` — the original build let anonymous
> visitors pick `admin` from a dropdown, which was a complete takeover (see
> `SECURITY_AUDIT.md` SEC-01). Higher roles are granted afterwards by an
> administrator through User Management (`POST /api/v1/users`).

## 5. Start

```powershell
npm start          # production-style
npm run dev        # restarts on file change
```

Expected output:

```
  TaskFlow Pro · Enterprise Project & Work Management
  environment   development
  listening     http://localhost:5000  (port 5000)
  database      SQLite 3.51.2  ·  taskflow.sqlite
  file          …\Task-Management-System-main\data\taskflow.sqlite
  schema        30 tables  ·  6 ms
  uploads       …\Task-Management-System-main\uploads
  e-mail        disabled (in-app notifications only)
  realtime      Socket.IO /socket.io
  jobs          0 8 * * * (Asia/Kolkata)

  API           http://localhost:5000/api/v1
  Health        http://localhost:5000/api/health/ready
```

### Accounts, sessions and password resets (Phase 3)
* Registration (`/pages/register.html`) always creates a `viewer` account.
* Every sign-in creates a row in `user_sessions`; `GET /api/v1/auth/sessions`
  lists the caller's devices and each can be revoked, on the Profile page.
* "Forgot password" issues a **one-time** hashed token (60-minute TTL) and
  e-mails the reset link if SMTP is configured (`EMAIL_*` in `.env`); the token
  itself is deliberately never logged or returned, so without e-mail delivery a
  reset must be performed by an administrator via "Reset password".
* "Reset password" on a user card generates a single-use temporary password;
  that user must set a new password at next sign-in (`must_change_password`).
* Password changes, role changes and deactivation revoke the user's sessions
  immediately.

### Projects (Phase 4)

* Projects live at `/pages/projects.html` (dashboard stats, filters,
  create/edit modal, archive/restore) and `/pages/project-detail.html`
  (details, members with project roles, project tasks).
* Every project must have an active manager; managers are auto-added as the
  first member and cannot be removed until the manager changes.
* Access: managers/org/system admin see all projects; employees, team leaders
  and viewers only see projects where they are a member (`project:read:own`).
* Project progress is derived from tasks: completed ÷ non-cancelled,
  non-archived tasks, rounded (see `backend/docs/API.md`).

### Task management (Phase 5)

* `/pages/kanban.html` is the seven-column board (Backlog, To Do, In Progress,
  In Review, Blocked, Completed, Cancelled). Drag-and-drop calls
  `PATCH /api/v1/tasks/:id/status`; illegal moves are rejected by the server and
  snap back with the allowed transitions.
* `/pages/tasks.html` adds status/priority filters, derived progress and a
  start-date/estimate-aware create/edit modal.
* `/pages/task-detail.html` shows the lifecycle controls, subtask list with
  progress, dependencies with waive/remove actions, comments, attachments and
  activity. Completing a task with unfinished mandatory dependencies prompts an
  override reason (only users with `task:approve` can confirm).
* `/pages/task-templates.html` manages reusable task trees; "Use" opens the
  create page preselected so the parent task and subtasks are created atomically
  (`POST /api/v1/tasks/from-template`).
* Recurring tasks (`FREQ=DAILY|WEEKLY|MONTHLY[;INTERVAL=n]`) spawn their next
  occurrence automatically on completion. No external scheduler is needed.

### Time tracking and workload (Phase 6)

* `/pages/timesheets.html` is the employee workspace: week/month toggle, a live
  timer, manual entry modal, per-week entries with edit/delete while the sheet
  is draft or rejected, submission, and a manager queue for approve/reject.
* `/pages/workload.html` shows assigned/pending/overdue/high-priority counts,
  estimated vs available hours, a per-day week strip, task breakdown and an
  overload banner. Managers can filter by department/team; employees see only
  themselves.
* `/pages/time-reports.html` provides estimated vs actual, utilisation, time by
  project, time by task and weekly trends, with CSV export and date/project/
  employee filters.
* Capacity is `users.capacity_hours_per_week` (default 40) and is edited per
  user in User Management. Workload spreads task estimates across working days
  and warns when the selected week exceeds capacity; no schema change was
  needed because Phase 2 already created the time tables.

### Notifications and collaboration (Phase 7)

* `/pages/notifications.html` is the notification centre: history with unread /
  type filters, mark-read / mark-all / delete, live stats and a per-event
  in-app / e-mail preference grid.
* The bell in the top bar shows the unread count; clicking a notification opens
  the related task. Toasts appear bottom-right for live events.
* Task detail supports one-level comment replies and `@email` mentions. A
  mention only notifies users who can already read the task.
* The Approvals card on task detail lets the assignee request approval (with an
  optional note and a nominated approver) and lets the nominated approver
  approve or reject with an optional decision comment. The default approver is
  the project manager, then the task creator, then an active system admin.
* Tasks, Kanban and project pages refresh automatically on `task:updated`,
  `comment:new` and `project:updated` socket events — no polling or manual
  reload needed.
* `EMAIL_ENABLED=false` keeps everything in-app; enabling SMTP adds e-mail for
  assignments, deadline reminders, mentions, approvals and important project
  updates, with retry/backoff and deduplication.

### Analytics and reporting (Phase 8)

* `/pages/analytics.html` (sidebar → **Analytics**) has five tabs:
  * **Overview** — organization dashboard: total/active/completed projects,
    total/pending/overdue tasks, overall project performance and the task
    status distribution.
  * **Projects** — completion percentage, completed vs pending, delayed tasks,
    average completion time and a 30-day completion trend per project, with
    status/search filters and pagination.
  * **Employees** — workload, completion rates, overdue assignments,
    estimated vs actual hours and workload share. Users without an
    organization-wide reporting permission see only their own row.
  * **Teams** — team completion rates, workload, project participation and
    task status distribution (managers and team leaders).
  * **Reports** — five reports (projects, employee workload, timesheets,
    overdue tasks, team performance), each downloadable as CSV, Excel or PDF.
    Downloads need the `report:export` permission.
* All analytics respect the existing role permissions: employees see their own
  numbers, managers see the organization.

### Approvals and audit (Phase 9)

* The project detail page (`/pages/project-detail.html?id=…`) now has a
  **Milestones** card. Project managers create milestones and request sign-off;
  the nominated approver approves or rejects with a note; a rejected milestone
  can be resubmitted. Completion is never set directly — the status changes to
  `completed` only when the approval is approved.
* Default approver chain: project manager → project creator → active
  administrator. Self-approval is refused. Only the nominated approver may
  decide, even if another user holds `approval:decide`.
* `/pages/audit.html` (sidebar → **Admin** → **Audit & Approvals**) is gated by
  `audit:read` (system administrators and organization managers):
  * **Audit log** — filter by action, entity type, actor id, entity id and date;
    each row shows old/new values and its chain hash. **Verify integrity**
    recomputes the SHA-256 chain and reports any broken record.
  * **Approvals** — unified history for tasks, projects, milestones and
    timesheets, filterable by entity, status and date. Project managers with
    `approval:decide` can open this tab without seeing the governance log.
  * **Summary** — total events, privileged-event counts, events by action, top
    actors and their roles for a date range.
* Task create/update/reassign/deadline/delete, task approvals, milestone
  lifecycle and explicit role changes are all written to the hash-chained
  `audit_logs` trail in addition to the human-readable activity feed.

### AI assistant (Phase 10)

* `/pages/ai-assistant.html` (sidebar → **AI Assistant**, visible with `ai:use`
  or `ai:review`) shows the active mode/source, limits and today's quota, then
  provides generation forms, a filterable recommendation history and a
  detail/review/apply panel. People without `ai:review` can only view
  recommendations visible to them.
* Contextual actions are embedded in `/pages/project-detail.html` (generate a
  task plan, project summary or deadline risk analysis for that project) and
  `/pages/task-detail.html` (recommend a priority for that task). They use the
  same review panel and permission gates.
* Human-in-the-loop: every generated recommendation starts `Pending human
  review`; a reviewer records an optional note and accepts or rejects it once.
  Accepting changes no data. Accepted task plans let the reviewer tick selected
  suggestions and click Apply to create tasks/subtasks/dependencies in one
  transaction; accepted priority recommendations have a separate Apply button.
  Applying twice is refused and failed transactions roll back completely.
* Advisory results (deadline risk, workload, project summary) can be reviewed
  but never applied. Workload recommendations never reassign anyone.
* Honest sourcing: with `AI_ENABLED=false` (default) results show **Local rule
  engine — not AI** (`local_rule_engine`). With an external provider configured
  results show **External AI output**; deadline risk still displays
  **Rule-based indicators** (deterministic, not AI) separately from **AI
  predictions**, and an unconfigured provider shows AI predictions as not
  generated.
* Provider errors (`AI_PROVIDER_ERROR`, `AI_PROVIDER_TIMEOUT`,
  `AI_INVALID_RESPONSE`, `AI_RESPONSE_TOO_LARGE`), oversized inputs
  (`AI_INPUT_TOO_LARGE`, `422`) and the daily quota
  (`AI_DAILY_LIMIT_REACHED`, `429`) are shown as safe messages in the UI. No
  prompt, raw provider output or API key is stored in the database or logs.

Open <http://localhost:5000> and sign in with the seeded account.

If the schema is missing the process exits with:

```
  The database is not initialised: 28 table(s) missing.
  Run `npm run db:migrate`, then start the server again.
```

## 6. Verify

```powershell
npm run db:verify
```

Prints engine and file, journal mode, tables with row counts, foreign keys,
expected indexes, the six roles, permission/grants counts, reporting views,
business-rule triggers, NOT NULL coverage, account counts, hash formats and the
result of `PRAGMA integrity_check` / `PRAGMA foreign_key_check`. Exits non-zero
if anything is wrong.

```powershell
curl http://localhost:5000/api/health/ready
```

`200` when the database file is readable and the schema is complete; `503` with
`missingTables` when it is not.

---

## Scripts

| Script | Purpose |
|---|---|
| `npm start` | start the server |
| `npm run dev` | start with `node --watch` |
| `npm run db:migrate` | create/upgrade the schema |
| `npm run db:seed` | create the initial administrator |
| `npm run db:seed:reference` | seed permissions and role grants |
| `npm run db:seed:demo` | opt-in demo dataset |
| `npm run db:schema` | regenerate the consolidated `schema.sql` |
| `npm run db:verify` | report schema, indexes, roles, views, triggers and integrity |
| `npm run check` | syntax-check and load the app without opening a port |

---

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `✖ Invalid environment configuration` | `.env` missing or incomplete | the message lists every missing variable |
| `startup.schema_incomplete` | migration not run | `npm run db:migrate` |
| `startup.database_unreachable` | `DB_FILE` directory is not writable, or the file is read-only | check the path and file permissions |
| `SQLITE_BUSY` / `503 DATABASE_UNAVAILABLE` | another process holds the write lock longer than `DB_BUSY_TIMEOUT_MS` | usually a second `npm start`; stop it, or raise the timeout |
| `SQLITE_CANTOPEN` | the parent directory does not exist and cannot be created | point `DB_FILE` at a writable location |
| Login returns `401` for a known-good account | legacy rows whose hash is not bcrypt | `npm run db:verify` reports the offending hash prefixes; reset those passwords |
| `429 Too many attempts` | auth rate limiter | wait for the window, or raise `AUTH_RATE_LIMIT_MAX` |
| Upload rejected with `415` | extension not on the allow-list, or content does not match the extension | the message names the detected family |
| `EADDRINUSE` on 5000 | port taken | change `PORT` |

---

## Layout

```
Task-Management-System-main/
├── backend/                  redesigned modular monolith
│   ├── server.js             bootstrap
│   ├── app.js                Express assembly
│   ├── config/ modules/ middleware/ services/ jobs/ utils/ validators/
│   ├── database/             migrations, seeds, migrate/seed/verify/schema, docs
│   └── docs/                 API.md, openapi.yaml, ARCHITECTURE.md, MIGRATION.md
├── frontend/                 unchanged static UI (runs against /api)
├── database/schema.sql       original MySQL DDL, kept for reference
├── data/                     SQLite database file (git-ignored)
├── docs/                     Phase 0 audit + database decision record
├── archive/                  pristine copy of the original backend + database
├── uploads/                  runtime attachments (git-ignored)
├── package.json
├── .env.example
└── .gitignore
```

## Backups

The entire database is one file (`data/taskflow.sqlite`) plus its write-ahead log
while the server is running. For a consistent copy while the app is running:

```powershell
node -e "const {DatabaseSync}=require('node:sqlite'); const db=new DatabaseSync('data/taskflow.sqlite'); db.exec(\"VACUUM INTO 'data/backup.sqlite'\"); db.close();"
```

Or stop the server and copy `taskflow.sqlite` (the `-wal` and `-shm` files are
transient). See `docs/DATABASE_SQLITE.md`.

## Security notes for operators

- Serve behind TLS. The API is bearer-token based and the token is as sensitive as
  the password.
- Set `CORS_ORIGINS` to your real origin list when the frontend is hosted
  separately.
- The SQLite file contains password hashes and all business data. Restrict it to
  the account that runs the service; it is never served by the HTTP layer.
- `EMAIL_ENABLED=false` is safe: notifications stay in-app.
- `AI_ENABLED=false` is safe and default: the assistant uses only the local
  deterministic rule engine. When enabling an external provider, keep
  `AI_API_KEY` only in `.env` (never in frontend code or commits), use an
  https `AI_API_BASE_URL`, and keep the input/output/timeout/daily-quota bounds
  configured. Only authorised, trimmed project/task context is sent; prompts,
  raw outputs and keys are not written to audit or application logs.
- Treat generated AI output as untrusted input until validated: schema and
  semantic validation run before storage, and nothing is saved or applied
  without explicit human review and an Apply action.
- Rate limits default to 300 requests / 15 min / IP, and 10 failed auth attempts /
  15 min / IP. Tune with the `RATE_LIMIT_*` variables.
- Uploads are capped at 10 MB and validated by content, but they are still
  untrusted bytes. Keep `UPLOAD_DIR` outside the web root in production and serve
  through a reverse proxy that enforces `Content-Disposition`.
