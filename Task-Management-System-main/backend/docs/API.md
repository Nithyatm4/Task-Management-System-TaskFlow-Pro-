# TaskFlow Pro — API Reference (v1, Phases 1–9)

Base URL: `http://localhost:5000/api/v1`

> **Compatibility:** every route below is also served under `/api` in the shape the
> frontend shipped today expects (bare arrays, `{ message }` objects). See
> `MIGRATION.md`. New clients must use `/api/v1`.

## Conventions

### Authentication

All routes except `POST /auth/register`, `POST /auth/login`,
`POST /auth/forgot-password`, `POST /auth/reset-password` and `GET /health*`
require a bearer token:

```
Authorization: Bearer <jwt>
```

The token is an HS256 JWT with claims `{ sub, role, name, jti, iat, exp, iss, aud }`.
Every token is bound to a row in `user_sessions` through its `jti`. **The server does
not trust `role` from the token** — `authenticate` re-loads the user AND the session
on every request, and rejects the token when the account is deactivated, the session
was revoked (logout, password change, deactivation, admin reset) or the session
expired. A short-lived JWT therefore behaves like a real server-side session.

### Success envelope

```json
{ "success": true, "data": { }, "meta": { } }
```

`meta` is present only on list endpoints (`page`, `limit`, `total`, `totalPages`,
`hasNext`, `hasPrev`).

### Error envelope

```json
{
  "success": false,
  "error": { "code": "VALIDATION_ERROR", "message": "Request validation failed", "details": [ ] },
  "requestId": "0f5c1f7e-…"
}
```

`requestId` matches the `X-Request-Id` response header and the corresponding
server log line. Internal details are never included.

### Common error codes

| Code | HTTP | Meaning |
|---|---|---|
| `VALIDATION_ERROR` | 422 | Field-level validation failed (`details[]`) |
| `BAD_REQUEST` | 400 | Malformed or contradictory input |
| `UNAUTHORIZED` / `TOKEN_MISSING` / `TOKEN_INVALID` / `TOKEN_EXPIRED` | 401 | Not authenticated |
| `SESSION_REVOKED` / `SESSION_EXPIRED` / `SESSION_NOT_FOUND` | 401 | The bound server-side session is gone (logout, password change, deactivation, admin reset, expiry) |
| `ACCOUNT_INACTIVE` / `ACCOUNT_DISABLED` | 401/403 | Token belongs to a deactivated account |
| `INVALID_CREDENTIALS` | 401 | Wrong email or password |
| `FORBIDDEN` / `ROLE_REQUIRED` / `PERMISSION_DENIED` / `TASK_ACCESS_DENIED` | 403 | Authenticated but not allowed |
| `ROLE_ESCALATION` | 403 | Attempt to create/promote/assign a role above the caller's rank |
| `SELF_DEMOTION` / `SELF_DELETE` / `SELF_RESET_PASSWORD` | 400 | Caller is the target of a forbidden self-action |
| `LAST_ADMIN` | 409 | The last active system administrator would lose protection |
| `RESET_TOKEN_INVALID` | 400 | Unknown, used or expired password-reset token |
| `NOT_FOUND` / `TASK_NOT_FOUND` / `USER_NOT_FOUND` / `TEAM_NOT_FOUND` / `DEPARTMENT_NOT_FOUND` | 404 | No such resource, or not visible to you |
| `ROUTE_NOT_FOUND` | 404 | No such endpoint |
| `CONFLICT` / `EMAIL_TAKEN` / `TEAM_NAME_TAKEN` / `DEPARTMENT_NAME_TAKEN` / `ALREADY_MEMBER` | 409 | Uniqueness violation |
| `PAYLOAD_TOO_LARGE` / `FILE_TOO_LARGE` / `BODY_TOO_LARGE` | 413 | Over the configured limit |
| `UNSUPPORTED_FILE_TYPE` / `FILE_CONTENT_MISMATCH` | 415 | Upload rejected |
| `INVALID_JSON` | 400 | Body is not valid JSON |
| `RATE_LIMITED` | 429 | Too many requests (`Retry-After` header) |
| `INTERNAL_ERROR` | 500 | Unexpected failure — quote the `requestId` |
| `DATABASE_UNAVAILABLE` | 503 | Database unreachable |
| `SERVICE_UNAVAILABLE` | 503 | Readiness probe failed |

### Pagination

`?page=1&limit=20` on every list endpoint. `limit` is clamped to 100.

### Roles

Six canonical roles live in the `roles` table; grants live in `role_permissions`
and are loaded by `services/permission.service.js` (short-TTL cache).

| Role | Rank | Capabilities |
|---|---|---|
| `system_admin` | 60 | everything, including user/department administration, permissions and password resets |
| `organization_manager` | 50 | workspace-wide task/project/team/department visibility and management; no system administration |
| `project_manager` | 40 | all visible tasks, assignment, team management, assignable-user list |
| `team_leader` | 30 | manages their own teams and members, tasks for those teams |
| `employee` | 20 | their own tasks, timesheets and notifications |
| `viewer` | 10 | read-only on visible items; may comment and attach |

Escalation rules enforced by the service layer: only `system_admin` can create
another `system_admin`; nobody can create, promote to, or edit a role ranked above
their own (`403 ROLE_ESCALATION`); an administrator cannot demote or deactivate
themselves (`400 SELF_DEMOTION` / `400 SELF_DELETE`); the last active system
administrator is protected (`409 LAST_ADMIN`).

The legacy aliases `admin` (→ `system_admin`) and `task_manager` (→
`project_manager`) are still accepted on input and persisted as canonical values.

---

## Auth

### `POST /auth/register` — public

Creates a `viewer`. The request body's `role` is ignored; privileged accounts are
created by an administrator.

| Field | Type | Rules |
|---|---|---|
| `name` | string | 2–100 chars |
| `email` | string | valid e-mail, lower-cased, max 150 |
| `password` | string | 8–128 chars |

```json
{ "success": true, "data": { "token": "eyJ…", "user": { "id": 4, "name": "Asha", "email": "asha@corp.io", "role": "viewer", "permissions": ["task:read:own", "…"], "mustChangePassword": false } } }
```

`user.permissions` is the caller's grant list from `role_permissions` (`*` for
`system_admin`); frontend navigation uses it for role-aware menus.

Errors: `422` validation · `409 EMAIL_TAKEN` · `429 RATE_LIMITED`.

### `POST /auth/login` — public

```json
{ "email": "asha@corp.io", "password": "…" }
```

