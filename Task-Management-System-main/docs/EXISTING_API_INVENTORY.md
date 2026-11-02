# TaskFlow Pro — Existing API Inventory

> Phase 0 deliverable. Static inventory of every route registered by
> `backend/server.js`, cross-referenced against every call made by the frontend.
>
> Legend — **Source**: file and line where the route is declared.
> **Access**: middleware actually applied, in order.

## 0. Mount table

`backend/server.js:21-24,27,30`

| Prefix | Router file | Mounted? |
|---|---|---|
| `/api/auth` | `backend/routes/auth.routes.js` | yes |
| `/api/tasks` | `backend/routes/task.routes.js` | yes |
| `/api/users` | `backend/routes/user.routes.js` | yes |
| `/api/teams` | `backend/routes/team.routes.js` | yes |
| `/api/notifications` | `backend/routes/notification.routes.js` | **NO — file exists, never required** |
| `/api/health` | inline handler | yes |
| `*` (GET) | inline SPA fallback | yes |

`backend/routes/notification.routes.js` and
`backend/controllers/notification.controller.js` are therefore **dead code**:
complete, correct-looking, and unreachable.

## 1. Auth — `/api/auth`

| # | Method | Path | Access | Handler | Source |
|---|---|---|---|---|---|
| 1 | POST | `/api/auth/register` | public | `register` | `auth.routes.js:6` → `auth.controller.js:6` |
| 2 | POST | `/api/auth/login` | public | `login` | `auth.routes.js:7` → `auth.controller.js:25` |
| 3 | GET | `/api/auth/profile` | `verifyToken` | `getProfile` | `auth.routes.js:8` → `auth.controller.js:41` |
| 4 | PUT | `/api/auth/change-password` | `verifyToken` | `changePassword` | `auth.routes.js:9` → `auth.controller.js:51` |

**#1 request** `{ name, email, password, role? }`
**#1 response** `201 { message, token, user: { id, name, email, role } }`
**#1 errors** `400` missing fields · `409` duplicate e-mail · `500` + `err.message`
**#2 request** `{ email, password }`
**#2 response** `200 { message, token, user }`
**#2 errors** `400` missing fields · `401` invalid credentials · `500` + `err.message`
**#4 request** `{ currentPassword, newPassword }`
**#4 errors** `401` wrong current password · `404` user gone · `500`

