# API Documentation

TaskFlow Pro exposes one implementation through two mount points:

| Mount | Purpose |
|---|---|
| `/api/v1` | **Canonical** versioned API: standard envelope, pagination metadata, stable error codes |
| `/api` | Compatibility facade with the response shapes used by the shipped frontend (same handlers/rules) |

The full per-endpoint parameter and response reference (with Zod field notes)
lives in [`backend/docs/API.md`](backend/docs/API.md); the machine-readable
OpenAPI description is in [`backend/docs/openapi.yaml`](backend/docs/openapi.yaml).
This document is the working guide: conventions, role boundaries, endpoint
map, workflows and runnable examples. Browser pages call same-origin endpoints;
there is no separate frontend server to configure.

---

## 1. Conventions

### Base URL and content type

```
https://tasks.example.com/api/v1
http://localhost:5000/api/v1        # local development
```

JSON requests use `Content-Type: application/json`. The built-in JSON body
limit is `JSON_BODY_LIMIT` (default `1mb`). File uploads use
`multipart/form-data`. Server-sent CSV/Excel/PDF exports are downloaded as
attachments; the file attachment endpoint uses `multipart/form-data` with the
field name `file`.

### Success envelope

```json
{
  "success": true,
  "data": { "id": 12, "title": "Example" },
  "meta": { "requestId": "…", "page": 1, "limit": 25, "total": 1 }
}
```

List endpoints that paginate return `data` as an array and page details in
`meta` (`page`, `limit`, `total`, `totalPages` or module-specific fields).
Some singleton/detail endpoints omit `meta`. File/export/health endpoints can
return their native content type; use the `Content-Type` and
`Content-Disposition` headers.

### Error envelope

```json
{
  "success": false,
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Validation failed",
    "details": [{ "path": "title", "message": "Task title is required" }]
  },
  "meta": { "requestId": "…" }
}
```

Common HTTP statuses/codes: `400 VALIDATION_ERROR`, `401 UNAUTHENTICATED`
(missing/expired/revoked token), `403 FORBIDDEN`/`CORS_BLOCKED`/
`AI_DAILY_LIMIT_REACHED`, `404 NOT_FOUND` (also used for inaccessible
resources to avoid existence leaks), `409 CONFLICT` (duplicate/blocked
transition, `RECOMMENDATION_NOT_ACCEPTED`, `RECOMMENDATION_NOT_APPLICABLE`),
`413 UPLOAD_TOO_LARGE`, `415 UNSUPPORTED_FILE_TYPE`, `422` where a
business-rule validation cannot be expressed as 400, `429 RATE_LIMITED` with
`Retry-After`, and safe `500` responses with the request id. Unexpected
errors never include stack traces, SQL or provider responses.

Every response includes an `X-Request-Id` style correlation value (also in
error meta/log lines). Quote it when investigating logs.

### Authentication and sessions

Protected routes require:

```
Authorization: Bearer <JWT>
```

The JWT is HS256, has a pinned issuer/audience, is short-lived
(`JWT_EXPIRES_IN`, default `2h`) and carries a `jti` that maps to a live row in
`user_sessions`. The middleware re-loads the user, active flag and role from
the database on each request. Therefore:

* logout revokes the current session immediately;
* logout-all revokes every session for the user;
* deactivating a user invalidates outstanding tokens;
* changing a password invalidates other sessions as implemented by the auth
  service (change-password rotates/revokes as required).

Failed login/register/forgot/reset attempts use the authentication rate limit
(default 10 per 15 min per client). Global requests are limited by default to
300 per 15 min. Both are configurable with `AUTH_RATE_LIMIT_*` and
`RATE_LIMIT_*`. Behind HTTPS the reverse proxy must be the only hop so
`X-Forwarded-For` is trusted correctly (`trust proxy` = 1).

### Roles and permissions

Six canonical roles exist: `system_admin`, `organization_manager`,
`project_manager`, `team_leader`, `employee`, `viewer`. Legacy input names
`admin` and `task_manager` are normalized. Public registration always creates
a `viewer`; only an authorized user manager/admin can assign elevated roles,
subject to the escalation rule (an actor cannot grant a role above their own
authority).

