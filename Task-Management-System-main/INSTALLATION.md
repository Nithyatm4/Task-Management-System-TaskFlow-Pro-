# Installation Guide

TaskFlow Pro 3.0 is a Node.js + Express + SQLite application. The backend and
static frontend run from one Node process; SQLite is embedded through Node's
built-in `node:sqlite`, so there is no database server, database user or
database password to install.

> For Linux production hosting, HTTPS, backups and monitoring use
> [`DEPLOYMENT_GUIDE.md`](DEPLOYMENT_GUIDE.md). The short local/operator setup
> reference remains in [`docs/SETUP.md`](docs/SETUP.md).

---

## 1. Prerequisites

| Requirement | Minimum / verified |
|---|---|
| Node.js | **>= 22.13** (`node:sqlite` built in; verified on **v24.14.0**) |
| npm | >= 9 (verified on **11.16.0**) |
| Operating system | Windows 10/11, Linux or macOS |
| Disk space | ~100 MB for dependencies plus database/uploads/backups |
| Database server | **none** — SQLite file is created by migrations |

Check versions:

```powershell
node --version
npm --version
```

If Node is older than 22.13, upgrade it before continuing. `node:sqlite` is not
available in older releases. The npm scripts pass
`--disable-warning=ExperimentalWarning` so Node 22–24 does not print the SQLite
experimental warning on every command.

---

## 2. Get the application and install dependencies

From the repository root:

```powershell
cd Task-Management-System-main
npm install
```

This installs Express, jsonwebtoken, bcryptjs, zod, multer, helmet, cors,
express-rate-limit, socket.io, nodemailer, node-cron, dotenv. There are no native
database drivers to compile. For a reproducible CI install use `npm ci`.

---

## 3. Create configuration

Copy the development template:

```powershell
Copy-Item .env.example .env
```

Linux/macOS:

```bash
cp .env.example .env
```

Edit `.env` and set at least:

| Variable | Required | Notes |
|---|---|---|
| `JWT_SECRET` | **yes** | At least 32 characters. Generate a random value: `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"` |
| `DB_FILE` | no | Default `data/taskflow.sqlite`; relative paths resolve from the project root |
| `PORT` | no | Default `5000` |
| `APP_URL` | no | Default `http://localhost:5000`; must be **https://** when `NODE_ENV=production` |
| `UPLOAD_DIR` | no | Default `uploads/` next to the project; write access is required |
| `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` | for first seed | Used once by `npm run db:seed`; password must be at least 8 characters. The seed output does not print the password |
| `SEED_DEMO_PASSWORD` | optional demo | Required only by `npm run db:seed:demo`; never enable demo data in production |
| `EMAIL_ENABLED` | no | Default `false`; when enabled set `EMAIL_HOST` (usually also user/password/from) |
| `AI_ENABLED` | no | Default `false`; deterministic local rule engine. When `true` set `AI_PROVIDER=openai-compatible`, `AI_API_BASE_URL`, `AI_API_KEY` and `AI_MODEL` |
| `CORS_ORIGINS` | no | Comma-separated explicit origins. Empty = same origin (`APP_URL`) only |

`.env`, `.env.*` (except the two example templates), `data/`, `uploads/`,
`logs/` and `backups/` are git-ignored. Never commit real credentials.

Validate configuration before starting:

```powershell
npm run env:check
```

---

## 4. Create and populate the database

Run these from the project root in order:

```powershell
npm run db:migrate            # creates data/taskflow.sqlite
npm run db:seed:reference     # 6 roles, 53 permissions, role grants
npm run db:seed               # first system administrator from SEED_ADMIN_* variables
npm run db:seed:demo          # OPTIONAL local demo data (needs SEED_DEMO_PASSWORD)
npm run db:verify             # schema, indexes, views, triggers, FKs, integrity
```

What to expect:

* `db:migrate` is idempotent. It applies migrations `001`–`008` in a transaction
  each and records them in `schema_migrations`; on a new file it reports
  `applied 8 new migration(s) of 8`.
* `db:seed:reference` reports `roles 6`, `permissions 53`, `grants 194`.
* `db:seed` creates the only initial `system_admin`. Public registration can
  create **viewer** accounts only.
* `db:seed:demo` creates sample departments, teams, eight non-admin users, four
  projects, tasks, dependencies, time entries and an AI recommendation. It
  refuses to run when `NODE_ENV=production` unless `SEED_DEMO_FORCE=true`.
* `db:verify` prints tables, indexes, views, RBAC roles, triggers and finishes
  with `Verification complete — no problems found`. On a freshly seeded database
  there are 30 tables (including `schema_migrations`) and 5 reporting views.