Returns `{ token, user }` with the same shape as register. `mustChangePassword`
is `true` right after an administrator reset, and the UI forces a password
change before any other page. Errors: `401 INVALID_CREDENTIALS` (identical message
for unknown e-mail and wrong password) · `403 ACCOUNT_DISABLED` · `429`.

### `GET /auth/profile` — authenticated

Returns the caller's full profile, including the new employee fields:

`{ id, name, email, role, permissions, avatar, departmentId, departmentName,
managerId, managerName, employeeCode, jobTitle, phone, hireDate, timezone,
capacityHoursPerWeek, isActive, mustChangePassword, lastLoginAt, createdAt, updatedAt }`.

### `PUT /auth/profile` — authenticated

Self-service update of contact fields only (roles, e-mail, department and manager
are admin territory):

| Field | Type | Notes |
|---|---|---|
| `phone` | string ≤ 30 / null | contact phone |
| `timezone` | string ≤ 64 | IANA name, coerced to `UTC` when absent |
| `avatar` | string ≤ 255 / null | profile avatar |
| `name` | string 2–100 | display name |

Audit actions: `profile_updated`.

### `PUT /auth/change-password` — authenticated

| Field | Type | Rules |
|---|---|---|
| `currentPassword` | string | must match |
| `newPassword` | string | 8–128 chars, must differ from current |
| `confirmPassword` | string | optional; when present must equal `newPassword` |

Returns `{ changed: true }`. Every **other** session of the user is revoked
(`password_changed`); the current session stays alive so the UI can continue
and clear `mustChangePassword`. Errors: `401 WRONG_PASSWORD` · `422`.

### `POST /auth/forgot-password` — public

```json
{ "email": "asha@corp.io" }
```

Always returns `200 { sent: true }` with a generic message — no user
enumeration. When the account exists, a one-time token is created (SHA-256
hash stored in `password_reset_tokens`, 60-minute TTL, previous open tokens
invalidated), all the user's sessions are revoked, and
`mustChangePassword` is set. The plaintext link is delivered by e-mail only and
is never logged or echoed.

### `POST /auth/reset-password` — public

```json
{ "token": "one-time reset token", "password": "new password", "confirmPassword": "new password" }
```

Consumes the token (single use), sets the hashed password and returns
`{ done: true }`. Errors: `400 RESET_TOKEN_INVALID` (unknown, used or expired) · `422`.

### `GET /auth/sessions` — authenticated

The caller's active sessions, newest first:

`[{ id, userAgent, ipAddress, createdAt, lastUsedAt, expiresAt, current }]`.

`current` is the session the presented token belongs to.

### `DELETE /auth/sessions/:id` — authenticated

Revokes one of the caller's own sessions. `404` when the id belongs to someone else.

### `POST /auth/logout` — authenticated

Revokes the **current** session row (server-side logout, not just JWT discard).

### `POST /auth/logout-all` — authenticated

Revokes every session of the caller, including the current one.

---

## Users

All user administration requires `user:*` grants from `role_permissions`
(`system_admin` has them all; `organization_manager`/`project_manager` can read).
See the Roles table for the escalation invariants.

### `GET /users` — `user:read:any`

Query: `page`, `limit`, `role` (canonical or legacy alias), `search` (name, e-mail
or employee code), `isActive`, `departmentId`, `managerId`.

Returns `data: [{ …full employee profile, departmentName, managerName }]`
(same field list as `GET /auth/profile`).

### `GET /users/assignable` — `user:list:assignable`

Active users only, `{ id, name, email, role, avatar, jobTitle, departmentId,
departmentName, capacityHoursPerWeek }`. This populates assignee/member
dropdowns; the original build exposed no such route, so a task manager could
not assign anything (BUG-04).

### `POST /users` — `user:create`

| Field | Type | Rules |
|---|---|---|
| `name` | string | 2–100 |
| `email` | string | unique |
| `password` | string | 8–128, temporary; `must_change_password` is forced |
| `role` | enum | canonical six (legacy aliases accepted), default `viewer`; ≤ own rank, `system_admin` only creates `system_admin` |
| `department_id` | id / null | must exist and be active |
| `manager_id` | id / null | must exist, active, not the new user |
| `employee_code` · `job_title` · `phone` · `timezone` · `hire_date` · `capacity_hours_per_week` | misc | see profile fields |

`201` with the created user; audit action `user_created`. Errors: `409 EMAIL_TAKEN`
· `403 ROLE_ESCALATION` · `400 DEPARTMENT_INACTIVE` · `422`.

### `GET /users/:id` — `user:read:any`

### `PUT` / `PATCH /users/:id` — `user:update:any`

Partial update; only supplied fields are written. Every field of the employee
profile is updatable (`name`, `email`, `role`, `is_active`, `avatar`,
`department_id`, `manager_id`, `employee_code`, `job_title`, `phone`,
`hire_date`, `timezone`, `capacity_hours_per_week`).

Invariants: role changes follow the same escalation rules as create
(`403 ROLE_ESCALATION`); an administrator cannot demote themselves
(`400 SELF_DEMOTION`); the last active system administrator cannot be demoted
or deactivated (`409 LAST_ADMIN`); changing the role, deactivating or moving the
manager revokes all of that user's sessions (`account_updated`).

### `DELETE /users/:id` — `user:deactivate`

**Deactivates** the account rather than deleting it (the original endpoint issued a
hard `DELETE` and — because `tasks.created_by` cascaded — silently destroyed every
task the user had created). Deactivation revokes access immediately and revokes
all sessions with reason `account_deactivated`.

Returns `{ id, deactivated: true }`. Errors: `400 SELF_DELETE` (caller is the
target) · `409 LAST_ADMIN`.

### `POST /users/:id/reset-password` — `user:update:any`

Generates a 16-character cryptographically random temporary password, forces
`must_change_password = 1`, and revokes all of the user's sessions. The
temporary password is returned **once** in the response and never logged:

```json
{ "success": true, "data": { "temporaryPassword": "xj29-…", "sent": false } }
```

Audit action `password_reset_by_admin`. Forbidden on the caller's own account
(`400`).

### `GET /users/:id/activity` — `user:read:any` + `activity:read:any`

`page`, `limit`. Returns the user's audit entries
(`[{ id, action, entityType, entityId, oldValues, newValues, createdAt }]`), or
`403` for callers without `activity:read:any`.

### Legacy notification paths — authenticated

Kept because the current frontend calls them (`layout.js`).

