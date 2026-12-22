# Architecture

TaskFlow Pro 3.0 is a **modular monolith**: one Express process serves the API,
the static frontend and Socket.IO, and uses one embedded SQLite database file.
This keeps local installation and small-team operation simple while preserving
clear module boundaries and transactional/audit guarantees. The fuller backend
design record is in [`backend/docs/ARCHITECTURE.md`](backend/docs/ARCHITECTURE.md);
the database ER model is in
[`backend/database/FINAL_ER_DIAGRAM.md`](backend/database/FINAL_ER_DIAGRAM.md).

---

## 1. System context

```mermaid
flowchart LR
    U[Browser user<br/>desktop / tablet] -->|HTTPS| RP[Reverse proxy<br/>TLS, HSTS, upload limit]
    RP -->|HTTP 127.0.0.1:5000| APP[Node.js + Express<br/>TaskFlow Pro process]
    APP --> UI[Static frontend<br/>HTML / CSS / vanilla JS]
    APP --> API[HTTP API<br/>/api/v1 + /api compatibility]
    APP --> WS[Socket.IO<br/>authorized realtime push]
    API --> SVC[Domain services + repositories]
    SVC --> DB[(SQLite file<br/>WAL mode)]
    SVC --> FS[(Uploads directory<br/>UUID-named files)]
    SVC -. optional .-> SMTP[SMTP server]
    SVC -. optional .-> AI[OpenAI-compatible<br/>AI provider]
    SVC --> JOBS[node-cron<br/>deadline reminders]
    ADMIN[Operator] --> CLI[backup / health / env scripts]
    CLI --> DB
```

Default state: SMTP and external AI are **disabled**. Without an AI provider,
the assistant uses a deterministic local rule engine and labels its output
`source: local_rule_engine`.

---

## 2. Internal layering

```mermaid
flowchart TB
    subgraph Transport
        R[Express routers<br/>backend/modules/*/*.routes.js]
        MW[Middleware<br/>auth, authorize, validate, upload, error]
        WS2[Socket.IO gateway]
    end
    subgraph Domain
        C[Controllers<br/>HTTP shape / pagination]
        S[Services<br/>permissions, workflows, transactions]
        POL[Policies<br/>task/project/time/resource scope]
        AU[Audit service<br/>hash chain]
        NT[Notification / e-mail / realtime]
    end
    subgraph Data
        REPO[Repositories<br/>parameterized SQL]
        SQLITE[(SQLite database.js<br/>transaction, probe, LIKE escape)]
    end
    subgraph Frontend
        PAGES[Static pages + assets]
    end

    R --> MW --> C --> S
    S --> POL
    S --> REPO
    S --> AU
    S --> NT
    S --> SQLITE
    REPO --> SQLITE
    WS2 --> AU
    WS2 --> NT
    PAGES --> API
```

* **Routes** wire paths, authentication, permission gates, Zod request
  validation and resource-access middleware.
* **Controllers** translate service results into the standard `{ success, data,
  meta }` envelope (with legacy shapes for the original frontend).
* **Services** enforce business rules: role escalation, membership scope,
  status transition graph, dependency cycles/completion blocking, approval
  chains, timesheet locking, AI review/apply/quota, transactional multi-table
  writes.
* **Repositories** contain parameterized SQL only. No caller builds SQL strings
  from user input; LIKE wildcards are escaped with `db.likeEscape`.
* **Services/shared** provide audit chaining, notifications, e-mail, storage,
  realtime and exports.

Key backend paths:

| Path | Responsibility |
|---|---|
| `backend/server.js` | fail-fast config/DB probe, HTTP + Socket.IO startup, jobs, graceful shutdown |
| `backend/app.js` | helmet/security headers, CORS, rate limits, body limits, routes, static frontend, uploads, error handler |
| `backend/config/` | env validation, SQLite connection/transactions/probe, structured JSON logger |
| `backend/modules/` | auth, users, departments, teams, projects, tasks, time, notifications, analytics, audit, ai, health |
| `backend/middleware/` | JWT authentication, permission/resource gates, Zod validation, multer memory upload, errors |
| `backend/services/` | permissions, audit trail, notifications, e-mail, storage, realtime, report export |
| `backend/database/` | versioned migrations, seed scripts, verify, schema dump, reference/demo data |
| `backend/jobs/` | deadline reminder schedule (`DEADLINE_CRON`, `TIMEZONE`) |

---

## 3. Request lifecycle