The demo accounts use `SEED_DEMO_PASSWORD` from `.env` (for example the seeded
`pm@taskflow.local` project manager). The initial administrator is whatever was
configured in `SEED_ADMIN_EMAIL`. Change temporary passwords after first sign-in.

---

## 5. Run the application

Development / local single process:

```powershell
npm start        # starts backend/server.js on http://localhost:5000
npm run dev      # restarts on file changes (Node --watch)
```

Open <http://localhost:5000> in a browser. The Express process serves:

* the static frontend (`/`, `/pages/*`, `/assets/*`)
* the canonical API at `/api/v1`
* the compatibility API used by the shipped frontend at `/api`
* Socket.IO realtime notifications at `/socket.io`
* liveness/readiness at `/api/v1/health` and `/api/v1/health/ready`

Expected startup: configuration validation, database probe (schema complete),
optional SMTP verification, HTTP listen, background job scheduling, then a
banner with environment, port, database file, schema table count and upload
directory. Stop with `Ctrl+C`; shutdown closes Socket.IO, the HTTP server and
the SQLite handle cleanly.

---

## 6. Verify the installation

```powershell
npm run check       # syntax checks + load the app without binding a port
npm run db:verify   # database schema/data integrity
npm test            # isolated tests; uses temp SQLite files, not your real data
```

If the server is running, also check readiness:

```powershell
npm run health:check
```

`npm test` is safe alongside a development database: every test process creates
its own temporary database, upload directory, random test JWT secret and
ephemeral loopback port. If Chrome or Edge is installed, the suite also runs a
real-browser smoke test for login, forgot-password and reset-password pages;
otherwise that single test is skipped. Set `BROWSER_PATH` (or `CHROME_PATH`) to
an explicit Chromium-based executable to enable it. See
[`TESTING_REPORT.md`](TESTING_REPORT.md) for the latest recorded results.

---

## 7. First-sign-in checklist

1. Sign in with the seeded administrator.
2. Open **Profile** → change the temporary password.
3. Create departments/teams and invite or create users with appropriate roles
   (public registration only ever creates viewers).
4. Create projects, add members and assign project managers.
5. Create tasks, subtasks and dependencies; assign work.
6. Optionally enable SMTP/AI after setting the corresponding environment keys
   and restarting.
7. For production, follow [`DEPLOYMENT_GUIDE.md`](DEPLOYMENT_GUIDE.md) instead
   of exposing this local process directly.

---

## 8. Troubleshooting

| Symptom | Cause / fix |
|---|---|
| Startup prints `Invalid environment configuration` | `npm run env:check` shows exact variable; generate `JWT_SECRET`, fix `APP_URL`/`CORS_ORIGINS` or AI/SMTP values. In production `APP_URL` must be `https://` and placeholder/weak secrets are rejected |
| `No such module "node:sqlite"` | Node is older than 22.13; upgrade Node |
| `The database is not initialised: N table(s) missing` | Run `npm run db:migrate`; confirm `DB_FILE` points to the intended file |
| `SQLITE_BUSY` / database locked | Another process holds the write lock beyond `DB_BUSY_TIMEOUT_MS`; close stray processes, avoid putting the DB file on a network share, increase timeout if needed |
| `EADDRINUSE` | Port `5000` already in use; set a different `PORT` or stop the conflicting process |
| Cannot write uploads | Create `UPLOAD_DIR` and grant write permission to the service user; check the startup banner path |
| `npm run db:seed` says an administrator exists | By design refuses duplicate admin seed; use the existing admin or manage users in the app |
| Demo seed refuses in production | Expected safety guard; do not force demo data in production |
| Forgotten admin password | There is no CLI reset for admin; restore from backup or reset via a controlled SQLite maintenance procedure with a newly generated bcrypt hash. Do not copy hashes from untrusted sources |

---

## 9. Related documents

* [`README.md`](README.md) — overview and document index
* [`ARCHITECTURE.md`](ARCHITECTURE.md) — how the components fit together
* [`DATABASE_DOCUMENTATION.md`](DATABASE_DOCUMENTATION.md) — schema and operations
* [`API_DOCUMENTATION.md`](API_DOCUMENTATION.md) — API examples
* [`USER_GUIDE.md`](USER_GUIDE.md) — feature usage by role
* [`TESTING_REPORT.md`](TESTING_REPORT.md) — tests, results and limitations
* [`DEPLOYMENT_GUIDE.md`](DEPLOYMENT_GUIDE.md) — production hosting
* [`docs/SETUP.md`](docs/SETUP.md) and [`backend/docs/API.md`](backend/docs/API.md) — deeper canonical references
