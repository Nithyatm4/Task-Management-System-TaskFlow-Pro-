# TaskFlow Pro — Task Management System

**Release 3.0.0** · [Installation](INSTALLATION.md) ·
[User Guide](USER_GUIDE.md) · [API](API_DOCUMENTATION.md) ·
[Deployment](DEPLOYMENT_GUIDE.md) · [Testing Report](TESTING_REPORT.md)

## Overview

TaskFlow Pro is a project and work management system: tasks with priorities,
deadlines, statuses, teams, assignments, comments, attachments, notifications,
activity history and role-based access control.

It began as a student DBMS project and was rebuilt in phases:

1. **Phase 0** — a non-destructive audit of the original code (see `docs/`).
2. **Phase 1** — a modular-monolith backend with layered modules, validation,
   centralised error handling, structured logging, rate limiting and an OpenAPI
   contract, while keeping the existing static frontend working unchanged.
3. **Phase 2** — the enterprise relational schema: 28 tables, 5 reporting views,
   trigger-enforced integrity, versioned migrations, reference and demo seeds,
   and full database documentation (`backend/database/`). The backend keeps
   running against the expanded schema through compatibility aliases; Phase 3
   onwards consumes the new tables.
4. **Phase 3** — authentication, users and organization management: six
   canonical roles driven by `role_permissions`, server-side sessions bound to
   JWTs, one-time password resets, hash-chained audit trail, departments module
   and the first `/api/v1` frontend pages (login, register, users,
   departments, teams, profile).
5. **Phase 4** — project & workspace management: `/api/v1/projects` with
   CRUD + archive/restore, manager/membership management with escalation
   guards, a member-scoped visibility model, derived task progress and a
   projects dashboard (`/projects/stats`); frontend `projects.html` and
   `project-detail.html` with create/edit modals, member management and
   `project_id` support in the tasks module.
6. **Phase 5** — advanced task management: a server-enforced seven-state
   lifecycle with `completed_at` bookkeeping, one-level subtasks with derived
   parent progress, finish-to-start dependencies (cycle prevention, completion
   blocking, authorised waivers), reusable task templates applied atomically,
   recurring tasks that spawn their next occurrence, and a seven-column Kanban
   board with drag-and-drop, filters and overdue/subtask indicators.
7. **Phase 6** — employee workload and time tracking: start/stop timers,
   manual entries, weekly and monthly timesheets with submit/approve/reject,
   configurable per-user capacity, working-day workload allocation with
   overload warnings, and five workforce reports (estimated vs actual,
   utilisation, project, task and weekly trends).
8. **Phase 7** — notifications and collaboration: per-event in-app/e-mail
   preferences with deduplication, `@email` mentions, one-level comment replies,
   a task approval workflow, a Socket.IO realtime channel (authorised like HTTP,
   server-push only) and an idempotent deadline reminder job.
9. **Phase 8** — analytics and reporting: organization dashboard, per-project
   completion/delay/trend analytics, employee workload and completion rates,
   team performance, five exportable reports (CSV, Excel and PDF downloads) —
   all scoped by the existing permission model with no new tables.
10. **Phase 9** — approval and audit management: project milestones that are
    completed only through an approval decision (manager → creator → admin, no
    self-approval, rejection with resubmission), a tamper-evident hash-chained
    audit trail with integrity verification, a unified approval history and an
    administrator audit dashboard.
11. **Phase 10** — AI assistant with human approval: task-plan generation
    (tasks, subtasks, descriptions, dependencies, estimates, priorities),
    priority recommendations with explanations, deadline risk analysis that
    keeps deterministic rule indicators separate from optional external AI
    predictions, advisory-only workload suggestions and project summaries. A
    dedicated assistant page plus contextual actions on project and task detail
    pages; every generation is stored pending review and no task is created,
    changed or reassigned until a reviewer explicitly accepts and applies it.
12. **Phase 11** — quality, security and production deployment preparation:
    isolated real-SQLite test harness and unit/integration/security/performance
    suites (including an external-AI mock provider), fixes for defects found
    during testing (missing-upload 404 handling, same-origin-only default CORS,
    stricter production environment validation), online SQLite backup and
    health-monitor scripts, systemd/nginx deployment templates, production
    environment template and the complete documentation set (installation,
    architecture, database, API, user guide, testing report, deployment guide).