| Capability (examples) | system_admin | organization_manager | project_manager | team_leader | employee | viewer |
|---|---:|---:|---:|---:|---:|---:|
| Organization-wide reports/exports | yes | yes | project scope | no | own/assigned scope | no |
| Audit logs and hash verification | yes | yes | no | no | no | no |
| Manage users/departments/teams | yes | yes | limited member visibility | team memberships | no | no |
| Create projects | yes | yes | yes | no | no | no |
| Manage/read projects | yes | yes | own/managed/member | member scope | member scope | member scope |
| Create/update/assign tasks | yes | yes | project scope | project member scope | own/assigned | no |
| Approve tasks/milestones | yes | yes | permitted chain | permitted chain | only with extra approval grant | no |
| Track own time | yes | yes | yes | yes | yes | no |
| Approve timesheets | yes | yes | team/project scope | scope | no | no |
| AI generation/assistance | yes | yes | project scope with `ai:use` | with `ai:use` | with `ai:use` in scope | no |
| Review/apply AI recommendations | yes | yes | yes (if granted) | no | no | no |

Exact grants are data-driven (`roles`, `permissions`, `role_permissions`):
53 permissions and 194 grants are seeded from
`backend/database/seeds/001_reference_data.sql`. Endpoint routes enforce both
the permission gate and resource-level ownership/scope checks; a role that
can read "any" task still cannot bypass AI review/approval gates.

### Pagination, filtering, sorting

Paginated lists accept `page` (default 1) and `limit` (module-capped, often
max 100) and return `meta`. Common query filters include `search`, `status`,
`priority`, `project_id`, `assigned_to`, `sort`/`order` (check each endpoint
section). Search terms are parameterized; SQL wildcard characters in user
input are escaped and matched literally. Unknown query fields are rejected by
strict Zod schemas on several endpoints, so use documented names.

---

## 2. Endpoint map (`/api/v1`)

### Health — public

| Method | Path | Purpose |
|---|---|---|
| GET | `/health` | Liveness (`{ status: "ok", time }`), no DB probe |
| GET | `/health/ready` | Readiness: DB connectivity/schema probe, latency, tables/missing tables; `503` when degraded |

### Auth

| Method | Path | Auth / notes |
|---|---|---|
| POST | `/auth/register` | Public; creates a `viewer`; password policy enforced; can be disabled in production policy |
| POST | `/auth/login` | Public; returns `token`, user, session info; auth rate limit |
| POST | `/auth/forgot-password` | Public; always returns a generic response; when the account is active and SMTP is configured, e-mails a one-time reset link to `/pages/reset-password.html?token=...`; raw token is never returned in the API response |
| POST | `/auth/reset-password` | Public; single-use hashed reset token |
| GET | `/auth/profile` | Own profile |
| PUT | `/auth/profile` | Update own name/phone/avatar fields as allowed |
| PUT | `/auth/change-password` | Current password required; policy enforced |
| GET | `/auth/sessions` | List own sessions |
| DELETE | `/auth/sessions/:id` | Revoke one own session |
| POST | `/auth/logout` | Revoke current session |
| POST | `/auth/logout-all` | Revoke all sessions |

### Users, departments, teams

| Method | Path | Permission highlights |
|---|---|---|
| GET | `/users` | `user:read:any`; filters/pagination |
| GET | `/users/assignable` | `user:list:assignable` for pickers |
| GET | `/users/:id` | `user:read:any` |
| POST | `/users` | `user:create`; escalation rule applies |
| PUT/PATCH | `/users/:id` | `user:update:any`; role change subject to escalation |
| DELETE | `/users/:id` | `user:deactivate`; cannot delete/deactivate last admin |
| POST | `/users/:id/reset-password` | `user:update:any`; administrative reset |
| GET | `/users/:id/activity` | `user:read:any` + `activity:read:any` |
| GET/POST | `/departments`, `/departments/:id`, `/departments/:id/members`, `/departments/:id/teams` | department read/create/update/delete/membership permissions |
| GET/POST/PATCH/DELETE | `/teams`, `/teams/:id`, `/teams/:id/members`, `/teams/:id/members/:userId` | team permissions; leader/membership validation |

### Projects and milestones

