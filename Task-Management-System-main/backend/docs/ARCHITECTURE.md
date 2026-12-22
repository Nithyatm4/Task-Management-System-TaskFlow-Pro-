# TaskFlow Pro â€” Backend Architecture (Phases 1-10)

## 1. Shape

A **modular monolith**: one deployable process, one database, strict internal
boundaries. Each business capability owns its routes, controller, service,
repository and validation, and may only reach into another capability through
that capability's service or repository â€” never its controller or SQL.

```
backend/
â”œâ”€â”€ server.js                     process bootstrap, fail-fast, graceful shutdown
â”œâ”€â”€ app.js                        Express assembly (no listen, no DB) â€” testable
â”‚
â”œâ”€â”€ config/
â”‚   â”œâ”€â”€ index.js                  the ONLY reader of process.env; validates it
â”‚   â”œâ”€â”€ database.js               SQLite handle, query helpers, transaction, probe
â”‚   â””â”€â”€ logger.js                 structured JSON logger (pretty in dev)
â”‚
â”œâ”€â”€ modules/
â”‚   â”œâ”€â”€ auth/                     register Â· login Â· sessions Â· password reset
â”‚   â”œâ”€â”€ users/                    user administration + assignable list
â”‚   â”œâ”€â”€ departments/              departments, hierarchy, member assignment
â”‚   â”œâ”€â”€ tasks/                    task lifecycle, subtasks, dependencies, templates, recurrence, stats
â”‚   â”œâ”€â”€ projects/                projects, membership, dashboard stats
â”‚   â”œâ”€â”€ teams/                    teams and membership
â”‚   â”œâ”€â”€ time/                     timers, timesheets, workload, reports
â”‚   â”œâ”€â”€ notifications/            in-app notifications
â”‚   â”œâ”€â”€ analytics/                org/project/employee/team analytics + reports
â”‚   â”œâ”€â”€ audit/                    governance log, approval history, chain verification
â”‚   â””â”€â”€ health/                   liveness + readiness
│
â”œâ”€â”€ middleware/
â”‚   â”œâ”€â”€ request-context.js        request id, timing, access log
â”‚   â”œâ”€â”€ security.js â†’ app.js      helmet, cors, body limits, rate limits
â”‚   â”œâ”€â”€ auth.js                   session-bound authenticate / optionalAuthenticate
â”‚   â”œâ”€â”€ authorize.js              DB-backed permission guards
â”‚   â”œâ”€â”€ validate.js               zod validation â†’ 422 with field details
â”‚   â”œâ”€â”€ upload.js                 bounded memory upload + content validation
â”‚   â”œâ”€â”€ error-handler.js          the single error â†’ HTTP translation
â”‚   â””â”€â”€ not-found.js              JSON 404 for /api
│
â”œâ”€â”€ database/
â”‚   â”œâ”€â”€ migrations/               001â€“005 (schema/rules/views/audit) +
â”‚   â”‚                             006 auth hardening (sessions tokens,
â”‚   â”‚                             password_reset_tokens, canonical roles)
â”‚   â”‚                             007 Phase 9 milestones (project_milestones)
â”‚   â”œâ”€â”€ seeds/                    001 reference data, 002 demo data
â”‚   â”œâ”€â”€ migrate.js                idempotent runner, FK-safe rebuilds
â”‚   â”œâ”€â”€ seed.js                   initial administrator
â”‚   â”œâ”€â”€ seed-reference.js         permissions + grants
â”‚   â”œâ”€â”€ dump-schema.js            schema.sql from sqlite_master
â”‚   â”œâ”€â”€ verify.js                 schema/index/role/view/trigger report
â”‚   â””â”€â”€ *.md                      ER diagram, schema, decisions, indexes,
│                                  queries, setup
â”‚
â”œâ”€â”€ services/                     cross-module, side-effecting
â”‚   â”œâ”€â”€ permission.service.js     DB-backed RBAC, canonical roles, rank checks
â”‚   â”œâ”€â”€ audit-trail.service.js    hash-chained audit_log writer + verifier
â”‚   â”œâ”€â”€ email.service.js          nodemailer, escaped templates, never throws
â”‚   â”œâ”€â”€ notification.service.js   fan-out + per-day de-duplication
â”‚   â”œâ”€â”€ realtime.service.js       Socket.IO auth, rooms and server-push events
â”‚   â”œâ”€â”€ report-export.service.js  CSV / Excel / PDF report downloads
â”‚   â”œâ”€â”€ audit.service.js          activity log writes and reads
â”‚   â””â”€â”€ storage.service.js        magic-byte validation + opaque file names
â”‚
â”œâ”€â”€ jobs/
â”‚   â”œâ”€â”€ index.js                  cron registry, timezone-aware
â”‚   â””â”€â”€ deadline-reminder.job.js  due today / due tomorrow, idempotent
â”‚
â”œâ”€â”€ utils/
â”‚   â”œâ”€â”€ ApiError.js               the one error type
â”‚   â”œâ”€â”€ asyncHandler.js           promise rejection â†’ next(error)
â”‚   â”œâ”€â”€ respond.js                envelope + legacy shape in one call
â”‚   â””â”€â”€ pagination.js             page/limit parsing, capped
â”‚
â”œâ”€â”€ validators/                   (shared schema fragments; see modules/*/*.validation.js)
â””â”€â”€ docs/
    â”œâ”€â”€ API.md
    â”œâ”€â”€ openapi.yaml
    â”œâ”€â”€ ARCHITECTURE.md
    â””â”€â”€ MIGRATION.md
```