Follow-up hardening after Phase 11 upgraded `zod` to v4, `nodemailer` to v11
and `node-cron` to v4 (clearing the remaining dependency advisories), added the
missing reset-password page, fixed the forgot-password form's return to sign-in,
and added upgrade-compatibility plus real-browser smoke tests.

The original MySQL target has been replaced by **SQLite** so the system runs with
no database server, no credentials and no setup beyond `npm install`. The reasoning
and the full dialect mapping are in `docs/DATABASE_SQLITE.md`.

---

## Features

* JWT authentication bound to live server-side sessions (`user_sessions` via
  the token `jti`), with liveness/revocation checks on every request
* Six-role enterprise model (`system_admin`, `organization_manager`,
  `project_manager`, `team_leader`, `employee`, `viewer`) stored canonically and
  authorised from `role_permissions`; legacy `admin`/`task_manager` inputs are
  normalised transparently
* Password lifecycle: self-service change, one-time hashed reset tokens
  (`password_reset_tokens`), admin-generated temporary passwords, forced change
  on first sign-in, per-device session listing and revocation
* Tasks: create, edit, reassign, start/due dates, estimates and a
  server-enforced seven-state lifecycle (`backlog`, `todo`, `inprogress`,
  `in_review`, `blocked`, `completed`, `cancelled`) with legal-transition
  checks, `completed_at` bookkeeping and the `done` alias normalised to
  `completed` (Phase 5)
* Seven-column Kanban board with drag-and-drop status changes, project /
  assignee / priority / search filters, overdue highlighting and subtask
  progress indicators (Phase 5)
* Projects, project membership and project roles, with database-enforced
  manager membership — now behind `/api/v1/projects` with member-scoped
  visibility, escalation guards, archive/restore and task-derived progress
  (Phase 4)
* One-level subtasks whose completion drives the parent's `progress`, plus
  finish-to-start dependencies with circular-dependency prevention, completion
  blocking and audited waivers for users with `task:approve` (Phase 5)
* Reusable task templates (parent + subtask items, applied in one transaction)
  and recurring tasks (`FREQ=DAILY|WEEKLY|MONTHLY[;INTERVAL=n]`) that spawn the
  next occurrence on completion (Phase 5)
* Departments (hierarchical, with managers and member assignment) and teams
  with leaders
* Time tracking: start/stop timers (one per user), manual entries with
  task/project attribution, weekly timesheets with submit → approve/reject and
  immutable submitted/approved states, monthly aggregation, per-user capacity
  and working-day workload distribution with overload warnings (Phase 6)
* Workforce reports: estimated versus actual hours, employee utilisation, time
  per project/task and weekly trends, all exportable to CSV in the UI (Phase 6)
* Management analytics: organization dashboard, project completion and delay
  analytics, employee workload/completion rates, team performance, and five
  reports downloadable as CSV, Excel or PDF (Phase 8)
* Project milestones with an approval gate: request sign-off, approve or reject
  with notes, resubmit after rejection; completion is only ever set by an
  approval decision (Phase 9)
* Audit & approvals dashboard for administrators: filterable hash-chained audit
  log, integrity verification, privileged-activity summary and a unified
  approval history across tasks, projects, milestones and timesheets (Phase 9)
* AI assistant (Phase 10): `/pages/ai-assistant.html` (permission-gated sidebar
  entry) plus contextual actions in project and task detail pages
  * Human-in-the-loop lifecycle: every generation is stored as `pending`; a
    reviewer with `ai:review` accepts or rejects it; only accepted task plans
    (selected suggestions) and priority changes can be applied, in one audited
    transaction. Advisory kinds (risk, workload, summaries) can never be applied
    and workload suggestions never reassign anyone
  * Honest sourcing: with `AI_ENABLED=false` (default) generation runs a
    deterministic local rule engine labelled `local_rule_engine`; with an
    OpenAI-compatible provider configured, outputs are still schema-validated,
    bounded by input/output/time limits and labelled `external_ai`. Deadline
    risk always shows rule-based indicators separately from AI predictions
  * Per-user daily generation quota, safe provider error mapping, no prompts,
    raw provider responses or API keys stored in audit/log records
* Comments (with threaded replies), `@email` mentions and file attachments
* In-app notifications with deduplication, per-event in-app/e-mail preferences,
  a notification history page and live Socket.IO pushes (Phase 7)
* Task approval workflow: request with a nominated or default approver
  (project manager → creator → admin), no self-approval, approve/reject with an
  audit trail and notifications on both sides (Phase 7)