```mermaid
sequenceDiagram
    participant B as Browser
    participant P as Proxy
    participant A as Express app
    participant M as auth / authorize / validate
    participant S as Service + policy
    participant D as SQLite
    participant L as Audit / notifications

    B->>P: HTTPS request + Bearer JWT
    P->>A: Proxy HTTP + X-Forwarded-For/Proto
    A->>A: requestId, security headers, CORS, global rate limit
    A->>M: route middleware
    M->>D: verify JWT signature/issuer/audience<br/>check session row and active user
    M->>M: permission gate + Zod validation + resource policy
    M->>S: authorized input
    S->>D: BEGIN IMMEDIATE transaction (if multi-write)
    S->>S: business rules
    S->>D: parameterized SQL / COMMIT
    S->>L: append hash-chained audit + enqueue notifications
    S-->>A: result
    A-->>P: JSON envelope / file / export
    P-->>B: TLS response
```

Cross-cutting behavior:

* **Errors** are normalized by `middleware/error-handler.js` to stable codes such
  as `VALIDATION_ERROR`, `UNAUTHENTICATED`, `FORBIDDEN`, `NOT_FOUND`, `CONFLICT`
  and safe generic 500 responses with a request id. Stack traces/SQL/driver text
  never go to clients.
* **Authentication** is stateless JWT (HS256, pinned algorithm, issuer/audience)
  bound to server-side `user_sessions` through `jti`. Every request reloads the
  user/role from the database, so deactivation, role changes and session
  revocation take effect immediately. Logout invalidates the session row.
* **Authorization** combines catalogued permissions (`permissions` +
  `role_permissions`) with resource policies (project membership, task
  creator/assignee/read-any, own time entries, timesheet approval, approver
  nomination). Route gates and service checks are both required.
* **Write integrity** uses SQLite transactions with foreign keys on; schema
  triggers additionally prevent audit tampering, dependency cycles, invalid
  parent/assignee relationships, missing project-manager membership and removal
  of the last administrator.
* **Audit** is append-only and hash-chained (`prev_hash` → `record_hash`);
  `/api/v1/audit/verify` recomputes the chain. Audit rows avoid prompts, raw AI
  responses, passwords and API keys.

---

## 4. Roles and permissions

Six canonical roles: `system_admin`, `organization_manager`,
`project_manager`, `team_leader`, `employee`, `viewer`. Legacy inputs
`admin`/`task_manager` are normalized. Highlights:

* `system_admin` has the wildcard and is created by seed, not public registration.
* `organization_manager` has all catalogued permissions (except the wildcard),
  including organization reports and audit visibility.
* `project_manager` manages projects/tasks, members, time approvals, reports and
  AI review, scoped to project visibility rules (with `project:read:any`).
* `team_leader` delivers/updates/assigns tasks, tracks/approves time and uses AI,
  but cannot create projects, export organization reports, read audit or review AI.
* `employee` works on assigned/own tasks and logs/reads own time.
* `viewer` is read-only within permitted scope.

Escalation rules prevent assigning roles above the actor's own authority.
Detailed endpoint permissions are in [`API_DOCUMENTATION.md`](API_DOCUMENTATION.md)
and [`backend/docs/API.md`](backend/docs/API.md).

---

## 5. Workflow engines

### Task lifecycle

`backlog`, `todo`, `inprogress`, `in_review`, `blocked`, `completed`, `cancelled`
(`done` alias normalizes to `completed`). Legal transitions are validated in the
service and mirrored by the Kanban board. Completion records `completed_at`; it
is blocked while mandatory unwaived dependencies are incomplete. Subtasks are
one level deep and drive parent progress.

### Dependencies, templates, recurrence

* Self/duplicate/circular dependencies are rejected (service check + SQLite
  cycle triggers).
* Waivers require `task:approve` and are audited separately from completion.
* Templates apply parent/subtask trees atomically.
* Recurring rules (`FREQ=DAILY|WEEKLY|MONTHLY[;INTERVAL=n]`) spawn the next
  occurrence on completion.

### Approvals

Task and milestone approvals are stored in polymorphic `task_approvals`
(`entity_type`: task/project/project_milestone/timesheet). Self-approval is
refused; defaults escalate to project manager → creator → administrator.
Milestones only become `completed` through an approved decision; rejection
allows resubmission with a new request.

### Time tracking

Timers allow one running entry per user (partial unique index). Manual entries
attach to the user's weekly timesheet (`week_start` Monday). Submit locks edits;
approval/rejection by `time:approve` stores reviewer/comment; approved entries
remain immutable. Workload spreads task estimates across working days, compares
against `capacity_hours_per_week`, and includes logged time.

### AI assistant

```mermaid
stateDiagram-v2
    [*] --> pending: generate (quota-checked provider/local call)
    pending --> accepted: reviewer accepts
    pending --> rejected: reviewer rejects
    accepted --> applied: apply task_generation/priority (transaction)
    applied --> [*]
    rejected --> [*]
```