| Method | Path | Returns |
|---|---|---|
| GET | `/users/notifications/all` | bare array of the caller's 50 most recent notifications |
| PATCH | `/users/notifications/:id/read` | `{ success: true }` |
| PATCH | `/users/notifications/read-all` | `{ success: true, message }` |

---

## Tasks

Phase 5 turns tasks into a full work-management model: a seven-state lifecycle,
subtasks, finish-to-start dependencies with authorised waivers, reusable
templates, recurring tasks and derived progress.

### Statuses and transitions

| Status | Meaning |
|---|---|
| `backlog` | Captured, not scheduled |
| `todo` | Scheduled and ready |
| `inprogress` | Being worked on |
| `in_review` | Waiting for review/acceptance |
| `blocked` | Cannot proceed (dependency, external blocker) |
| `completed` | Finished (terminal) |
| `cancelled` | Abandoned (terminal) |

`done` is accepted on input as a legacy alias and normalised to `completed`;
reads always expose the canonical value.

| From | Allowed next statuses |
|---|---|
| `backlog` | `todo`, `inprogress`, `cancelled` |
| `todo` | `inprogress`, `blocked`, `backlog`, `cancelled` |
| `inprogress` | `in_review`, `blocked`, `todo`, `completed`, `cancelled` |
| `in_review` | `inprogress`, `completed`, `cancelled` |
| `blocked` | `todo`, `inprogress`, `cancelled` |
| `completed` | — |
| `cancelled` | — |

Any other move is rejected with `400 INVALID_TRANSITION` (details include
`from`, `to` and `allowed`). Re-sending the current status is an idempotent
no-op. Entering `completed` stamps `completed_at`; leaving it clears the stamp.

Priorities are `critical | high | medium | low`.

### `GET /tasks` — authenticated

Query: `page`, `limit` (max 100), `status` (`backlog|todo|inprogress|in_review|blocked|completed|cancelled`),
`priority` (`critical|high|medium|low`), `assigned_to`, `team_id`, `project_id`,
`parent_id`, `template_id`, `search`, `sort`
(`createdAt|dueDate|priority|status|title`), `order` (`asc|desc`), `overdue`
(excludes `completed`/`cancelled`).

Visibility is enforced in SQL: callers with `task:read:any` see everything,
everyone else sees only rows where they are the creator or the assignee.

```json
{
  "success": true,
  "data": [{
    "id": 12, "title": "Ship v2", "description": "…", "priority": "high",
    "status": "inprogress", "dueDate": "2026-11-04", "startDate": "2026-10-20",
    "estimatedHours": 16, "parentTaskId": null, "parentTitle": null,
    "recurrenceRule": null, "templateId": null, "completedAt": null,
    "createdBy": 1, "assignedTo": 4, "teamId": 2, "projectId": 3,
    "tags": ["release", "backend"],
    "creatorName": "Admin", "assigneeName": "Asha", "teamName": "Platform",
    "projectName": "Analytics Foundation",
    "progress": 40, "subtasks": { "total": 5, "completed": 2 },
    "counts": { "attachments": 2, "comments": 5 },
    "createdAt": "…", "updatedAt": "…"
  }],
  "meta": { "page": 1, "limit": 20, "total": 41, "totalPages": 3, "hasNext": true, "hasPrev": false }
}
```

`progress` is derived: with subtasks, completed ÷ total (rounded); without,
`100` when `completed`, otherwise `0`.

### `POST /tasks` — `task:create`

| Field | Type | Default |
|---|---|---|
| `title` | string 1–200 | required |
| `description` | string ≤5000 \| null | null |
| `priority` | `critical`\|`high`\|`medium`\|`low` | `medium` |
| `status` | any status above (or `done`) | `todo` |
| `start_date`, `due_date` | `YYYY-MM-DD` \| null | null |
| `estimated_hours` | 0–999, ≤2 decimals \| null | null |
| `assigned_to`, `team_id`, `project_id` | id \| null | null |
| `parent_task_id` | id \| null | null |
| `recurrence_rule` | `FREQ=DAILY\|WEEKLY\|MONTHLY[;INTERVAL=n]` | null |
| `tags` | string ≤255 \| null | null |

Rules: `due_date` cannot precede `start_date` (`400 BAD_DATE_RANGE`); assignee
must exist and be active; project must exist and not be archived. A subtask
(`parent_task_id`) must point at a top-level task (one level only →
`400 SUBTASK_NESTING_NOT_ALLOWED`) and inherits the parent's project/team.

`201` with the task. Side effects: audit entry; assignment notification for a
different assignee.

### `GET /tasks/stats` — authenticated

SQL-computed aggregates scoped to the caller's visibility:
`{ total, backlog, todo, inprogress, in_review, blocked, completed, cancelled,
done, overdue, dueToday, unassigned }`. `done` mirrors `completed` for legacy
dashboards; `overdue` and `dueToday` ignore completed/cancelled tasks.

### `GET /tasks/logs` — authenticated

Activity feed. Query: `page`, `limit`, `taskId`, `userId`.
Viewers see only their own entries; `userId` is honoured only with
`activity:read:any`.

### `GET /tasks/:id` — resource-checked

Returns the task plus `comments[]`, `attachments[]`, `activity[]`, `subtasks[]`,
`subtaskProgress { total, completed, percent }`, `dependencies[]` and
`dependents[]`. A caller without access receives **404**, not 403, so task ids
cannot be enumerated.

### `PUT /tasks/:id` — resource-checked

Any subset of the create fields. Omitted fields are left untouched (except
`status`, which is never nullable). A supplied `status` runs the same transition,
dependency and recurrence logic as the status endpoint.

Side effects: audit entry; `status_changed` entry + notification when the status
moves; assignment notification for the new assignee and an "unassigned"
notification for the previous one.

### `PATCH /tasks/:id/status` — resource-checked

```json
{ "status": "completed", "override_reason": "dependency delivered out of band" }
```

`200 { changed, task, overriddenDependencies[] }`. Idempotent: the current status
returns `{ changed: false }` with no audit row.

Completing a task with unfinished **mandatory** dependencies returns
`400 BLOCKED_BY_DEPENDENCIES` and lists them under `details.blocking`. An
authorised override (`task:approve` permission + `override_reason`) records a
waiver (`waived_by`, `waived_at`, `waiver_reason`) on each blocking dependency
and completes the task. Users without `task:approve` receive
`403 OVERRIDE_NOT_ALLOWED`.

Completing a task that has a `recurrence_rule` spawns the next occurrence
(`todo`, dates advanced into the future, linked by `recurrence_parent_id`).

### `DELETE /tasks/:id` — resource-checked