* E-mail notifications for assignments, deadline reminders, mentions, approvals
  and important project updates, with 3-attempt retry/backoff and no duplicates
  when SMTP is disabled (Phase 7)
* Governance tables: task history, append-only hash-chained audit log, approval workflow,
  AI recommendation storage
* Deadline reminder job (due today / due tomorrow), de-duplicated per day
* Activity log / audit trail
* Dashboard aggregates computed in SQL, plus five reporting views
* Versioned API (`/api/v1`) with a compatibility mount (`/api`) for the existing UI

---

## Tech Stack

| Layer | Choice |
|---|---|
| Frontend | HTML, CSS, vanilla JavaScript (static, served by Express) |
| Backend | Node.js ≥ 22.13, Express 4, Socket.IO (same-origin client bundle) |
| Database | SQLite via Node's built-in `node:sqlite` (WAL mode) |
| Auth | JSON Web Tokens (HS256), bcrypt-family hashing (`bcryptjs`) |
| Validation | zod |
| Docs | OpenAPI 3 (`backend/docs/openapi.yaml`) |

---

## Installation

```powershell
cd Task-Management-System-main
npm install
Copy-Item .env.example .env      # then set JWT_SECRET and SEED_ADMIN_PASSWORD
npm run env:check                # validate configuration without starting
npm run db:migrate               # creates data/taskflow.sqlite
npm run db:seed:reference        # permissions and role grants
npm run db:seed                  # creates the first administrator
npm run db:seed:demo             # OPTIONAL demo dataset
npm run db:verify                # schema, indexes, triggers, integrity check
npm test                         # isolated unit/integration/security/perf tests
npm start                        # http://localhost:5000
```

Full instructions, including verification and troubleshooting, are in
[`INSTALLATION.md`](INSTALLATION.md) and [`docs/SETUP.md`](docs/SETUP.md).
Production deployment is covered in [`DEPLOYMENT_GUIDE.md`](DEPLOYMENT_GUIDE.md).

---

## Usage

* Sign in at <http://localhost:5000> with the seeded administrator.
* Create tasks with start/due dates, estimates and optional recurrence, then
  drag them across the seven-column Kanban board (invalid moves are rejected
  by the workflow).
* Open a task to manage subtasks, dependencies and waivers; templates are
  managed on the Templates page and can seed a whole task tree in one step.
* Administrators manage accounts; project managers and team leaders manage
  projects and tasks according to their permissions.
* Viewers have read-only access to shared projects and tasks in their
  membership scope; they can only maintain their own profile/notification state.

The canonical API is under `/api/v1`; interactive documentation lives in
`backend/docs/openapi.yaml` and the human-readable summary in
`backend/docs/API.md`.

---

## Project Structure

```
Task-Management-System-main/
├── backend/
│   ├── server.js            bootstrap, fail-fast, graceful shutdown
│   ├── app.js               Express assembly
│   ├── config/              env validation, SQLite handle, logger
│   ├── modules/             auth, users, departments, projects, tasks, time, teams, notifications, analytics, audit, ai, health
│   ├── middleware/          auth, authorization, validation, errors, uploads
│   ├── services/            audit, notifications, email, storage
│   ├── jobs/                deadline reminders
│   ├── database/            migrations, seeds, migrate/seed/verify/schema, docs
│   └── docs/                API, OpenAPI, architecture, migration notes
├── frontend/                static UI
├── tests/                   isolated SQLite/Express harness + unit/integration/security/performance/deployment suites
├── scripts/                 backup-database.js, check-health.js, check-env.js
├── deploy/                  systemd/nginx/backup-timer/health-timer templates
├── data/                    SQLite database file (git-ignored)
├── uploads/                 runtime attachments (git-ignored)
├── backups/                 online SQLite snapshots (git-ignored)
├── docs/                    Phase 0 audit, setup, architecture and database decision records
├── archive/                 pristine copy of the original backend/database
├── INSTALLATION.md, ARCHITECTURE.md, DATABASE_DOCUMENTATION.md, API_DOCUMENTATION.md,
│   USER_GUIDE.md, TESTING_REPORT.md, DEPLOYMENT_GUIDE.md
├── package.json
├── .env.example
├── .env.production.example
└── .gitignore
```

---

## Scripts