| Method | Path | Notes |
|---|---|---|
| GET | `/projects`, `/projects/stats`, `/projects/:id` | Membership/read scope; filters `status`, `priority`, `search`; stats accessible to `project:read:own` |
| POST | `/projects` | `project:create`; `manager_id` must be active and becomes a project member; optional `memberIds` |
| PATCH | `/projects/:id` | `project:update` (manager or elevated role in scope) |
| DELETE | `/projects/:id` | Archive/delete semantics per service policy; `project:delete` |
| POST | `/projects/:id/restore` | `project:restore` (archived projects) |
| GET/POST | `/projects/:id/members` | List or add members |
| DELETE | `/projects/:id/members/:userId` | Remove member; project manager cannot be removed |
| GET/POST | `/projects/:id/milestones` | List/create milestones (`status` starts `open`) |
| PATCH/DELETE | `/projects/:id/milestones/:milestoneId` | Update/remove milestone (approved milestones have guards) |
| POST | `/projects/:id/milestones/:milestoneId/approvals` | Request milestone approval; self-approval refused |
| POST | `/projects/:id/milestones/:milestoneId/approvals/:approvalId/approve` | Approve; marks milestone completed transactionally |
| POST | `/projects/:id/milestones/:milestoneId/approvals/:approvalId/reject` | Reject with reason |

Example milestone approval body:

```json
{ "approver_id": 7, "note": "Ready for customer sign-off" }
```

The `approve`/`reject` action can also carry `{ "note": "…" }` where the
endpoint accepts it. If `approver_id` is omitted, the service selects the
default chain (project manager → creator → administrator), skipping the
requester.

### Tasks, subtasks, dependencies, templates

| Method | Path | Notes |
|---|---|---|
| GET | `/tasks`, `/tasks/stats`, `/tasks/logs` | List/page/filter task scope; stats and activity |
| POST | `/tasks` | `task:create`; body includes `title`, `project_id`, optional `description`, `priority`, `status` (`todo` default), `assigned_to`, `due_date`, `start_date`, `estimated_hours`, `parent_task_id` |
| GET | `/tasks/:id` | Resource-checked read; includes related detail per controller |
| PUT | `/tasks/:id` | Resource-checked update |
| PATCH | `/tasks/:id/status` | Resource-checked lifecycle transition; `{ "status": "inprogress" }` |
| DELETE | `/tasks/:id` | Resource-checked delete/archive per policy |
| GET/POST | `/tasks/:id/subtasks` | One-level subtasks; parent completion/progress rules |
| GET/POST | `/tasks/:id/dependencies` | Add dependency (cycle/self/duplicate checks) |
| DELETE | `/tasks/:id/dependencies/:dependencyId` | Remove dependency |
| POST | `/tasks/:id/dependencies/:dependencyId/waive` | `task:approve`; records waiver reason, audited |
| GET/POST | `/tasks/task-templates` | List/create templates |
| GET/PUT/DELETE | `/tasks/task-templates/:templateId` | Read/update/delete template (creator or `task:update:any`) |
| POST | `/tasks/from-template` | Instantiate a template tree atomically |
| POST | `/tasks/:id/comments` | Add comment (resource-checked) |
| POST | `/tasks/:id/attachments` | Multipart `file` upload; magic-byte/extension/size checks; store UUID name |
| DELETE | `/tasks/:id/attachments/:attachmentId` | Remove attachment and stored file under policy |
| POST | `/tasks/:id/approvals` | Request task approval; self-approval refused; default escalation chain |
| GET | `/tasks/:id/approvals` | List approval requests in task scope |
| POST | `/tasks/:id/approvals/:approvalId/approve` | Approve task; completion/status rules apply |
| POST | `/tasks/:id/approvals/:approvalId/reject` | Reject request |

Task status values: `backlog`, `todo`, `inprogress`, `in_review`, `blocked`,
`completed`, `cancelled`; `done` is accepted as an input alias for
`completed`. Completed tasks cannot be marked complete while a mandatory
dependency is open and unwaived. Illegal transitions return `409`.

Example task creation:

```json
{
  "title": "Implement onboarding checklist",
  "description": "Build the first-run checklist page.",
  "project_id": 12,
  "priority": "high",
  "status": "todo",
  "assigned_to": 7,
  "due_date": "2027-01-15",
  "estimated_hours": 8
}
```

Example dependency creation:

```json
{ "depends_on_task_id": 44, "dependency_type": "finish_to_start", "is_mandatory": true, "lag_days": 0 }
```

Example waiver:

```json
{ "reason": "Client approved parallel work; dependency waived" }
```

Example template creation (tree supplied in the documented `items` shape)
uses `POST /tasks/task-templates`, then `POST /tasks/from-template` with
`{ "template_id": 3, "project_id": 12 }`. See `backend/docs/API.md` for the
exact nested item fields.

### Time tracking and workload