Hard delete (subtasks, comments, attachments, dependencies and notifications
cascade). Audit entry is written with `task_id = NULL` so the deletion itself
remains in the trail.

### `GET /tasks/:id/subtasks` — resource-checked

`200 { subtasks[], progress: { total, completed, percent } }`.

### `POST /tasks/:id/subtasks` — resource-checked

Body: `title`, `description`, `priority`, `assigned_to`, `start_date`,
`due_date`, `estimated_hours`. Creates a subtask under a top-level task; the
parent's project is inherited. `201` with the task.

### `GET /tasks/:id/dependencies` — resource-checked

`200 { dependencies[], dependents[] }`.

* dependency row: `id`, `dependsOnTaskId`, `dependsOnTitle`, `dependsOnStatus`,
  `dependencyType`, `isMandatory`, `lagDays`, `waived`, `waivedAt`,
  `waiverReason`.
* dependent row: the reverse edge (`taskId`, `taskTitle`, `taskStatus`, …).

### `POST /tasks/:id/dependencies` — resource-checked

```json
{ "depends_on_task_id": 7, "is_mandatory": true, "lag_days": 0 }
```

`201` with the row. Errors: `400 CANNOT_DEPEND_ON_SELF`,
`400 INVALID_DEPENDENCY_TASK`, `409 DEPENDENCY_EXISTS`,
`409 CYCLIC_DEPENDENCY` (the database trigger is the final guard).

### `DELETE /tasks/:id/dependencies/:dependencyId` — resource-checked

`200 { id, deleted: true }`.

### `POST /tasks/:id/dependencies/:dependencyId/waive` — `task:approve`

```json
{ "reason": "Delivered out of band in the vendor portal" }
```

Records a waiver (`400` if already waived) so the predecessor no longer blocks
completion. Reason is 3–500 characters; the waiver is audited.

### `GET /tasks/task-templates` — authenticated

Query: `includeInactive=true|1`. `200` with template rows including
`itemCount`. Inactive templates are hidden by default.

### `GET /tasks/task-templates/:templateId` — authenticated

`200` with the template plus `items[]` (`title`, `description`, `priority`,
`estimatedHours`, `offsetDays`, `position`).

### `POST /tasks/task-templates` — `task:create`

```json
{
  "name": "New hire onboarding",
  "description": "First-week checklist",
  "default_priority": "high",
  "default_estimated_hours": 12,
  "is_active": true,
  "items": [
    { "title": "Create accounts", "offset_days": 0 },
    { "title": "Shadow the team", "offset_days": 2, "estimated_hours": 4 }
  ]
}
```

Names are unique case-insensitively (`409 TEMPLATE_NAME_TAKEN`). `items` is a
set (max 50). `201` with the template.

### `PUT /tasks/task-templates/:templateId` — creator or `task:update:any`

Any subset of the create fields. Supplying `items` replaces the whole list;
omitting it keeps the existing items. `403 TEMPLATE_ACCESS_DENIED` for other users.

### `DELETE /tasks/task-templates/:templateId` — creator or `task:update:any`

`200 { id, deleted: true }`. Tasks previously created from the template are kept.

### `POST /tasks/from-template` — `task:create`

```json
{
  "template_id": 3,
  "project_id": 2,
  "team_id": 1,
  "assigned_to": 4,
  "start_date": "2026-11-10"
}
```

Creates the template's parent task plus all items as subtasks **in one
transaction**. Subtask due dates are derived from `start_date + offset_days`;
the parent's due date defaults to the furthest offset. `201` with the parent
task.

### `POST /tasks/:id/comments` — resource-checked

```json
{ "comment_text": "Ready for review", "parent_comment_id": 12 }
```

`parent_comment_id` is optional. When supplied it must belong to the same task
and be a top-level comment — replies are limited to one level
(`400 REPLY_DEPTH_EXCEEDED`). `201 { id, taskId, parentCommentId }`.

Notification fan-out:

- users named as `@email` in the text receive a `mention` notification (and an
  e-mail when their preference allows it) — but only if they can already read
  the task, so mentions cannot leak task ids;
- otherwise the assignee, the creator and (for a reply) the parent comment's
  author receive a `comment` notification; the comment author is never notified
  about their own comment.

### `POST /tasks/:id/attachments` — resource-checked

`multipart/form-data`, field `file`. Max 10 MB.
Allowed: `.jpg .jpeg .png .gif .pdf .doc .docx .xls .xlsx .zip .mp4 .txt`.

Validation is **extension allow-list AND magic-byte match**. The stored name is a
random UUID with a server-chosen extension, so a client can never influence how the
file is served.

`201 { id, fileName, filePath, fileType, fileSize }`.
Errors: `415 UNSUPPORTED_FILE_TYPE` / `FILE_CONTENT_MISMATCH` · `413 FILE_TOO_LARGE`.

### `DELETE /tasks/:id/attachments/:attachmentId` — resource-checked

Removes the row and unlinks the stored file.

---

## Teams

Teams belong to a department and have an explicit leader (the leader is
auto-added as a member and, together with the creator, cannot be removed until
a new leader is assigned). Access follows `team:*` grants.

| Method | Path | Access | Notes |
|---|---|---|---|
| GET | `/teams` | `team:read` | `page`, `limit`, `search`, `departmentId`, `leaderId`, `memberId`; rows include `departmentName`, `leaderName`, `memberCount` |
| POST | `/teams` | `team:create` | `{ name, description?, department_id?, leader_id?, memberIds? }`; creator auto-becomes leader when none is given; duplicate name → `409 TEAM_NAME_TAKEN` |
| GET | `/teams/:id` | `team:read` | |
| PATCH | `/teams/:id` | `team:manage` | `{ name?, description?, department_id?, leader_id? }` |
| DELETE | `/teams/:id` | `team:manage` | tasks keep existing with `team_id = NULL` |
| GET | `/teams/:id/members` | `team:read` | rows include `isLeader` |
| POST | `/teams/:id/members` | `team:manage_members` | `{ user_id }`; `409 ALREADY_MEMBER`; inactive users rejected |
| DELETE | `/teams/:id/members/:userId` | `team:manage_members` | leader/creator removal → `400 CANNOT_REMOVE_LEADER` / `CANNOT_REMOVE_CREATOR` |

---

## Departments

New in Phase 3. Departments form a hierarchy (`parent_id` with cycle
prevention) and can appoint a manager; membership is the user's
`users.department_id` assignment (there is intentionally no
`department_members` join table).