### Layer contract

```
route        HTTP shape only: method, path, middleware order
  â†“
controller   request â†’ service â†’ response. No SQL. No business rules.
  â†“
service      business rules, transactions, side effects, mapping to API shapes
  â†“
repository   SQL only. Returns rows. Knows nothing about HTTP or roles.
```

A reviewer can enforce three rules mechanically:

1. `db.query` appears only in `*.repository.js` and in `services/*.service.js`
   (the latter only for cross-module reads that have no owning repository).
2. `req` and `res` appear only in `*.controller.js`, `*.routes.js` and
   `middleware/`.
3. `ApiError` is the only thing thrown; `error-handler.js` is the only thing that
   writes an error response.

### Phase 2 data model

The schema grew from 11 to 28 tables in Phase 2 without adding a second data
access layer. Repositories keep using `db.query/queryOne/execute/transaction`
from `config/database.js`; nothing above that file changed shape.

The new tables cover identity (`roles`, `permissions`, `role_permissions`,
`user_sessions`), organisation (`departments`), delivery (`projects`,
`project_members`, `task_dependencies`, `task_templates`,
`task_template_items`), work measurement (`timesheets`, `time_entries`) and
governance (`task_history`, `audit_logs`, `task_approvals`,
`ai_recommendations`, `notification_preferences`). Subtasks are tasks with
`parent_task_id`; derived progress and workload are views.

Integrity rules that need a subquery (dependency cycles, parent cycles, assignee
membership, manager membership, last-admin protection, append-only audit) are
enforced by triggers, so every future caller inherits them. Full documentation:
`backend/database/` (`FINAL_ER_DIAGRAM.md`, `DATABASE_SCHEMA.md`,
`SCHEMA_DECISIONS.md`, `INDEXING.md`, `SAMPLE_QUERIES.md`,
`DATABASE_SETUP.md`).

Phase 2 is additive for the running application: legacy role values
(`admin`, `task_manager`) and the legacy `done` status remain valid, with the
mapping recorded in `roles.legacy_code` for Phase 3/5 to consume.

Phase 9 adds exactly one table, `project_milestones` (30 tables total). Its
approvals reuse `task_approvals`, whose `entity_type` constraint already accepts
`project_milestone`, so no approval schema was duplicated.

## 2. Request pipeline

```
                        â”Œâ”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”
incoming request â”€â”€â”€â”€â”€â”€â–ºâ”‚ request-context              â”‚  req.id, timing, access log
                        â”œâ”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”¤
                        â”‚ helmet                       â”‚  security headers, CSP
                        â”‚ express.json(limit)          â”‚  body size bound
                        â”‚ rateLimit(global)            â”‚  per-IP throttle
                        â”‚ cors(allow-list)             â”‚
                        â”œâ”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”¤
                        â”‚ static: /uploads (hardened)  â”‚  attachment: forced download
                        â”‚ static: frontend             â”‚
                        â”œâ”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”¤
                        â”‚ /api/v1  â”€â”                  â”‚
                        â”‚ /api     â”€â”´â–º same router     â”‚  req.legacy decides the shape
                        â”‚   â”œ authLimiter (auth only)  â”‚
                        â”‚   â”œ validate(zod)            â”‚  422 with field details
                        â”‚   â”œ authenticate             â”‚  JWT â†’ live DB user
                        â”‚   â”œ requireRole/Permission   â”‚  coarse
                        â”‚   â”œ requireTaskAccess        â”‚  resource-level (IDOR fix)
                        â”‚   â”” controller â†’ service â†’ repo
                        â”œâ”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”¤
                        â”‚ apiNotFound                  â”‚  JSON 404, never HTML
                        â”‚ SPA fallback (GET only)      â”‚
                        â”œâ”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”¤
                        â”‚ error-handler                â”‚  the only error writer
                        â””â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”˜
```