| Script | Purpose |
|---|---|
| `npm start` | start the server |
| `npm run dev` | start with `node --watch` |
| `npm run db:migrate` | create/upgrade the schema |
| `npm run db:seed` | create the initial administrator |
| `npm run db:seed:reference` | seed permissions and role grants (idempotent) |
| `npm run db:seed:demo` | opt-in demo dataset (requires `SEED_DEMO_PASSWORD`) |
| `npm run db:schema` | regenerate `backend/database/schema.sql` from the live DB |
| `npm run db:verify` | report schema, indexes, roles, views, triggers, integrity |
| `npm run check` | syntax-check server/scripts and load the app without opening a port |
| `npm run env:check` | validate the active environment (production rules included) |
| `npm test` | run all isolated test suites (unit, integration, security, performance, deployment, upgrade compatibility, browser smoke if Chrome/Edge is installed) |
| `npm run test:unit` / `test:integration` / `test:security` / `test:performance` / `test:deployment` | run one test category (`test:deployment` includes upgrade compatibility) |
| `npm run test:ui` | run the Chrome/Edge DevTools Protocol browser smoke test (set `BROWSER_PATH`/`CHROME_PATH` if auto-detection fails) |
| `npm run backup` | consistent online SQLite snapshot (`VACUUM INTO` + integrity check + retention) |
| `npm run health:check` | check `/api/v1/health` and `/api/v1/health/ready` (exit 0/1) |

---

## Documentation

| Document | Contents |
|---|---|
| [`INSTALLATION.md`](INSTALLATION.md) | step-by-step install, first run, verification, troubleshooting |
| [`ARCHITECTURE.md`](ARCHITECTURE.md) | system context, modules, request/auth flow, frontend, AI and deployment topology |
| [`DATABASE_DOCUMENTATION.md`](DATABASE_DOCUMENTATION.md) | SQLite schema, ER diagram, tables, constraints, views, migrations and backup |
| [`API_DOCUMENTATION.md`](API_DOCUMENTATION.md) | API conventions, authentication, roles, endpoint summary and working examples |
| [`USER_GUIDE.md`](USER_GUIDE.md) | role-based usage of projects, tasks, time, approvals, analytics, audit and AI |
| [`TESTING_REPORT.md`](TESTING_REPORT.md) | Phase 11 test strategy, exact commands/results, bugs fixed and known limitations |
| [`DEPLOYMENT_GUIDE.md`](DEPLOYMENT_GUIDE.md) | production configuration, HTTPS, hosting, uploads, backups/restore, logging and monitoring |
| [`deploy/README.md`](deploy/README.md) | systemd, nginx, backup timer and health timer templates |
| `docs/EXISTING_SYSTEM_AUDIT.md` | audit of the original project |
| `docs/EXISTING_ARCHITECTURE.md` | how the original code was wired |
| `docs/EXISTING_API_INVENTORY.md` | every original endpoint |
| `docs/DATABASE_AUDIT.md` | original schema analysis |
| `docs/SECURITY_AUDIT.md` | security findings |
| `docs/BUG_REGISTER.md` | 35 defects with verification tags |
| `docs/DATABASE_SQLITE.md` | why SQLite, and the full mapping |
| `backend/database/FINAL_ER_DIAGRAM.md` | ER diagrams and the FK delete-behaviour matrix |
| `backend/database/DATABASE_SCHEMA.md` | every table, constraint and derivation rule |
| `backend/database/SCHEMA_DECISIONS.md` | design decisions and rejected alternatives |
| `backend/database/INDEXING.md` | indexes, rationale and verified EXPLAIN plans |
| `backend/database/SAMPLE_QUERIES.md` | reporting and workflow SQL |
| `backend/database/DATABASE_SETUP.md` | install, upgrade, backup, troubleshooting |
| `backend/database/seeds/README.md` | seed data inventory |
| `backend/docs/ARCHITECTURE.md` | the redesigned backend |
| `backend/docs/API.md` | endpoint reference |
| `backend/docs/openapi.yaml` | machine-readable contract |
| `backend/docs/MIGRATION.md` | old → new behaviour changes |

---

## Future Improvements

* Expand the browser smoke suite (currently core auth/dashboard/reset flow) to
  cover modals, Kanban drag/drop, downloads and realtime notifications, and run
  it against a real external AI provider and real SMTP delivery in staging.
* Real PostgreSQL adapter for multi-instance deployments (SQLite is deliberately
  single-host for this release).
* Automated off-host backup replication and upload-directory malware scanning.
* Replace the frontend's inline scripts with a nonce-based CSP to remove
  `'unsafe-inline'` from script-src.