| Method | Path | Access | Notes |
|---|---|---|---|
| GET | `/departments` | `department:read` | `page`, `limit`, `search`, `isActive`, `parentId`; rows include `managerName`, `parentName`, `memberCount`, `teamCount`, `childCount` |
| POST | `/departments` | `department:create` | `{ name, code?, description?, manager_id?, parent_id? }`; case-insensitive duplicate name → `409 DEPARTMENT_NAME_TAKEN`; code conflict → `409 DEPARTMENT_CODE_TAKEN` |
| GET | `/departments/:id` | `department:read` | |
| PATCH | `/departments/:id` | `department:update` | partial update incl. `manager_id`, `parent_id`, `is_active`; cycles → `400 DEPARTMENT_CYCLE` |
| DELETE | `/departments/:id` | `department:delete` | **soft** delete (`is_active = 0`); blocked while active child departments exist (`400 DEPARTMENT_HAS_CHILDREN`) |
| GET | `/departments/:id/members` | `department:read` | active users joined to the department |
| POST | `/departments/:id/members` | `department:update` | `{ user_id }`; inactive/duplicate → `400` / `409` |
| DELETE | `/departments/:id/members/:userId` | `department:update` | |
| GET | `/departments/:id/teams` | `department:read` | teams whose `department_id` points here |

---

## Projects

New in Phase 4. Single-organization project workspace. Task progress feeds the
project dashboard with one documented calculation:

```
progress = completed_tasks / total_tasks * 100   (rounded)
```

where `total_tasks` counts the project's **non-archived** tasks whose status is
not `cancelled`, and `completed_tasks` counts those whose status is `done` or
`completed` (both spellings occur in legacy data). A project without tasks
reports `0`.

Access model: `project:read:any` (system admin, org manager, project manager)
sees everything; lower roles are scoped to projects where they are the manager
or a member via `project:read:own`. Non-member reads return `404` (enumeration
defence). Updates require `project:update:any`, or `project:update:own` while
being the project's manager. Appointment guards: a caller may never appoint a
project manager more privileged than themselves (`403 ROLE_ESCALATION`, admins
excepted; only `system_admin` may appoint a `system_admin`).

| Method | Path | Access | Notes |
|---|---|---|---|
| GET | `/projects` | `project:read:own` | `page`, `limit`, `search`, `status`, `priority`, `departmentId`, `managerId`, `memberId`, `archived=true`, `sort`, `direction`; rows include manager/department names, member count, open/completed/total task counts and derived `progress` |
| GET | `/projects/stats` | `project:read:own` | dashboard aggregate: `totalProjects`, `activeProjects`, `completedProjects`, `delayedProjects`, `archivedProjects`, `memberAssignments`, `overallProgress`, `taskCounts`, plus `upcomingDeadlines` (next 45 days, 5 rows) |
| POST | `/projects` | `project:create` | `{ name, code?, description?, department_id?, manager_id, status?, priority?, start_date?, end_date?, memberIds? }`; manager must be an active user; `400 INVALID_USER`; case-insensitive duplicate name/code → `409 PROJECT_NAME_TAKEN` / `PROJECT_CODE_TAKEN`; `end_date < start_date` → validation / `400 BAD_DATE_RANGE`; the manager is auto-added as the first member and `memberIds` pre-seed extra members inside one transaction |
| GET | `/projects/:id` | `project:read:own` | member-or-manager scope applies (see above) |
| PATCH | `/projects/:id` | `project:update:*` | partial update incl. `manager_id`, `status`, dates; the new manager receives a `manager` membership row; status change writes an `audit_logs` entry |
| DELETE | `/projects/:id` | `project:update:*` | **archive** (sets `archived_at`, `status = archived`, `completed` projects keep their status); idempotent |
| POST | `/projects/:id/restore` | `project:archive` | clears the archive marker; an `archived` status returns to `planning` |
| GET | `/projects/:id/members` | `project:read:own` | rows include `projectRole`, `addedByName`, `joinedAt` |
| POST | `/projects/:id/members` | `project:manage_members` | `{ user_id, project_role: manager\|lead\|member\|viewer }`; inactive/ghost → `400 INVALID_USER`; duplicate → `409 ALREADY_MEMBER`; a second `manager` role → `400` (use manager reassignment) |
| DELETE | `/projects/:id/members/:userId` | `project:manage_members` | the current manager cannot be removed → `400 CANNOT_REMOVE_MANAGER` |
| GET | `/projects/:id/milestones` | `project:read:own` | milestones with `status`, `dueDate`, `approvalCount` and `pendingApprovalId`; non-members get `404` |
| POST | `/projects/:id/milestones` | `project:update:*` | `{ name, description?, due_date? }`; created as `open`; `201` |
| PATCH | `/projects/:id/milestones/:milestoneId` | `project:update:*` | partial `{ name?, description?, due_date? }`; status is **not** accepted |
| DELETE | `/projects/:id/milestones/:milestoneId` | `project:update:*` | hard delete; returns `{ deleted: true }` |
| POST | `/projects/:id/milestones/:milestoneId/approvals` | `approval:request` + project update access | `{ approver_id?, request_note? }`; default chain manager → creator → admin, skipping the requester/inactive/unauthorised candidates; `409 APPROVAL_PENDING`, `400 SELF_APPROVAL_NOT_ALLOWED`, `APPROVER_NOT_AUTHORIZED`, `APPROVER_REQUIRED` |
| POST | `/projects/:id/milestones/:milestoneId/approvals/:approvalId/approve` | `approval:decide` | `{ decision_note? }`; only the nominated approver (`403 NOT_APPROVER`); sets the milestone to `completed` |
| POST | `/projects/:id/milestones/:milestoneId/approvals/:approvalId/reject` | `approval:decide` | same guards; sets the milestone to `rejected`, which may be resubmitted |

Milestone shape:

```json
{
  "id": 7, "projectId": 1, "name": "Design sign-off", "description": null,
  "dueDate": "2026-12-01", "status": "open", "completedAt": null,
  "createdByName": "Priya Menon", "approvalCount": 0, "pendingApprovalId": null,
  "createdAt": "2026-11-26T12:00:00.000Z", "updatedAt": "2026-11-26T12:00:00.000Z"
}
```

Statuses: `open` → `pending_approval` → `completed` (approved) or `rejected`
(may be resubmitted). Completion is never accepted directly from a client.

Side effects: notification to the approver on request and to the requester on
decision, a `project:updated` realtime event, activity-log entries, and
hash-chained audit actions (`milestone_created`, `milestone_updated`,
`milestone_deleted`, `milestone_approval_requested`,
`milestone_approval_approved`, `milestone_approval_rejected`).