## 3. Two mounts, one implementation

```js
const apiRouter = buildApiRouter();

app.use('/api/v1', apiRouter);                       // canonical
app.use('/api', (req, res, next) => {                // legacy
  req.legacy = true;
  next();
}, apiRouter);
```

Every handler declares both shapes exactly once:

```js
return send(req, res, {
  data: tasks.map(service.toTask),        // { success, data, meta }
  meta: pagination.meta(page, total),
  legacy: tasks.map(service.toLegacyTask), // bare array
});
```

This is what lets the backend be redesigned without breaking the frontend that
ships in this repository â€” the reason the existing application is preserved
rather than replaced.

## 4. Error handling

`ApiError` carries `status`, a stable `code`, a client-safe `message`, optional
field `details`, and an optional `cause` that is logged but never serialised.
`error-handler.js` maps SQLite, multer and body-parser errors onto it and returns:

```json
{ "success": false, "error": { "code": "...", "message": "..." }, "requestId": "..." }
```

A 500 never contains a stack trace, SQL fragment, driver message or file path.
The `requestId` is the same value emitted in the access log, the error log and the
`X-Request-Id` header, so one user report maps to one log line.

## 5. Authentication and authorisation

Phase 3 replaced the in-code permission table with the database and made
sessions server-side.

| Concern | Implementation |
|---|---|
| Token | HS256, `iss`/`aud` pinned, algorithm pinned, `sub` = user id, `jti` = session id |
| Sessions | every token binds to `user_sessions` (`jti`); `authenticate` verifies liveness and revocation on **every** request; `last_used_at` is throttled to one touch per 5 minutes |
| Deactivation | rejected at the middleware, not only at login; deactivation revokes all sessions |
| Role source | the database row, never the token claim |
| Permission source | `role_permissions` in the DB, loaded by `services/permission.service.js` with a short-TTL cache; grants exist in the seed data, not in code |
| Coarse authorisation | `requirePermission`, `requireAnyPermission`, `requireRole`, `requireAdmin`, `requireManager`, `requireSelfOrAdmin` in `middleware/authorize.js` |
| Role escalation | `permission.service.canAssignRole`/`canManageUser`: nobody above own rank; `system_admin` only creates `system_admin`; self-demotion and last-admin are blocked |
| Resource authorisation | `modules/tasks/tasks.policy.js` `requireTaskAccess(action)` |
| Enumeration defence | a task a viewer may not see returns **404**, not 403 |
| Audit trail | `services/audit-trail.service.js` appends SHA-256 hash-chained rows to `audit_logs` (`prev_hash` â†’ `record_hash`), immune to silent edits; `verifyChain()` recomputes the chain |

Canonical roles and seeds (managed in migrations/seed-reference, consumed by
`permission.service.js`):

```
system_admin         (rank 60) â†’ ['*']
organization_manager (rank 50) â†’ workspace-wide read/manage, no user admin
project_manager      (rank 40) â†’ task:read:any, task:create, task:update:any, â€¦
team_leader          (rank 30) â†’ team + member management, team task management
employee             (rank 20) â†’ task:read:own, task:update:own, timesheets, â€¦
viewer               (rank 10) â†’ read-only +
                               comment:create, attachment:create
```

Legacy aliases `admin` â†’ `system_admin` and `task_manager` â†’ `project_manager`
are accepted on input and normalised before persisting.

### Time tracking and workload (Phase 6)

`modules/time/` adds timers, manual entries, weekly/monthly timesheets,
capability-aware workload and five workforce reports. It follows the same
route → controller → service → repository contract and adds **no migration**:
the Phase 2 schema already contains `time_entries`, `timesheets` and
`users.capacity_hours_per_week`.