| Method | Path | Notes |
|---|---|---|
| GET | `/time/timer` | Current running timer for the caller |
| POST | `/time/timer/start` | Start timer on a task; one running timer per user (DB unique index) |
| POST | `/time/timer/stop` | Stop timer, create entry/logged minutes |
| GET/POST | `/time/entries` | List own/visible entries; create manual entry (`task_id`, `entry_date`, `minutes`, `description`, optional `billable`) |
| GET/PUT/DELETE | `/time/entries/:id` | Own draft/unlocked entries unless elevated |
| GET/POST | `/time/timesheets` | List/create weekly timesheet; `week_start` must be Monday (`YYYY-MM-DD`) |
| GET | `/time/timesheets/:id` | Timesheet details |
| POST | `/time/timesheets/:id/submit` | Submit draft/returned; locks entries |
| POST | `/time/timesheets/:id/approve` | `time:approve`; stores reviewer/comment, locks as approved |
| POST | `/time/timesheets/:id/reject` | `time:approve`; returns entries to editable state |
| GET | `/time/workload` | Per-user allocated/logged/remaining hours and utilization; scoped by role/project membership |
| GET | `/time/reports/estimated-vs-actual` | Estimated vs logged comparison |
| GET | `/time/reports/utilization` | Utilization report |
| GET | `/time/reports/by-project` | Time grouped by project |
| GET | `/time/reports/by-task` | Time grouped by task |
| GET | `/time/reports/weekly-trends` | Weekly trend report |

Example manual entry:

```json
{
  "task_id": 45,
  "entry_date": "2026-12-22",
  "minutes": 90,
  "description": "Built checklist state handling",
  "billable": false
}
```

Approval/rejection bodies accept `{ "comment": "…" }` (optional where the
validator allows an empty body). Approved entries are immutable; a rejected
timesheet can be corrected and resubmitted.

### Notifications and preferences

| Method | Path | Notes |
|---|---|---|
| GET | `/notifications` | Paginated inbox (`unreadOnly`, `type`, `limit`, `page`); returns `meta.total` |
| GET | `/notifications/unread-count` | `{ unread: n }` |
| GET | `/notifications/preferences` | Per-event channel preferences |
| PUT | `/notifications/preferences` | Update preferences |
| PATCH / PUT | `/notifications/read-all` | Mark all own notifications read |
| PATCH / PUT | `/notifications/:id/read` | Mark one own notification read |
| DELETE | `/notifications/:id` | Delete one own notification |

Legacy UI calls under `/api/users/notifications/*` remain supported through
the notifications compatibility router. Socket.IO emits `notification` events
to the authenticated user room; token/session authorization applies to the
socket handshake.

### Analytics, reports and exports

| Method | Path | Notes |
|---|---|---|
| GET | `/analytics/overview` | Dashboard KPIs (`projects`, `tasks`, `statusDistribution`, `performance`) scoped to caller |
| GET | `/analytics/projects` | Paginated project metrics/health |
| GET | `/analytics/employees` | Employee workload/metrics |
| GET | `/analytics/teams` | Team metrics |
| GET | `/analytics/reports/:kind` | JSON report (`projects`, `tasks`, `employees`, `overdue`, `time`, etc.); kinds validated |
| GET | `/analytics/reports/:kind/export?format=csv|excel|pdf` | File download; requires `report:export`; content-disposition attachment |

Exports are scoped exactly like their JSON counterparts. CSV uses escaped
cells; Excel is an HTML-table `.xls` compatible export; PDF is a minimal
generated PDF. `GET /analytics/reports/overdue/export?format=csv` returns
`text/csv`. PDF/Excel support is for tabular export, not print-perfect layout.

### Audit and approval history

| Method | Path | Notes |
|---|---|---|
| GET | `/audit/logs` | `audit:read`; paginated/filterable audit entries; immutable hash-chained rows |
| GET | `/audit/summary` | `audit:read`; aggregate counts/date ranges |
| GET | `/audit/verify` | `audit:read`; recomputes chain and reports `{ valid, checked, brokenAt? }` |
| GET | `/audit/approvals` | `audit:read` or `approval:decide`; unified approval history (tasks, milestones, timesheets) |

Audit filters usually include `user_id`, `action`, `entity_type`, `entity_id`,
`from`/`to`, `page`, `limit`. AI audit entries intentionally omit prompts, raw
provider responses, API keys and secrets.

### AI assistant (human-in-the-loop)