* Modes: `local_rule_engine` (default, deterministic) or `external_ai` when a
  provider is configured and enabled.
* Provider input/output are bounded (`AI_TIMEOUT_MS`, `AI_MAX_INPUT_CHARS`,
  `AI_MAX_OUTPUT_TOKENS`, `AI_MAX_TASKS_PER_GENERATION`, output schema check).
* Daily quota is counted per requester per UTC day before any provider call.
* Only `task_generation` and `priority` can be applied; risk, workload and
  summary are advisory and rejected with `RECOMMENDATION_NOT_APPLICABLE`.
* Deadline risk keeps `ruleBased` deterministic indicators separate from
  optional `aiPredictions`.
* Applying a task plan runs in one transaction; failure rolls back tasks,
  subtasks, dependencies and history, leaving the recommendation `accepted`.
* API keys go only in the provider `Authorization` header; keys, prompts and raw
  provider responses are never logged, audited, returned or stored as audit
  content.

---

## 6. Frontend

The frontend is a set of static HTML/CSS/vanilla-JS pages served by Express with
shared shell (`layout.js`, `sidebar.js`, `realtime.js`, `utils.js`). It calls
`/api/v1` (and some legacy `/api` compatibility paths) with a Bearer token.
Pages include dashboard, projects/project detail, tasks/Kanban, templates, time
and workload, notifications, approvals/audit, analytics/reports, users/teams/
departments, profile and the AI assistant.

Notable delivery choices:

* Same-origin hosting means no CORS preflight in normal use; the default CORS
  policy now also rejects arbitrary origins when `CORS_ORIGINS` is empty.
* Socket.IO uses the server-served client bundle; connections are authorized with
  the same session/token rules as HTTP and only push notifications/events.
* Helmet applies security headers. Production CSP still permits inline scripts
  because the current pages contain inline `<script>` blocks; moving to nonce or
  external scripts is tracked as a future hardening item.
* Exports (CSV, Excel-compatible `.xls`, PDF) are generated server-side and sent
  as attachments with nosniff headers.

---

## 7. Data and storage

* **Database**: one SQLite file, WAL journal mode, foreign keys on, busy timeout
  configured (`DB_BUSY_TIMEOUT_MS`), transactions via `BEGIN IMMEDIATE`.
* **Uploads**: stored outside the static source tree under `UPLOAD_DIR` with
  server-generated UUID names; original names are display metadata only.
  Extension allow-list + magic-byte verification run before persistence; static
  serving sets `Content-Disposition: attachment` and `X-Content-Type-Options:
  nosniff`. Missing `/uploads/*` files return 404 rather than the SPA shell.
* **Backups**: online snapshots use `VACUUM INTO` to a temporary file, verify
  `PRAGMA integrity_check`, rename atomically and prune to `BACKUP_KEEP`.
  Uploaded files are not inside the database and must be backed up separately.

---

## 8. Deployment topology

```mermaid
flowchart TB
    I[Internet] -->|443 HTTPS| N[Nginx / TLS terminator<br/>HSTS, websocket upgrade]
    N -->|127.0.0.1:5000| S[systemd: taskflow.service<br/>one Node process]
    S --> DBF[(/var/lib/taskflow/taskflow.sqlite<br/>+ -wal / -shm)]
    S --> UP[(/var/lib/taskflow/uploads)]
    BT[taskflow-backup.timer] --> BS[backup-database.js<br/>VACUUM INTO + retention]
    BS --> DBF
    BS --> BK[(/var/backups/taskflow)]
    HT[taskflow-health.timer] --> HS[check-health.js<br/>liveness + readiness]
    HS --> N
    S --> LOG[journald / JSON logs]
    BK -. off-host copy .-> OFF[Object storage / backup host]
```

Operational properties:

* Single writer host: SQLite is intentionally not a multi-node clustered
  database. Run one TaskFlow process per database file (or move to a
  PostgreSQL adapter before scaling horizontally).
* `trust proxy` is set to 1, so the service expects exactly one trusted reverse
  proxy and must not be bound to the public interface directly.
* Logs are single-line JSON in production (`LOG_PRETTY=false`) for journald or
  log shippers; include request id, path, status, duration and safe error code.
* Health: `/api/v1/health` is liveness without DB access;
  `/api/v1/health/ready` probes database connectivity/schema and returns 503
  when degraded/unavailable. `scripts/check-health.js` wraps both and exits 1
  on failure.

See [`DEPLOYMENT_GUIDE.md`](DEPLOYMENT_GUIDE.md) for the full procedure and
[`deploy/`](deploy/) for templates.