Related: the **Tasks** module accepts `project_id` on create/update and on the
list filter (`GET /tasks?project_id=…`), so project detail pages read project
tasks straight from the tasks endpoint.

---

## Time tracking, workload and reports

New in Phase 6. This module deliberately reuses the Phase 2 tables
(`time_entries`, `timesheets`) and `users.capacity_hours_per_week`; it adds no
migration and no duplicate tables. Every path is authenticated, and both mounts
serve the same routers (`/api/v1/time` returns `{ success, data, meta }`, while
`/api/time` returns legacy shapes and bare arrays for list endpoints).

Business rules enforced in the service layer (not only in the UI):

- one running timer per user, also protected by the partial unique index
  `uq_time_entries_running`;
- a user can only create, edit or delete **their own** entries, and only while
  the entry's weekly timesheet is `draft` or `rejected`;
- `submitted` and `approved` timesheets are immutable — corrections require a
  manager rejection, and the audit trail is the edit history;
- a running timer blocks timesheet submission (`400 RUNNING_TIMER`);
- no self-approval (`403 SELF_APPROVAL_NOT_ALLOWED`);
- time cannot be logged for a future date (`400 FUTURE_ENTRY`);
- entries auto-attach to (and lazily create) the weekly timesheet for their
  `entry_date`; weeks start on **Monday** and `week_start` inputs are normalised
  to Monday;
- monthly views are an aggregation of weekly timesheets/entries (there is no
  monthly table);
- `time:read:any` is required to read another user's records; without it,
  `user_id` must match the caller (`403 TIME_ACCESS_DENIED`).

Timer and entry shapes:

```json
{
  "id": 7, "userId": 5, "userName": "Dev One",
  "taskId": 12, "taskTitle": "Ship v2", "projectId": 3, "projectName": "Analytics",
  "timesheetId": 4, "entryDate": "2026-11-02",
  "startedAt": "2026-11-02T09:30:00.000Z", "endedAt": "2026-11-02T11:00:00.000Z",
  "minutes": 90, "hours": 1.5, "description": "API work", "billable": true,
  "status": "draft", "running": false,
  "approvedBy": null, "approvedByName": null, "approvedAt": null,
  "createdAt": "…", "updatedAt": "…"
}
```

`GET /timer` returns the running entry (with `running: true`, `minutes: null`)
or `null`.

```json
{
  "id": 4, "userId": 5, "userName": "Dev One",
  "weekStart": "2026-10-26", "weekEnd": "2026-11-01",
  "status": "submitted", "submittedAt": "…",
  "reviewedBy": null, "reviewedByName": null, "reviewedAt": null,
  "reviewComment": null, "entryCount": 2, "totalMinutes": 780, "totalHours": 13,
  "entries": [ /* present on GET /timesheets/:id */ ]
}
```

| Method | Path | Access | Notes |
|---|---|---|---|
| GET | `/time/timer` | authenticated | caller's running entry or `null` |
| POST | `/time/timer/start` | `time:track:own` | `{ task_id?, project_id?, description?, billable? }`; `409 TIMER_ALREADY_RUNNING` |
| POST | `/time/timer/stop` | `time:track:own` | closes the timer, computes whole minutes and attaches the entry to its weekly sheet; `404 NO_RUNNING_TIMER` |
| GET | `/time/entries` | authenticated | `page`, `limit` (max 100), `from`, `to`, `user_id`, `task_id`, `project_id`, `status`, `billable`; `user_id` defaults to the caller; own scope unless `time:read:any` |
| POST | `/time/entries` | `time:track:own` | `{ entry_date?, minutes, task_id?, project_id?, description?, billable? }`; `minutes` 1–1440; task/project access is re-checked |
| GET | `/time/entries/:id` | owner or `time:read:any` | `403 ENTRY_ACCESS_DENIED` |
| PUT | `/time/entries/:id` | owner + `time:track:own` | `{ minutes?, task_id?, project_id?, description?, billable? }`; date and owner are immutable; locked sheet → `409 TIMESHEET_LOCKED` |
| DELETE | `/time/entries/:id` | owner + `time:track:own` | locked sheet → `409 TIMESHEET_LOCKED` |
| GET | `/time/timesheets` | authenticated | `page`, `limit`, `user_id`, `status`, `week_start`, `month` (`YYYY-MM`), `from`, `to`; total hours are summed from entries; `meta.month` echoes the aggregation month |
| POST | `/time/timesheets` | `time:track:own` | `{ week_start? }`; idempotent per user/week — `201` when created, `200` with `meta.created: false` when it already exists |
| GET | `/time/timesheets/:id` | owner or `time:read:any` | includes `entries` |
| POST | `/time/timesheets/:id/submit` | owner + `time:track:own` | `draft`/`rejected` → `submitted`; `400 EMPTY_TIMESHEET`, `400 RUNNING_TIMER` |
| POST | `/time/timesheets/:id/approve` | `time:approve` | `{ comment? }`; `submitted` → `approved`; self-approval → `403`; other states → `409 INVALID_TIMESHEET_STATE` |
| POST | `/time/timesheets/:id/reject` | `time:approve` | `{ comment? }`; `submitted` → `rejected`, unlocking corrections and resubmission |
| GET | `/time/workload` | authenticated | `week_start?`, `department_id?`, `team_id?`, `project_id?`, `user_id?`; managers may filter/see everyone with `time:read:any`; employees are restricted to themselves |
| GET | `/time/reports/estimated-vs-actual` | authenticated | `from?`, `to?`, `user_id?`; managers default to everyone, employees to self; per-user estimate/actual/variance/completion |
| GET | `/time/reports/utilization` | authenticated | `from?`, `to?`, `user_id?`; capacity for the range = weekly capacity × weeks in range; actual and estimated utilisation |
| GET | `/time/reports/by-project` | authenticated | `from?`, `to?`, `user_id?`, `project_id?`; hours, entries, people and share per project |
| GET | `/time/reports/by-task` | authenticated | `from?`, `to?`, `user_id?`, `project_id?`; hours versus task estimate |
| GET | `/time/reports/weekly-trends` | authenticated | `weeks?` (1–52, default 12), `user_id?`; per-week actual/estimated/capacity/utilization |

Workload response (per user):