Defects: role is client-controlled (#1); no password strength rule server-side;
no rate limiting; `expiresIn: process.env.JWT_EXPIRES_IN` is `undefined` when
`.env` is missing, which makes `jwt.sign` throw (see BUG-09).

## 2. Tasks — `/api/tasks`

| # | Method | Path | Access | Source |
|---|---|---|---|---|
| 5 | GET | `/api/tasks` | `verifyToken` | `task.routes.js:7` |
| 6 | POST | `/api/tasks` | `verifyToken`, `isTaskManagerOrAdmin` | `task.routes.js:8` |
| 7 | GET | `/api/tasks/logs` | `verifyToken` | `task.routes.js:9` |
| 8 | GET | `/api/tasks/:id` | `verifyToken` | `task.routes.js:10` |
| 9 | PUT | `/api/tasks/:id` | `verifyToken` | `task.routes.js:11` |
| 10 | DELETE | `/api/tasks/:id` | `verifyToken`, `isAdmin` | `task.routes.js:12` |
| 11 | PATCH | `/api/tasks/:id/status` | `verifyToken` | `task.routes.js:13` |
| 12 | POST | `/api/tasks/:id/comments` | `verifyToken` | `task.routes.js:14` |
| 13 | POST | `/api/tasks/:id/attachments` | `verifyToken`, `multer.single('file')` | `task.routes.js:15` |

`GET /api/tasks/logs` is declared **before** `GET /api/tasks/:id` — correct
ordering; without it `logs` would be parsed as an `:id`.

| # | Query / body | Response |
|---|---|---|
| 5 | `?status&priority&assigned_to&search` | `200` **bare array** of task rows + `creator_name`, `assignee_name`, `attachment_count`, `comment_count`. Viewers are scoped to `assigned_to = me OR created_by = me` (`task.controller.js:117`). |
| 6 | `{ title*, description, priority, due_date, assigned_to, team_id, tags }` | `201 { message, taskId }`. **`status` in the body is silently ignored** — the row always inserts as `todo`. |
| 7 | — | `200` bare array, `LIMIT 100`. Non-admins see only their own rows (`task.controller.js:291`). |
| 8 | — | `200` task + `attachments[]` + `comments[]` + `activity_logs[]`. **No ownership check.** |
| 9 | any subset of task fields | `200 { message }`. Ownership enforced in controller (`:155`). |
| 10 | — | `200 { message }`. Admin only. |
| 11 | `{ status }` | `200 { message }`. **No ownership check** — any authenticated user may move any task (`:222-244`). |
| 12 | `{ comment_text }` | `201 { message }`. **No access check to the task.** |
| 13 | multipart `file` | `201 { message, file }`. **No access check to the task.** |

Errors are `500 { message:'Server error', error: err.message }` throughout.

## 3. Users — `/api/users`

| # | Method | Path | Access | Source |
|---|---|---|---|---|
| 14 | GET | `/api/users` | `verifyToken`, `isAdmin` | `user.routes.js:6` |
| 15 | PUT | `/api/users/:id` | `verifyToken`, `isAdmin` | `user.routes.js:7` |
| 16 | DELETE | `/api/users/:id` | `verifyToken`, `isAdmin` | `user.routes.js:8` |
| 17 | GET | `/api/users/notifications/all` | `verifyToken` | `user.routes.js:9` |
| 18 | PATCH | `/api/users/notifications/:id/read` | `verifyToken` | `user.routes.js:10` |
| 19 | PATCH | `/api/users/notifications/read-all` | `verifyToken` | `user.routes.js:11` |

| # | Body | Response |
|---|---|---|
| 14 | — | `200` **bare array** `[{id,name,email,role,is_active,created_at}]` |
| 15 | `{ name, role, is_active }` | `200 { message }`. All three fields are written unconditionally — omitting `name` writes `NULL` into a `NOT NULL` column and returns `500`. No enum validation. No guard against demoting the last admin or changing own role. |
| 16 | — | `200 { message }`. Only blocks self-deletion. |
| 17 | — | `200` bare array of notifications + `task_title` |
| 18 | — | `200 { message }` |
| 19 | — | `200 { message }` |

**Route-shadowing risk:** `PATCH /api/users/notifications/read-all` is declared
*after* `PATCH /api/users/notifications/:id/read`. They differ in segment count
(`read-all` vs `:id/read`), so Express matches correctly today — but the ordering
is fragile and undocumented.

## 4. Teams — `/api/teams`

| # | Method | Path | Access | Source |
|---|---|---|---|---|
| 20 | GET | `/api/teams` | `verifyToken` | `team.routes.js:6` |
| 21 | POST | `/api/teams` | `verifyToken`, `isTaskManagerOrAdmin` | `team.routes.js:7` |
| 22 | GET | `/api/teams/:id/members` | `verifyToken` | `team.routes.js:8` |
| 23 | POST | `/api/teams/:id/members` | `verifyToken`, `isTaskManagerOrAdmin` | `team.routes.js:9` |
| 24 | DELETE | `/api/teams/:id/members/:userId` | `verifyToken`, `isAdmin` | `team.routes.js:10` |

`createTeam` accepts `memberIds[]` (`team.controller.js:5,10`) but `teams.html:73`
never sends it, so the field is unreachable from the UI.

## 5. Notifications — `/api/notifications` (NOT MOUNTED)

Declared in `backend/routes/notification.routes.js:6-10`:

| Method | Path | Intended behaviour |
|---|---|---|
| GET | `/` | `{ success:true, notifications, unread }` |
| PUT | `/read-all` | mark all read |
| PUT | `/:id/read` | mark one read |
| GET | `/activity` | activity log with `taskId`/`userId` filters |

All four return **`404`-as-HTML** at runtime because of the SPA fallback.
`utils.js:205` and `sidebar.js:157,184,189` call exactly these paths.

`notification.controller.js:53` also tests `req.user.role === 'member'` — a role
value that does not exist in the schema enum (`admin`,`task_manager`,`viewer`).
The branch is dead; a `viewer` would see *all* users' activity logs if this router
were ever mounted.

## 6. Infrastructure

| Method | Path | Behaviour | Source |
|---|---|---|---|
| GET | `/api/health` | `{ status:'ok', time }` — no DB probe, no version, always `ok` | `server.js:27` |
| GET | `*` | `sendFile(frontend/index.html)` | `server.js:30` |

The catch-all is registered **after** the API routers, so `/api/does-not-exist`
falls through to it and returns `200 text/html`. Any frontend `res.json()` on such
a response throws `Unexpected token '<'`, surfaced to the user as
`"Request failed"` (`api.js:19-20`).

## 7. Frontend → API usage matrix

### Calls that resolve correctly

| Frontend | Call | Endpoint |
|---|---|---|
| `index.html:46` | `api.post` | `#2 POST /auth/login` |
| `register.html:46` | `api.post` | `#1 POST /auth/register` |
| `dashboard.html:23` | `api.get` | `#5 GET /tasks` |
| `tasks.html:77,86` | `api.get` | `#14 GET /users` (admin only), `#5 GET /tasks` |
| `tasks.html:170-171,179` | `.put/.post/.delete` | `#9`, `#6`, `#10` |
| `kanban.html:45` | `api.patch` | `#11 PATCH /tasks/:id/status` |
| `task-detail.html:26,139,147,155` | | `#8`, `#11`, `#12`, `#13` |
| `teams.html:37,73` | | `#20`, `#21` |
| `activity.html:24` | `api.get` | `#7 GET /tasks/logs` |
| `profile.html:62` | `api.put` | `#4 PUT /auth/change-password` |
| `admin-dashboard.html:45` | `api.get` | `#5`, `#14` |
| `admin-dashboard.html:125,131` | `.put/.delete` | `#15`, `#16` |
| `layout.js:126,143,178,186` | | `#17`, `#18`, `#19` |

### Calls that never resolve

| Frontend | Call | Result |
|---|---|---|
| `utils.js:205` | `GET /api/notifications` | `200 text/html` → `res.json()` throws → caught → `null` |
| `sidebar.js:157` | same | same |
| `sidebar.js:184` | `PUT /api/notifications/:id/read` | same |
| `sidebar.js:189` | `PUT /api/notifications/read-all` | same |
| `users.html:57` | `GET /api/users` as non-admin | `403` → `data.success` undefined → silently returns |
| `users.html:110,117` | `PUT /api/users/:id` | `200 {message}` but page tests `data.success` → always reports failure |

### Calls that break for a legitimate role

| Frontend | Call | Role | Result |
|---|---|---|---|
| `tasks.html:77` | `GET /users` | `task_manager` | `403`, swallowed by `.catch(() => [])` → **assignee dropdown stays empty** |
| `create-task.html:113` | `GET /users` | `task_manager` | same → **cannot assign a task on the dedicated create page** |
| `users.html:57` | `GET /users` | `admin` | succeeds, but response is a bare array while the page expects `{success, users}` |

BUG-04 is a real functional dead end: a `task_manager` — the one role explicitly
allowed by `isTaskManagerOrAdmin` to create tasks — is denied the user list needed
to populate the assignment control.

## 8. Missing endpoints

Required by the UI or by the domain, but absent:

| Missing | Blocked feature | Evidence |
|---|---|---|
| `GET /api/teams/:id` | team detail view | `teams.html:79` navigates to a non-existent page |
| `PATCH /api/teams/:id` | rename/edit team | no route |
| `DELETE /api/teams/:id` | delete team | no route |
| `DELETE /api/tasks/:id/attachments/:attId` | remove attachment | no route, no UI |
| `DELETE /api/tasks/:id/comments/:cid` | moderate/delete comment | no route, no UI |
| `GET /api/users/me` | profile refresh from server | `profile.html` renders from `localStorage` only |
| `PATCH /api/users/me` | self-service profile edit | `profile.html:34` tells the user to "contact your administrator" |
| `POST /api/users/me/avatar` | avatar upload | `users.avatar` column exists, never written |
| `POST /api/tasks/:id/unassign` | explicit unassign | only reachable via `PUT` with `assigned_to: null` |
| Dashboard aggregates | stats endpoint | `dashboard.html` counts client-side over an unpaginated list |
| Pagination on any list | scalability | all list endpoints return full tables |
| `POST /api/auth/refresh` | token renewal | JWT is single-shot, 1 expiry |
| `POST /api/auth/logout` | server-side revocation | logout is `localStorage.removeItem` only (`api.js:53-57`) |
| `GET /api/notifications/unread-count` | cheap badge polling | `layout.js:108` polls the full list every 30 s |

## 9. Consistency defects in the contract

| Defect | Detail |
|---|---|
| Response envelope is not uniform | Auth/tasks/teams/users return bare arrays or `{message}`; `notification.controller.js` returns `{success:true,...}`. Two conventions, one API. |
| Error shape is not uniform | `{message}` in most controllers, `{success:false, message}` in `notification.controller.js`. |
| Status codes are inconsistent | "not authorised" is `403` in `auth.middleware.js:13` for an *invalid token* (should be `401`), while `task.controller.js:156,213` also uses `403`. `400` is used both for validation and for "cannot delete yourself". |
| No content negotiation | Nothing sets `Accept`; all responses are `application/json` with no `charset`, no `Content-Type` on uploads download path. |
| No versioning | Everything is unversioned under `/api`. |
| No request id | No correlation id, so the `err.message` handed to the client cannot be matched to a server log line. |