| Concern | Implementation |
|---|---|
| One running timer | service check plus the partial unique index `uq_time_entries_running` — a race cannot create two |
| Ownership | every entry/sheet read and write resolves the owner again in the service; `time:read:any` is the only cross-user grant |
| Immutability | entries are editable only while their weekly sheet is `draft`/`rejected`; `submitted`/`approved` writes fail with `409 TIMESHEET_LOCKED` |
| Approval separation | `time:approve` allows review, but the service rejects self-approval independently of the grant |
| Transactions | `createEntryForWeek` and timesheet review update the entry and its sheet in one `db.transaction` |
| Week boundary | all date maths is date-only UTC; `week_start` is normalised to Monday, so clients cannot invent week shapes |
| Workload | task estimates are allocated over working days and clipped to the selected week, then compared with the per-user capacity |
| Audit | `time_entry_created`, `time_entry_updated`, `time_entry_deleted`, `timesheet_submitted`, `timesheet_approved` and `timesheet_rejected` join the activity log |

The reports reuse the same repository layer as workload: estimated-vs-actual,
utilisation, time by project, time by task and weekly trends. Monthly
timesheets are a reported aggregation of weekly records; there is deliberately
no duplicate monthly table.

### Notifications, mentions and approvals (Phase 7)

`services/notification.service.js` is the single fan-out point: every caller
asks it to notify, and every in-app row carries a deterministic `dedupe_key`
(`mention:<commentId>:<userId>`, `comment:<commentId>:<userId>`,
`approval_request:<approvalId>`, `deadline:<user>:<task>:<day>`), so overlapping
jobs and retries cannot create duplicates. Channel preferences live in
`notification_preferences`; a missing row means "enabled" so existing users keep
their notifications after an upgrade.

| Concern | Implementation |
|---|---|
| Event types | `assigned`, `reassigned`, `deadline`, `deadline_changed`, `deadline_approaching`, `updated`, `completed`, `comment`, `mention`, `approval_request`, `approval_result`, `project_update` |
| Preferences | one row per `(user, channel, event_type)`; `in_app` and `email` are independent toggles |
| Mentions | `@email` tokens in comment text; only users who can already read the task are notified |
| Replies | one level deep (`parent_comment_id`); the parent author is notified instead of the assignee when they differ |
| Approvals | `task_approvals` rows with a nominated approver; the requester can never approve their own request |
| E-mail | best-effort side effect with 3 attempts (250 ms/500 ms backoff); disabled SMTP is a logged no-op, never an error |
| Realtime | `services/realtime.service.js` authenticates sockets with the same JWT + live-session + active-user path as HTTP, then joins `user:<id>` and the `project:<id>` rooms the user is allowed to read |

There is **no client-to-server data read** over the socket: the only client event
is `ping`, which echoes back the caller's own user id. Every other message is a
server push addressed by room (`notification:new`, `task:created`,
`task:updated`, `task:deleted`, `comment:new`, `project:updated`), so
authorisation is decided once at connect time and cannot be widened by the
client.

### Analytics and reporting (Phase 8)

`modules/analytics/` is a read-only module: it adds no tables, no views and no
writes. It aggregates over the Phase 2 reporting views (`v_project_progress`,
`v_timesheet_summary`) with JOINs, GROUP BY, aggregate functions and scalar
subqueries, and every list is either paginated or capped at 1000 rows.

Authorisation is applied in two layers:

1. the route gate (`report:read:own`, `team:read`, `report:export`) decides
   whether the caller may reach the endpoint at all;
2. the service scopes the rows — projects are limited to `project:read:any`
   holders, otherwise to projects the caller manages or belongs to; tasks reuse
   the Phase 5 visibility policy; employees and reports fall back to
   self-only rows for callers without a read-any permission.

Exports live in `services/report-export.service.js` and are deliberately
dependency-free: CSV (UTF-8 BOM), Excel as SpreadsheetML 2003 XML (`.xls` opens
natively in Excel/LibreOffice without a ZIP container) and a minimal PDF 1.4
writer with pagination and page numbers. One report definition
(`columns` + display-ready `rows`) feeds JSON, CSV, Excel and PDF, so the four
outputs can never disagree.

### Approvals and audit management (Phase 9)

Two complementary records exist, and the UI never confuses them:

- `activity_logs` — the human-readable Phase 1 feed written by
  `services/audit.service.js` (actions such as `created`, `updated`,
  `approval_requested`). This is what task/project timelines show.