| Method | Path | Notes |
|---|---|---|
| GET | `/ai/status` | Current mode (`local` or external configuration status), quota limits/usage; never returns keys |
| GET | `/ai/recommendations` | Paginated recommendations visible to caller; filters by kind/status/project/task |
| GET | `/ai/recommendations/:id` | Recommendation details, source, status, result, review/application metadata |
| POST | `/ai/recommendations/:id/review` | `ai:review`; `{ "decision": "accept" \| "reject", "note": "…" }`; only `pending` can be reviewed |
| POST | `/ai/recommendations/:id/apply` | `ai:review`; requires `accepted`; only `task_generation`/`priority`; transactional |
| POST | `/ai/projects/:id/tasks/generate` | Generate a task plan from project context / optional `description`, `focus`; quota checked before provider call |
| POST | `/ai/projects/:id/summary` | Project summary recommendation (advisory only) |
| POST | `/ai/tasks/:id/priority` | Priority recommendation for one task |
| POST | `/ai/workload-recommendations` | Advisory workload/reassignment suggestions (never auto-applied) |
| POST | `/ai/risk-analysis` | `{ "project_id": 12 }` or task scope; separates deterministic `ruleBased` indicators from optional `aiPredictions` |

Lifecycle and source labels:

1. Every generation starts `pending` with `source: "local_rule_engine"` or
   `source: "external_ai"` (only when `AI_ENABLED=true`, a provider URL, key
   and model are configured and the provider call succeeds).
2. A reviewer with `ai:review` accepts or rejects. Acceptance changes status
   to `accepted`; it does **not** modify tasks.
3. Apply requires `accepted` and (for task plans) explicit selected suggestion
   refs: `{ "refs": ["T1", "T2"] }`. A task plan apply creates a parent task
   plus subtasks/dependencies in one transaction and includes
   `application.taskCount`, `subtaskCount`, `dependencyCount`.
4. A failed transactional apply rolls back all task writes and leaves the
   recommendation `accepted`. Re-applying an already-applied recommendation
   returns `409`.
5. Only `task_generation` and `priority` are applicable. `summary`, risk
   analysis and workload suggestions are advisory; applying them returns
   `409 RECOMMENDATION_NOT_APPLICABLE`.
6. Quota is counted per requester per UTC day **before** calling an external
   provider. Exceeding the daily limit returns `429 AI_DAILY_LIMIT_REACHED`.
   Failures from a provider (timeout, HTTP error, malformed JSON, schema
   violation) map to safe errors and store no recommendation row.
7. External provider requests send the API key only in the `Authorization`
   header. Prompts, keys, raw responses and provider error bodies are not
   logged or audited. Set `AI_PROVIDER=openai-compatible`,
   `AI_API_BASE_URL`, `AI_API_KEY`, `AI_MODEL` for external mode.

Example generate/review/apply sequence:

```http
POST /api/v1/ai/projects/12/tasks/generate
Authorization: Bearer <token>
Content-Type: application/json

{ "description": "Create onboarding steps: account setup, identity verification, welcome email, audit report.", "focus": "delivery plan" }
```

Response data (abridged):

```json
{
  "id": 31,
  "kind": "task_generation",
  "status": "pending",
  "source": "local_rule_engine",
  "result": {
    "suggestions": [
      { "ref": "T1", "title": "Account setup", "priority": "high", "subtasks": [] },
      { "ref": "T2", "title": "Identity verification", "priority": "high", "subtasks": [] }
    ]
  }
}
```

Then `POST /api/v1/ai/recommendations/31/review` with
`{ "decision": "accept" }`, then `POST /api/v1/ai/recommendations/31/apply`
with `{ "refs": ["T1", "T2"] }`. Priority recommendation flow is the same
except apply takes `{}` and returns `application.newPriority`.

---

## 3. Practical examples

Replace `https://tasks.example.com` and values with your own. Do not paste real
passwords into shared terminals/logs.

### Login and reuse the bearer token

Bash / curl:

```bash
BASE="https://tasks.example.com/api/v1"
TOKEN=$(curl -sS -X POST "$BASE/auth/login" \
  -H 'Content-Type: application/json' \
  -d '{"email":"admin@example.com","password":"<your-password>"}' |
  node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).data.token))")
curl -sS "$BASE/auth/profile" -H "Authorization: Bearer $TOKEN"
```

PowerShell:

```powershell
$base = 'https://tasks.example.com/api/v1'
$login = Invoke-RestMethod -Method Post -Uri "$base/auth/login" `
  -ContentType 'application/json' `
  -Body (@{ email = 'admin@example.com'; password = '<your-password>' } | ConvertTo-Json)
$headers = @{ Authorization = "Bearer $($login.data.token)" }
Invoke-RestMethod -Uri "$base/auth/profile" -Headers $headers
```