```json
{
  "weekStart": "2026-11-02", "weekEnd": "2026-11-08",
  "summary": {
    "users": 9, "capacityHours": 360, "estimatedHours": 79.53,
    "actualHours": 0, "overloadedUsers": 1
  },
  "users": [{
    "userId": 5, "name": "Dev One", "role": "employee",
    "departmentName": "Engineering", "teamName": "Platform",
    "assignedTasks": 5, "pendingTasks": 2, "overdueTasks": 0,
    "highPriorityTasks": 4, "estimatedHours": 47.98,
    "capacityHours": 40, "availableHours": -7.98,
    "utilizationPercent": 120, "overloaded": true, "overByHours": 7.98,
    "week": [{ "date": "2026-11-02", "weekday": "Mon", "weekend": false,
               "estimatedHours": 9.6, "actualHours": 0 }],
    "tasks": [{ "id": 12, "title": "Ship v2", "priority": "high",
                "status": "inprogress", "dueDate": "2026-11-04",
                "estimatedHours": 16, "allocatedHours": 6.4,
                "projectName": "Analytics", "overdue": false }]
  }]
}
```

Workload calculation: each open assigned task with an estimate is spread over
the **working days** in `[start_date || week_start, due_date || week_end]`
(weekends excluded). The part that overlaps the selected Monday–Sunday week is
allocated to that week and split evenly across its working days. Estimated hours
are compared with the user's `capacity_hours_per_week` (default 40);
`overloaded` means estimated > capacity.

Errors specific to this module: `TIMER_ALREADY_RUNNING` 409,
`NO_RUNNING_TIMER` 404, `TIMESHEET_LOCKED` 409, `EMPTY_TIMESHEET` 400,
`RUNNING_TIMER` 400, `SELF_APPROVAL_NOT_ALLOWED` 403,
`INVALID_TIMESHEET_STATE` 409, `TIME_ACCESS_DENIED` / `ENTRY_ACCESS_DENIED` /
`TASK_ACCESS_DENIED` / `PROJECT_ACCESS_DENIED` 403, `FUTURE_ENTRY` /
`INVALID_PROJECT` / `PROJECT_MISMATCH` 400, and zod validation failures 422.

---


## Notifications and collaboration (Phase 7)

All paths below are authenticated and every query/row is scoped to the caller;
there is no admin override that reads another user's notifications.

### History and read state

| Method | Path | Notes |
|---|---|---|
| GET | `/notifications` | `page`, `limit` (max 100), `offset`, `unreadOnly=true`, `type=<event type>`; returns `{ success, data, meta }` |
| GET | `/notifications/unread-count` | `{ unread }` — used by the bell badge |
| PATCH \| PUT | `/notifications/read-all` | `{ updated }` |
| PATCH \| PUT | `/notifications/:id/read` | `{ id, isRead, changed }`; a foreign id returns `200 { changed: false }` so callers cannot probe |
| DELETE | `/notifications/:id` | `204`; a foreign id returns `404 NOTIFICATION_NOT_FOUND` |

`type` accepts: `assigned`, `reassigned`, `deadline`, `deadline_changed`,
`deadline_approaching`, `updated`, `completed`, `comment`, `mention`,
`approval_request`, `approval_result`, `project_update`.

Notification row shape:

```json
{
  "id": 42, "userId": 5, "taskId": 12, "taskTitle": "Ship v2",
  "entityType": "task", "entityId": 12,
  "message": "Dana assigned \"Ship v2\" to you.",
  "type": "assigned", "isRead": false, "readAt": null,
  "createdAt": "2026-11-03T09:00:00.000Z"
}
```

### Preferences

| Method | Path | Notes |
|---|---|---|
| GET | `/notifications/preferences` | `{ preferences: [{ eventType, label, inApp, email }] }` — all 11 event types, missing rows reported as enabled |
| PUT | `/notifications/preferences` | `{ preferences: [{ event_type, in_app?, email? }] }`; omitted channels are untouched |

`in_app` and `email` are independent per event type, so a user can keep the bell
quiet but still receive e-mail (or vice versa).

### Approval requests (Phase 7)

Approval requests reuse the Phase 2 `task_approvals` table; no new table was
added. The default approver is the project's manager, then the task's creator,
then an active system admin — or an explicit `approver_id` supplied by the
caller.

| Method | Path | Access | Notes |
|---|---|---|---|
| GET | `/tasks/:id/approvals` | resource-checked | `approvals[]` newest first, includes request/decision notes |
| POST | `/tasks/:id/approvals` | `task:update:*` | `{ approver_id?, request_note? }`; `201` with the pending row. `409 APPROVAL_PENDING` when one is already open, `400 SELF_APPROVAL_NOT_ALLOWED` when the resolved approver is the caller, `400 APPROVER_NOT_AUTHORIZED` when the nominated user lacks `task:approve` |
| POST | `/tasks/:id/approvals/:approvalId/approve` | `task:approve` | `{ decision_note? }`; only the nominated approver may decide (`403 NOT_APPROVER`), already-decided rows return `409 INVALID_APPROVAL_STATE` |
| POST | `/tasks/:id/approvals/:approvalId/reject` | `task:approve` | same guards, sets `status = rejected` |

Approval row shape:

```json
{
  "id": 3, "entityType": "task", "entityId": 12,
  "requestedBy": 5, "requestedByName": "Dev One",
  "approverId": 1, "approverName": "Administrator",
  "status": "pending", "requestNote": "Please review",
  "decisionNote": null, "decidedAt": null,
  "createdAt": "2026-11-03T09:00:00.000Z", "updatedAt": "2026-11-03T09:00:00.000Z"
}
```

Side effects: `approval_request` notification to the approver,
`approval_result` notification to the requester, activity entries
(`approval_requested` / `approval_approved` / `approval_rejected`),
hash-chained audit actions (`task_approval_requested`,
`task_approval_approved`, `task_approval_rejected`) and a `task:updated`
realtime event with `action: approval_requested` or `approval_decided`.

### Legacy notification paths

| Method | Path | Notes |
|---|---|---|
| GET | `/users/notifications/all` | bare array of the caller's 50 most recent notifications |
| PATCH | `/users/notifications/:id/read` | `{ success: true }` |
| PATCH | `/users/notifications/read-all` | `{ success: true, message }` |

> The original build shipped a notification router that `server.js` never mounted,
> so every one of these paths returned the login page with status 200 (BUG-10).

---

## Realtime (Socket.IO)

The server exposes Socket.IO at `/socket.io` (client bundle served from
`/socket.io/socket.io.js`, so no CDN or version drift). Connections are
authorised exactly like HTTP requests: a bearer JWT whose `jti` matches a live
`user_sessions` row and whose user is active. Invalid or missing tokens are
rejected in the handshake.