- `audit_logs` — the governance trail written by
  `services/audit-trail.service.js`. Every row stores `prev_hash` and a SHA-256
  `record_hash` over a canonical payload, forming an append-only chain that
  `verifyChain()` recomputes. Database triggers reject UPDATE/DELETE, so the
  only available tamper attempt is a direct file edit, which the chain detects.

`modules/audit/` is read-only: `GET /audit/logs`, `/audit/summary`,
`/audit/verify` require `audit:read` (system administrator and organization
manager only). `GET /audit/approvals` additionally accepts `approval:decide`, so
a project manager can review decisions without seeing the governance log. Date
filters are inclusive calendar days expanded to UTC bounds in the service.

Milestones (`modules/projects/`) follow a deliberate lifecycle:

```
open ──request──▶ pending_approval ──approve──▶ completed
                         │
                         └────reject──▶ rejected ──request──▶ pending_approval
```

Completion is never accepted from a client. The requester may not approve their
own request; the default chain is project manager → project creator → active
administrator, and candidates who are the requester, inactive or lack
`approval:decide` are skipped rather than aborting the chain. An explicit
`approver_id` is validated strictly. Only the nominated approver may decide,
even if another caller holds `approval:decide`.

Coverage was extended in Phase 9: task create/update/reassign/deadline/status/
delete, task approval request/decision, milestone lifecycle, and an explicit
`user_role_changed` action (in addition to the old/new values already captured
by `user_updated`). Rows written before the chain existed (NULL `record_hash`)
are reported separately by `verifyChain()` as `legacy` and skipped, so old
databases do not appear tampered with.

### AI assistant (Phase 10)

`modules/ai/` follows the same route -> controller -> service -> repository
contract. It adds **no tables**: task plans, priority recommendations, deadline
risk analyses, workload suggestions and summaries are stored as `ai_recommendations`
rows with `kind` in `task_generation`, `priority`, `deadline_risk`, `workload`,
`summary`. Migration `008_phase10_ai.sql` grants `ai:review` to `project_manager`
on older databases and adds `idx_ai_recommendations_requester` for the daily
quota and "my recommendations" access paths.

| Concern | Implementation |
|---|---|
| Permissions | `ai:use`/`ai:review` open status, list and detail. Generation, review and apply require `ai:review`; service policies also enforce project manageability (`task_generation`), `task:create` on apply, task readability/updatability (`priority`), `time:read:any` (`workload`) and `project:read:any` for organisation-wide risk |
| Visibility | `ai.policy.js` mirrors the project/task policy. Owners always see their rows; reviewers see rows whose project/task they can read (global workload needs `time:read:any` + `report:read:any`; global risk needs `project:read:any`). Unauthorised detail returns 404 |
| Source honesty | With `AI_ENABLED=false` (default) generation runs `ai.local.js`, a deterministic rule engine, and stores `source: "local_rule_engine"`; with a provider configured it uses `ai.provider.js` and stores `source: "external_ai"`. Deadline risk stores deterministic `ruleBased` indicators and `aiPredictions` in separate fields; with no provider `aiPredictions.source` is `not_configured`. Workload/risk/summaries are advisory only and have no apply path |
| Prompt/output bounds | `ai.prompts.js` builds static prompts from authorised, trimmed context. `ai.service.js` fits context to `AI_MAX_INPUT_CHARS` (marking `contextTruncated`), rejects over-limit prompts `422 AI_INPUT_TOO_LARGE`, caps task suggestions, and the provider adapter enforces timeout, `max_tokens`, raw response size and `completion_tokens` limits |
| Output validation | `ai.output-validation.js` uses strict zod schemas plus semantic checks: bounded strings/arrays, known suggestion references, no duplicate/self/cyclic dependencies, dependency refs present, and risk prediction entity ids limited to the sent authorised context. Invalid output becomes safe `502 AI_INVALID_RESPONSE` (or `AI_RESPONSE_TOO_LARGE`), never raw provider text |
| Secret handling | API key is read once from config and sent only in the Authorization header. Responses, DTOs, audit logs, audit summaries and status omit the key, base URL, prompts and raw provider bodies |
| Quota | Stored recommendations requested by the caller since UTC midnight are counted before provider calls; `AI_DAILY_REQUEST_LIMIT` reached returns `429 AI_DAILY_LIMIT_REACHED` |
| Human lifecycle | Generation inserts `pending`. Review by `ai:review` moves to `accepted` or `rejected` once. Apply only accepts `accepted` structured `task_generation` (selected refs) or `priority`. Both apply paths run status check + data mutation in one `db.transaction`, mark `applied`, and roll back completely on failure. Legacy/unstructured rows are readable and reviewable but return `409 RECOMMENDATION_INCOMPATIBLE` on apply; advisory kinds return `409 RECOMMENDATION_NOT_APPLICABLE` |
| Audit | `ai_recommendation` is an allowed audit entity. Actions `ai_recommendation_generated`, `ai_recommendation_reviewed`, `ai_recommendation_applied` record identifiers, kind, source/model, status and usage metrics; activity logs use existing `created`/`updated` actions without prompts/output |
| Frontend | `frontend/pages/ai-assistant.html` (sidebar entry gated on `ai:use` or `ai:review`) shows mode/source/limits/quota, generation forms, history filters, and a detail/review/apply panel. `project-detail.html` and `task-detail.html` embed the shared `assets/js/ai-ui.js` review panel for contextual generation, review and explicit apply. The local rule engine is labelled "not AI" and risk always separates rules from AI predictions |