### Create a project, add a task, move status

```bash
curl -sS -X POST "$BASE/projects" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"name":"Customer Onboarding Portal","code":"ONBOARD","description":"Build the onboarding portal","manager_id":3,"status":"active","priority":"high","start_date":"2026-12-22","end_date":"2027-03-31","memberIds":[5,7]}'

curl -sS -X POST "$BASE/tasks" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"title":"Implement checklist page","project_id":12,"priority":"high","assigned_to":7,"due_date":"2027-01-15","estimated_hours":8}'

curl -sS -X PATCH "$BASE/tasks/45/status" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"status":"inprogress"}'
```

Project creation requires `manager_id`. `memberIds` is a convenience array of
user ids added as project members (the manager is always added). Some clients
use the dedicated member endpoints instead.

### Upload an attachment

```bash
curl -sS -X POST "$BASE/tasks/45/attachments" \
  -H "Authorization: Bearer $TOKEN" \
  -F "file=@./design-spec.pdf"
```

Allowed extensions and magic-byte checks are enforced (for example PDF, PNG,
JPEG, GIF, WebP, plain text/CSV, common Office zip formats per the upload
validator). Files larger than `UPLOAD_MAX_FILE_SIZE_BYTES` (default 10 MiB)
return `413`. Missing stored upload paths return `404` plain text, not the SPA.

### Filter and page tasks

```bash
curl -sS "$BASE/tasks?limit=25&page=2&status=todo&priority=high&search=onboarding&sort=due_date&order=asc" \
  -H "Authorization: Bearer $TOKEN"
```

Use the response `meta` for page counts. Only documented filter names are
accepted. Arrays in JSON (`memberIds`, `refs`, etc.) use their exact camelCase
names as shown; other fields such as `project_id`, `manager_id`, `due_date`
are snake_case per the validators.

### Analytics overview and export

```bash
curl -sS "$BASE/analytics/overview" -H "Authorization: Bearer $TOKEN"
curl -sS -OJ "$BASE/analytics/reports/projects/export?format=csv" \
  -H "Authorization: Bearer $TOKEN"
```

Use `format=csv`, `excel` or `pdf`. Export requires `report:export` (for
example `system_admin`, `organization_manager`, `project_manager` subject to
scope); `team_leader` receives `403`.

### AI priority flow

```bash
curl -sS -X POST "$BASE/ai/tasks/45/priority" -H "Authorization: Bearer $TOKEN"
# note the returned recommendation id and suggestedPriority
curl -sS -X POST "$BASE/ai/recommendations/57/review" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"decision":"accept","note":"Agree with deadline pressure"}'
curl -sS -X POST "$BASE/ai/recommendations/57/apply" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{}'
```

### Monitor health from scripts

```bash
node --disable-warning=ExperimentalWarning scripts/check-health.js \
  --url http://127.0.0.1:5000 --timeout 3000
# exit 0 only when both liveness and readiness are healthy; exit 1 otherwise
```

`GET /api/v1/health` returns liveness; `GET /api/v1/health/ready` returns
`200` only when the database probe and required tables are healthy, otherwise
`503` with `database.missingTables`.

---

## 4. Pagination and error-handling client guidance

* Retry `429` only after `Retry-After`; do not bypass authentication rate
  limits.
* Treat `401` as "clear token and sign in again"; do not retry with the same
  token.
* Distinguish `403` (permission/policy) from `404` (out of scope or missing;
  some policy checks intentionally return 404 to hide existence). Do not infer
  existence from a 404.
* For uploads validate size/type client-side as a convenience; the server is
  authoritative.
* For AI recommendations, always present the reviewer UI and only call apply
  after explicit acceptance; never auto-apply summary/risk/workload outputs.
* For writes that may succeed but whose response is lost, re-read the
  resource before retrying; duplicate approvals/applications return conflict
  errors.

## 5. Compatibility and source of truth

The legacy `/api` mount exists because the original frontend pages call
unversioned paths and expect older response shapes (for example login
`{ token, user }` rather than only the canonical envelope). Both mounts are
backed by the same controllers/services/routes; do not create new clients
against `/api`. Existing legacy notification endpoints under
`/api/users/notifications/*` remain for the UI. When this summary and
`backend/docs/API.md` differ on a field name, the Zod validator and canonical
API reference win; update the docs with the change.
