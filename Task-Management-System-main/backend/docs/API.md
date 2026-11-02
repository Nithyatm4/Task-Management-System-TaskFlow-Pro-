# TaskFlow Pro — API Reference (v1)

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

### `GET /tasks` — authenticated

Query: `page`, `limit`, `status` (`todo|inprogress|done`), `priority`
(`high|medium|low`), `assigned_to`, `team_id`, `project_id`, `search`, `sort`
(`createdAt|dueDate|priority|status|title`), `order` (`asc|desc`), `overdue`.

New in Phase 4: create/update accept `project_id` (must reference an existing,
non-archived project → `400 INVALID_PROJECT` / `PROJECT_ARCHIVED`) and task
responses carry `projectId` / `projectName`. This is how project detail pages
list their tasks and how the documented progress calculation resolves.

Visibility is enforced in SQL: `admin` and `task_manager` see everything, `viewer`
sees only rows where they are the creator or the assignee.

```json
{
  "success": true,
  "data": [{
    "id": 12, "title": "Ship v2", "description": "…", "priority": "high",
    "status": "inprogress", "dueDate": "2026-11-04", "createdBy": 1,
    "assignedTo": 4, "teamId": 2, "tags": ["release", "backend"],
    "creatorName": "Admin", "assigneeName": "Asha", "teamName": "Platform",
    "counts": { "attachments": 2, "comments": 5 },
    "createdAt": "…", "updatedAt": "…"
  }],
  "meta": { "page": 1, "limit": 20, "total": 41, "totalPages": 3, "hasNext": true, "hasPrev": false }
}
```

### `POST /tasks` — admin, task_manager

| Field | Type | Default |
|---|---|---|
| `title` | string 1–200 | required |
| `description` | string ≤5000 \| null | null |
| `priority` | `high`\|`medium`\|`low` | `medium` |
| `status` | `todo`\|`inprogress`\|`done` | `todo` |
| `due_date` | `YYYY-MM-DD` \| null | null |
| `assigned_to` | id \| null | null |
| `team_id` | id \| null | null |
| `tags` | string ≤255 \| null | null |

`201` with the task. Side effects: audit entry; if assigned to someone else, an
in-app notification and (when e-mail is configured) an e-mail.
Errors: `400 INVALID_ASSIGNEE` / `INACTIVE_ASSIGNEE` / `INVALID_TEAM` · `422`.

### `GET /tasks/stats` — authenticated

SQL-computed aggregates scoped to the caller's visibility:
`{ total, todo, inprogress, done, overdue, dueToday, unassigned }`.

### `GET /tasks/logs` — authenticated

Activity feed. Query: `page`, `limit`, `taskId`, `userId`.
`viewer` is always scoped to their own entries; `userId` is honoured only for
`admin` and `task_manager`.

### `GET /tasks/:id` — resource-checked

Returns the task plus `comments[]`, `attachments[]` and `activity[]`.
A `viewer` requesting a task they are not involved in receives **404**, not 403, so
task ids cannot be enumerated.

### `PUT /tasks/:id` — resource-checked

Any subset of the create fields. Omitted fields are left untouched.
Side effects: audit entry; `status_changed` entry + notification when status moves;
assignment notification for the new assignee and an "unassigned" notification for
the previous one.

### `PATCH /tasks/:id/status` — resource-checked

```json
{ "status": "done" }
```

`200` with `{ changed, task }`. Idempotent: an unchanged status returns
`{ changed: false }` and writes no audit row.

### `DELETE /tasks/:id` — resource-checked

`admin` any · `task_manager` only tasks they created · `viewer` never.
Hard delete (comments/attachments/notifications cascade). Audit entry is written
with `task_id = NULL` so the deletion itself remains in the trail.

### `POST /tasks/:id/comments` — resource-checked

```json
{ "comment_text": "Ready for review" }
```

`201 { id, taskId }`. Notifies the assignee and creator (not the author).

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

Related: the **Tasks** module accepts `project_id` on create/update and on the
list filter (`GET /tasks?project_id=…`), so project detail pages read project
tasks straight from the tasks endpoint.

---

## Notifications

| Method | Path | Notes |
|---|---|---|
| GET | `/notifications` | `page`, `limit`; `meta.unread` |
| GET | `/notifications/unread-count` | `{ unread }` — intended for badge polling |
| PATCH \| PUT | `/notifications/read-all` | `{ updated }` |
| PATCH \| PUT | `/notifications/:id/read` | `{ id, isRead, changed }` |

> The original build shipped a notification router that `server.js` never mounted,
> so every one of these paths returned the login page with status 200 (BUG-10).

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