Provider failures used in testing map to safe codes: `AI_PROVIDER_ERROR`,
`AI_PROVIDER_TIMEOUT`, `AI_INVALID_RESPONSE`, `AI_RESPONSE_TOO_LARGE`; no
recommendation is stored for a failed generation and no fallback result is
fabricated. Environment configuration is documented in `.env.example` and
`docs/SETUP.md`.


## 6. Validation

`middleware/validate.js` parses with zod and **replaces** `req.body` / `req.query` /
`req.params` with the parsed value. Consequences:

- unknown keys are rejected (`.strict()` on update schemas), so a client cannot
  smuggle a column into an update;
- types are coerced once, at the edge â€” services never re-check;
- failures are `422` with `details: [{ field, code, message }]`, not a 500.

## 7. File uploads

Three independent gates, all of which must pass:

1. **Extension allow-list** (`.jpg .jpeg .png .gif .pdf .doc .docx .xls .xlsx .zip .mp4 .txt`).
2. **Magic-byte sniffing** of the buffered content, matched against the extension family.
3. **Server-chosen stored name**: `crypto.randomUUID()` + the validated extension.

The client's filename is only ever stored as a *display* name in the database
(collapsed to a safe charset). Files are written `0640` under the configured
upload root, which is resolved absolutely at startup so the process working
directory cannot change where they land.

`/uploads` is served with `Content-Disposition: attachment`,
`X-Content-Type-Options: nosniff` and `Content-Security-Policy: default-src 'none'; sandbox`,
so even a mis-stored file cannot execute in the browser.

## 8. Background jobs

`jobs/index.js` owns scheduling; each job is a module exporting `{ name, run }`.
The deadline reminder is idempotent per `(user, task, day)`, uses the database clock
rather than the process clock, skips overlapping runs, and returns a summary object
instead of writing to the console. It also checks the recipient's `email`
preference before sending the reminder e-mail, and skips the in-app row when the
user has disabled that channel.

Jobs run in-process, as in the original build. Moving them to a separate worker is
now a deployment change (delete the `start()` call, add a worker entry point), not a
rewrite.

## 9. Configuration

One module reads `process.env`. It loads `.env` from the project root regardless of
the current working directory, coerces types, and collects **all** problems before
failing, so a misconfiguration produces one readable block instead of a 500 an hour
later:

```
âœ– Invalid environment configuration

  Config file: â€¦/Task-Management-System-main/.env

    â€¢ JWT_SECRET is required but missing or empty
```

## 10. Deliberate deviations from the brief

| Brief | Implemented | Reason |
|---|---|---|
| `bcrypt` | `bcryptjs` | Same hash format (`$2a$`/`$2b$`), so existing `password_hash` values keep working; no native build step on Windows. Swapping to `bcrypt` is a one-line change in `auth.service.js`. |
| MySQL + `mysql2` | SQLite via Node's built-in `node:sqlite` | The Phase 0 audit could not obtain MySQL credentials, so no runtime verification was possible. SQLite removes the external dependency without changing the schema design or the API. See `docs/DATABASE_SQLITE.md`. |
| Swagger UI | `backend/docs/openapi.yaml` | Spec is complete and importable; no UI dependency added to the runtime. Serve it with any OpenAPI viewer. |