Rooms:

- `user:<id>` — every authenticated socket joins its own room;
- `project:<id>` — joined automatically for every project the user may read
  (`project:read:any`, or manager/member of that project).

Server → client events:

| Event | Payload | Emitted when |
|---|---|---|
| `notification:new` | notification row | a notification is created for the user |
| `task:created` / `task:updated` / `task:deleted` | `{ taskId, action, actorId, … }` | task lifecycle, assignment, approval request/decision |
| `comment:new` | `{ taskId, commentId, parentCommentId, actorId }` | a comment or reply is added |
| `project:updated` | `{ projectId, action, actorId, … }` | project status/manager/dates change or membership changes |

Client → server events: only `ping`, which acks `{ ok: true, userId }`. There is
deliberately no `join`, `subscribe` or data-read event, so a connected client
cannot widen its own authorisation or pull arbitrary rows.

---

## Approvals and audit (Phase 9)

The audit trail is append-only. `audit_logs` rows carry `prev_hash` and a
SHA-256 `record_hash`; `GET /audit/verify` recomputes the chain. Two grants
matter: `audit:read` (system administrator and organization manager only) opens
the governance log, summary and verification; `approval:decide` additionally
opens the unified approval history, so a project manager can review decisions
without seeing the governance log.

| Method | Path | Gate | Notes |
|---|---|---|---|
| GET | `/audit/logs` | `audit:read` | `page`, `limit` (max 100), `actor_id`, `entity_type`, `entity_id`, `action`, `from`, `to` (`YYYY-MM-DD`, inclusive days). Newest first; each row includes `oldValues`, `newValues`, `recordHash`, `prevHash`, `requestId` and IP/user-agent |
| GET | `/audit/summary` | `audit:read` | `from`, `to`; returns `{ total, byAction[], adminActions[], topActors[] }` |
| GET | `/audit/verify` | `audit:read` | recomputes the chain and returns `{ valid, checked, legacy, brokenAt, verifiedAt }`; `brokenAt` is the first inconsistent row id |
| GET | `/audit/approvals` | `audit:read` **or** `approval:decide` | `page`, `limit`, `entity_type`, `status`, `requested_by`, `approver_id`, `from`, `to`; unified history with an `entityLabel` |

Log `entity_type` values: `task`, `project`, `project_milestone`, `user`, `team`,
`department`, `timesheet`, `time_entry`, `session`, `comment`, `attachment`.
Approval history accepts `task`, `project`, `project_milestone` and
`timesheet`. Rows written before the hash chain existed have a NULL
`record_hash`: they are reported as `legacy` and skipped by verification rather
than treated as tampering.

Coverage added in Phase 9: task create/update/reassign/deadline/status/delete,
task approval request/decision, the milestone lifecycle and an explicit
`user_role_changed` action.

---

## Analytics and reporting (Phase 8)

All paths below are authenticated. Every dataset is scoped twice: the route
gate decides *whether* the caller may see analytics at all, and the service
decides *which rows* are counted. A user holding only `report:read:own` sees
their own numbers, never a colleague's.

| Method | Path | Gate | Notes |
|---|---|---|---|
| GET | `/analytics/overview` | `report:read:own` | org dashboard: project totals, task totals, overdue, average project progress and the task status distribution |
| GET | `/analytics/projects` | `report:read:own` | per-project completion %, completed/pending/delayed tasks, 30-day trend and average completion time; filters `status`, `department_id`, `manager_id`, `search`, `sort`, `direction`; paginated |
| GET | `/analytics/employees` | `report:read:own` | workload, completion rate, overdue assignments, estimated vs actual hours and workload share; filters `department_id`, `team_id`, `search`, `from`/`to`; callers without a read-any permission are scoped to themselves |
| GET | `/analytics/teams` | `team:read` + service gate (`report:read:any` or `time:read:any`) | per-team completion rate, workload, project participation and task status distribution |
| GET | `/analytics/reports/:kind` | `report:read:own` | JSON report; `kind` ∈ `projects`, `employees`, `timesheets`, `overdue`, `teams`; filters `from`, `to`, `status`, `department_id`, `team_id`, `user_id` |
| GET | `/analytics/reports/:kind/export` | `report:export` | file download; `?format=csv\|xls\|pdf`; same filters as the JSON report; capped at 1000 rows |

Response shapes:

```json
// GET /analytics/overview
{
  "projects": { "total": 4, "active": 3, "completed": 1, "cancelled": 0 },
  "tasks": { "total": 14, "pending": 9, "overdue": 2, "completed": 3 },
  "performance": { "averageProgress": 37.5, "measuredProjects": 4,
                   "fullyCompletedProjects": 1, "projectsWithOverdueTasks": 1 },
  "statusDistribution": [{ "status": "todo", "count": 4 }],
  "generatedAt": "2026-11-04T08:00:00.000Z"
}

// GET /analytics/reports/overdue → { kind, title, description, generatedAt,
//   filters, columns: [{ key, label, numeric? }], rows: [ … ] }
```

Exports bypass the JSON envelope and stream a download:

| Format | Content type | Notes |
|---|---|---|
| `csv` | `text/csv; charset=utf-8` | UTF-8 with BOM so Excel detects the encoding |
| `xls` | `application/vnd.ms-excel` | SpreadsheetML 2003 XML — opens natively in Excel, LibreOffice and Google Sheets without extra dependencies |
| `pdf` | `application/pdf` | minimal PDF 1.4 writer (Helvetica, paginated, page numbers) — no headless browser required |

SQL notes: the analytics queries run over the Phase 2 reporting views
(`v_project_progress`, `v_timesheet_summary`) using JOINs, GROUP BY, aggregate
functions and scalar subqueries; every list is paginated or capped
(`REPORT_ROW_LIMIT = 1000`). No new tables or views were added in Phase 8.

---

## Health

| Method | Path | Auth | Behaviour |
|---|---|---|---|
| GET | `/health` | none | Liveness. Never touches the database. `{ status: "ok", time }` |
| GET | `/health/ready` | none | Readiness. Probes the database and the expected table set. `503` when the database is unavailable or tables are missing |

`GET /health` is also served at `/api/health` for the existing frontend.

---

## Rate limits

| Scope | Default |
|---|---|
| Global | 300 requests / 15 min / IP |
| `POST /auth/register`, `POST /auth/login` | 10 failed attempts / 15 min / IP |

Configured with `RATE_LIMIT_*` and `AUTH_RATE_LIMIT_*` in `.env`.
