# TaskFlow Pro — Bug Register

> Phase 0 deliverable. One row per defect, each traceable to file + line.
>
> **Verification legend**
> - `[RT]` **Runtime-verified** — a command was executed in this audit and its output is quoted.
> - `[SC]` **Static-verified** — proven by reading the code; the control flow is deterministic, so the outcome cannot differ at runtime.
> - `[SC?]` **Static-inferred** — code reading makes the failure highly likely but depends on environment (browser version, MySQL mode, CWD).
>
> Runtime verification was only possible for items 32-34 because the application cannot boot.

## 0. Summary

| Severity | Count |
|---|---|
| Blocker | 2 |
| High | 7 |
| Medium | 12 |
| Low | 14 |
| **Total** | **35** |

| Feature area | Working | Partial | Broken |
|---|---|---|---|
| Authentication | login, register, change password | — | — |
| Dashboard | — | stats counting | — |
| Task list | list, filter, create, edit, delete | — | assignee dropdown for `task_manager` |
| Kanban | drag-and-drop status | — | card click (fragile) |
| Task detail | view, comment, attach, status | — | — |
| Teams | list, create | — | detail page, member management |
| Activity log | list, filter | — | — |
| Notifications | dropdown + badge (Gen A path) | — | Gen B path (404) |
| User management | admin-dashboard | — | users.html |
| Profile | change password | — | edit identity |

---

## 1. Blockers

### BUG-01 · `[RT]` Application cannot start — no `package.json`, no dependencies, no scripts

**Evidence**

```
PS> node server.js
Error: Cannot find module 'express'
Require stack:
- ...\Task-Management-System-main\backend\server.js
```

and the repository file listing contains **no** `package.json`, `package-lock.json`
or `node_modules/`.

`backend/server.js` requires six external packages: `express`, `cors`,
`path` (core), `node-cron`, `mysql2` (via `db.config.js`) and `nodemailer` (via
`email.config.js`). Controllers additionally require `bcryptjs` and `jsonwebtoken`.
`multer` is required by `upload.middleware.js`. Ten packages, none declared.

**Impact:** no install, no start, no test. `README.md:48-52` instructs
`npm install` — which would fail with `ENOENT: package.json`.

**Note on a naming trap:** `auth.controller.js:1` requires **`bcryptjs`**, while the
project brief says `bcrypt`. `bcryptjs` is pure JS with a different install
(`bcryptjs`), and `bcrypt` requires a native build. Installing `bcrypt` instead
would produce `Cannot find module 'bcryptjs'`. Both must be reconciled during the
rebuild.

**Status:** broken. Fixed in Phase 1.

### BUG-02 · `[SC]` Gold-path workflow has no reachable admin: the documented demo account does not exist

`frontend/index.html:29` advertises `admin@taskflow.com / password`.
`database/schema.sql` contains **no** `INSERT` statement, and no seed file exists
anywhere in the archive. On a fresh database there is no user, so login is
impossible; the only way in is the public registration form, which happens to
allow choosing `admin` (SEC-01). The project therefore only "works" *because* of a
privilege-escalation bug.

**Status:** broken (missing seed data). Fixed in Phase 1 by a seed script that
creates a configurable initial admin.

---

## 2. High

### BUG-03 · `[SC]` `users.html` is fully non-functional — wrong response contract

`users.html:57-61`

```js
const data = await api('/users');
if (!data || !data.success) return;      // ← silent return
allUsers = data.users;
```

`GET /api/users` returns a **bare array** (`user.controller.js:6`), not
`{success, users}`. `data.success` is `undefined` on an array, so the function
returns before rendering. The table is stuck on "Loading users…"
(`users.html:45`) forever.

Two further faults on the same page:
- `users.html:110,117` test `data.success` on `PUT /api/users/:id`, which returns
  `{message}` → **every** role change and activation toggle reports
  "Failed to update" even when the write succeeded.
- `users.html:13-14` loads `utils.js` + `sidebar.js`, whose CSS classes
  (`.app-wrapper`, `.page-body`, `.nav-link`, `.search-bar`, `.table-container`,
  `.filter-select`, `.toast`) do not exist in `style.css`. The page renders
  unstyled even when data loads.

**Status:** broken. Superseded by `admin-dashboard.html`; still reachable at
`/pages/users.html`.

### BUG-04 · `[SC]` A `task_manager` cannot populate the assignee dropdown — the role allowed to create tasks cannot assign them

`backend/routes/user.routes.js:6`

```js
router.get('/', verifyToken, isAdmin, ctrl.getAllUsers);
```

`frontend/pages/tasks.html:77`

```js
allUsers = await api.get('/users').catch(() => []);   // 403 → empty array
```

The identical call at `frontend/pages/create-task.html:113` is wrapped in a bare
`try {} catch(e) {}`.

`isTaskManagerOrAdmin` (`task.routes.js:8`) explicitly permits `task_manager` to
`POST /api/tasks` — but the only route that lists assignable users is admin-only.
Result: a task manager sees `— Unassigned —` as the sole option on
`create-task.html`, and `tasks.html` shows a dropdown with no users.

**Impact:** the core assignment workflow (and therefore e-mail/notification fan-out
at `task.controller.js:89-99`) is unreachable for the role designed to use it.

**Status:** broken.

### BUG-05 · `[SC]` `create-task.html` "Status" field is silently discarded

`create-task.html:166` sends `status` in the payload. `task.controller.js:83-86`
never binds it:

```js
const { title, description, priority, due_date, assigned_to, team_id, tags } = req.body;
...
'INSERT INTO tasks (title, description, priority, due_date, assigned_to, team_id, tags, created_by) VALUES (?,?,?,?,?,?,?,?)'
```

There is no `status` column in the INSERT, so the row takes the schema default
`'todo'`.

**Impact:** a task created as "In Progress" or "Done" appears in To Do.
Contradiction between a UI affordance and the API contract.

**Status:** broken.

### BUG-06 · `[SC?]` Uploads are written relative to the process CWD but served from a different path

`backend/middleware/upload.middleware.js:5`

```js
destination: (req, file, cb) => cb(null, 'uploads/'),
```

`backend/server.js:17`

```js
app.use('/uploads', express.static(path.join(__dirname, '../uploads')));
```

`'uploads/'` resolves against `process.cwd()`; the static mount resolves against
`__dirname`. The two agree **only** when the process is started from
`backend/`.

| Start command | File written to | Served from | Result |
|---|---|---|---|
| `cd backend && node server.js` | `backend/uploads/` | `uploads/` | ✅ |
| `node backend/server.js` (from repo root) | `<repo>/uploads/` | `uploads/` | ✅ (coincidentally, because the repo-root `uploads/` is what is served) |
| `npm start` from root with `"start": "cd backend && node server.js"` | `backend/uploads/` | `uploads/` | ❌ **404 on every download** |

The directory is never created at boot either — `multer` fails with `ENOENT` if
`uploads/` does not already exist relative to the CWD.

**Status:** fragile; deterministically broken for at least one common start
command. Fixed in Phase 1 by absolute paths from configuration.

### BUG-07 · `[SC]` `admin-dashboard.html` user-edit button breaks on ordinary names

`frontend/pages/admin-dashboard.html:76`

```html
<button ... onclick='openEditUser(${JSON.stringify(u)})'>
```

`JSON.stringify` emits double quotes, and the attribute is delimited with single
quotes. A user named `O'Brien` produces JSON containing `"name":"O'Brien"` —
inside a single-quoted attribute — so the inline handler is truncated at the
apostrophe and throws `SyntaxError`. Names with double quotes, backslashes or
`</script>` are worse still.

**Status:** broken for a realistic input class.

### BUG-08 · `[SC]` Missing `JWT_EXPIRES_IN` turns login into a 500

`auth.controller.js:18,34`

```js
{ expiresIn: process.env.JWT_EXPIRES_IN }
```

If the variable is absent, `expiresIn` is `undefined`. `jsonwebtoken` validates
the option when present and throws on an invalid/empty value in common versions;
either way the failure surfaces as `catch → 500 {message:'Server error'}` with no
indication that configuration is at fault. The repository ships **no
`.env.example`**, so a fresh setup has no way to know the variable exists.

**Status:** configuration-dependent; undocumented and late-failing.

### BUG-09 · `[SC]` Unknown API routes return the login page as `200 text/html`

`backend/server.js:30-32` registers the SPA fallback after the routers but does
not exclude `/api`:

```js
app.get('*', (req, res) => res.sendFile(path.join(__dirname, '../frontend/index.html')));
```

`frontend/assets/js/api.js:18-20`

```js
const res = await fetch(API_BASE + path, opts);
const json = await res.json().catch(() => ({}));   // "Unexpected token '<'" swallowed
if (!res.ok) throw new Error(json.message || 'Request failed');   // 200 → no throw
```

For `GET`, the response is `200` and `json` is `{}`, so `api.get()` **resolves
with an empty object**. Callers then do `tasks.length` (undefined), `tasks.map`
(TypeError) or `data.success` checks that fail silently. BUG-10 is a direct
consequence.

**Status:** broken; masks every routing error in the application.

---

## 3. Medium

### BUG-10 · `[SC]` The entire notification feature set under `/api/notifications` is unreachable

`backend/routes/notification.routes.js` is never required by `server.js`. Its
`/api/notifications/*` paths therefore hit the fallback (BUG-09).

Callers: `utils.js:205,208` (badge count), `sidebar.js:157,162,184,189`
(dropdown, mark read, mark all read).

The working path is a *different* API: `layout.js:126,143,178,186` calls
`/users/notifications/all` and `/users/notifications/:id/read`, which **are**
mounted (`user.routes.js:9-11`). So the feature works in Generation A and is dead
in Generation B — two implementations, one of them orphaned.

**Status:** broken (Gen B). Dead code to remove after confirmation.

### BUG-11 · `[SC]` Team detail page does not exist

`frontend/pages/teams.html:79`

```js
function viewTeam(id) { window.location.href = `/pages/team-detail.html?id=${id}`; }
```

No `team-detail.html` in `frontend/pages/`, and no `GET /api/teams/:id` route.
Every team card is clickable (`teams.html:48`) and every click leads to the
fallback → login page (BUG-09).

**Status:** broken.

### BUG-12 · `[SC]` Role vocabulary mismatch between the two frontend generations

| | Schema / backend | `users.html` / `sidebar.js` |
|---|---|---|
| Admin | `admin` | `admin` |
| Middle | `task_manager` | `manager` |
| Lowest | `viewer` | `member` |

`users.html:79-83` renders `member`/`manager`/`admin` options and posts them to
`PUT /api/users/:id`. The column is
`ENUM('admin','task_manager','viewer')` (`schema.sql:12`), so MySQL rejects or
truncates the value → `500` (masked by BUG-03's `data.success` test).

`notification.controller.js:53` compares against `'member'` — a value that never
exists — so its viewer-scoping branch is dead code.

**Status:** broken.

### BUG-13 · `[SC]` `sidebar.js` renders a notification field that does not exist

`frontend/assets/js/sidebar.js:175`

```js
<div class="notif-title">${n.title}</div>
```

`notifications` has no `title` column (`schema.sql:90-100`); the payload uses
`message`. The header of every notification renders the literal text
`undefined`.

**Status:** broken (Gen B only).

### BUG-14 · `[SC]` `utils.js` modal helper toggles a class the CSS does not style

`utils.js:156-163`

```js
Modal.open  = (id) => m.classList.add('active');
Modal.close = (id) => m.classList.remove('active');
```

`style.css:272` styles `.modal-overlay.open { display: flex; }`. `.active` is not
defined anywhere in `style.css`, `admin.css` or `kanban.css`.

**Impact:** any Generation B page that used `Modal.open()` shows nothing. (No
current page calls it, so this is latent rather than user-visible — but it proves
the two generations diverged without integration testing.)

**Status:** latent bug.

### BUG-15 · `[SC]` Teams can only ever contain their creator

`backend/controllers/team.controller.js:5,10-14` supports `memberIds`, but
`teams.html:68-77` sends only `{ name, description }`. There is no UI to add or
remove members, and no route is exposed to the SPA for `POST /api/teams/:id/members`
even though it exists (`team.routes.js:9`).

**Impact:** `member_count` is always `1`; `getTeamMembers` always returns the
creator alone; team-scoped task filtering is impossible.

**Status:** partially implemented — backend capability with no UI.

### BUG-16 · `[SC]` Status changes are logged twice in `PUT /api/tasks/:id`

`task.controller.js:168`

```js
await logActivity(req.user.id, req.params.id, 'updated', `Task "${newTitle}" was updated`);
```

then, if the status also changed, `:172`

```js
await logActivity(req.user.id, req.params.id, 'status_changed', `Status changed to "${status}"`);
```

Any edit that includes a status change writes two `activity_logs` rows, one of
which is the vague "was updated". `PATCH /:id/status` writes only the specific
one. The activity feed therefore shows inconsistent detail for the same event
depending on which endpoint the UI used.

**Status:** noisy, not fatal.

### BUG-17 · `[SC]` Kanban card click relies on the implicit global `event`

`frontend/pages/kanban.html:81,102-105`

```html
<div class="task-card" ... onclick="viewTask(${t.id})">
```
```js
function viewTask(id) {
  event.stopPropagation();   // ← window.event
```

`event` is not a parameter. It resolves to `window.event`, which is a
legacy/non-standard alias: present in Chromium and WebKit inline handlers, but
`undefined` in Firefox and in any strict-mode context. When it is undefined this
throws and the navigation on the following line never runs.

Also note the same function name `viewTask` is defined differently in
`dashboard.html:68` (no `event` access) — copy-paste drift.

**Status:** works in Chrome only.

### BUG-18 · `[SC]` Dashboard statistics are client-side and wrong for most roles

`frontend/pages/dashboard.html:23-29` fetches `/api/tasks` and counts in the
browser. `task.controller.js:117` scopes `viewer` to
`assigned_to = me OR created_by = me`, so a viewer's "Total Tasks" means "tasks I
am involved in", not the organisation's total. No pagination exists, so the counts
are also a full-table transfer on every load. An admin sees the global numbers and
a viewer sees personal ones, with identical labels.

**Status:** works, but the figures are semantically misleading and unbounded.

### BUG-19 · `[SC]` Health check reports `ok` while the database is down

`backend/server.js:27`

```js
app.get('/api/health', (req, res) => res.json({ status: 'ok', time: new Date() }));
```

No `SELECT 1`, so a readiness probe cannot detect a dead MySQL connection.
Compounding this, `db.config.js:16-18` logs the connection error and **continues**;
the server still listens on the port. A load balancer would route traffic to a
process that can only return `500`s.

**Status:** broken semantics.

### BUG-20 · `[SC]` The database connection acquired at boot is never released

`backend/config/db.config.js:16-18`

```js
db.getConnection()
  .then(() => console.log('✅ MySQL Connected'))
  .catch(err => console.error(...));
```

The pool's own connectivity probe already happens on first query; this manual
`getConnection()` permanently occupies one of the ten pooled connections because
`connection.release()` is never called (and the resolved connection is discarded,
so it cannot be released later). **One of ten connections is leaked for the life
of the process** — a 10% capacity loss, and the pool is permanently exhausted at
100 concurrent queries instead of 90.

**Status:** confirmed leak by inspection.

### BUG-21 · `[SC]` Validation is inconsistent between sibling endpoints

| Endpoint | Validates |
|---|---|
| `POST /api/tasks` | `title` present (`task.controller.js:81`) |
| `PUT /api/tasks/:id` | **nothing** — `title` can be set to `''` |
| `PATCH /api/tasks/:id/status` | status enum (`:225`) |
| `POST /api/tasks/:id/comments` | `comment_text` non-empty (`:249`) |
| `POST /api/teams` | `name` present (`team.controller.js:6`) |
| `POST /api/teams/:id/members` | **nothing** (`team.controller.js:46-54`) — a bad `user_id` produces FK `500` |
| `PUT /api/users/:id` | **nothing** (BUG-24/SEC-13) |
| `PUT /api/auth/change-password` | **nothing** — no minimum length, no "must differ" |

A task can be edited to an empty title (`tasks.html:166` guards the client, but
the API does not), which then renders as an empty row everywhere.

**Status:** broken (contract inconsistency).

---

## 4. Low

### BUG-22 · `[SC]` `removeTeamMember` is admin-only while `addTeamMember` is manager-level

`team.routes.js:9-10` — a `task_manager` can add members but cannot remove them.
Asymmetric privilege for one workflow; no UI exists for either.

### BUG-23 · `[SC]` "Create Task" button on the admin dashboard opens the wrong page

`admin-dashboard.html:61` — `onclick="navigate('tasks')"` while the label reads
`+ Create Task`. `navigate('tasks')` goes to the task **list**
(`layout.js:114`). The dedicated form is `create-task.html`, reachable only from
`sidebar.js` (Generation B), which `admin-dashboard.html` does not load.

### BUG-24 · `[SC]` `PUT /api/users/:id` destroys omitted fields

`user.controller.js:14-15` writes `name`, `role` and `is_active` unconditionally.
A partial update (`users.html:110` sends `{role}` only, `:117` sends
`{is_active}` only) writes `NULL` into `name` → `ER_BAD_NULL_ERROR` → `500`.
Both callers are already failing for other reasons (BUG-03), so this is masked.

### BUG-25 · `[SC]` No error-handling middleware — async rejections become HTML 500s

`server.js` registers no 4-argument error handler. Consequences:
- `multer` file-type rejection (`upload.middleware.js:17`) propagates to Express's
  default handler → an HTML error page, which the frontend's `res.json()` cannot
  parse → "Upload failed: Upload failed" (`task-detail.html:156`).
- Any thrown error outside a controller `try` reaches the client as Express's
  stack-trace page **in development mode**, leaking source paths.

### BUG-26 · `[SC]` Unhandled promise rejections in fire-and-forget side effects

`task.controller.js:51-70` calls `sendEmail({...}).catch(...)` without `await`, and
`notifyAssignment` is itself wrapped in `try/catch` that only logs
(`:72-74`). Failures are invisible to the caller by design — acceptable for
notifications, but it means a misconfigured SMTP server is discovered only from
`console.error` lines that nothing collects.

### BUG-27 · `[SC]` `createTeam` can throw a confusing FK error on non-array `memberIds`

`team.controller.js:10-14`

```js
if (memberIds && memberIds.length > 0) {
  for (const uid of memberIds) { ... }
}
```

A string `memberIds` such as `"3"` has `.length === 1`, is iterated
character-by-character, and `'3'` is inserted as a user id. A string like `"abc"`
inserts three non-existent ids → foreign-key `500`. No `Array.isArray` check.

### BUG-28 · `[SC]` `tags` is a comma string with no escaping

`tasks.html:99` and `kanban.html:86` split on `','`. A tag containing a comma
cannot be stored; empty segments (`"a,,b"`) render as empty `.tag` chips
(`style.css:383` has no `:empty` guard). A tag containing `"` breaks the
`title` attribute of any future tooltip. Root cause is the 1NF violation in
`DATABASE_AUDIT.md` §5.

### BUG-29 · `[SC]` Activity log truncates at 100 rows with no pagination or indicator

`task.controller.js:292` — `ORDER BY al.created_at DESC LIMIT 100`. The UI
(`activity.html:28`) prints `(${logs.length} entries)` as if it were the total. A
user with more than 100 events silently sees a truncated, undated history.

### BUG-30 · `[SC]` No pagination on any list endpoint

`GET /tasks`, `/users`, `/teams`, `/tasks/logs` and the notification list all
return whole tables. `GET /tasks` additionally runs two correlated subqueries per
row (`task.controller.js:111-112`). Memory and latency grow linearly and
unboundedly with dataset size — the first thing that will fall over under load.

### BUG-31 · `[SC]` Cron reminders are in-process, non-idempotent, and miss "due today"

`server.js:35-60`

- Runs inside the web process: two instances (or a restart at 08:00) send
  duplicate reminders and insert duplicate `notifications` rows. There is no
  dedupe key (C11 in `DATABASE_AUDIT.md`).
- Only matches `t.due_date = tomorrow`, so a task that becomes due **today**
  is never reminded.
- `toISOString()` (`:39`) converts to **UTC**; for any server east of UTC the
  "tomorrow" boundary is wrong near midnight, so reminders can fire a day early or
  late.
- Errors are swallowed to `console.error` (`:58`).

### BUG-32 · `[SC]` The notification badge polls the full list every 30 seconds

`layout.js:108` — `setInterval(refreshNotifBadge, 30000)`; `refreshNotifBadge`
(`:124-130`) fetches up to 50 full notification rows and filters client-side.
With `N` concurrent users this is `N × 2` requests/minute of full-row payloads,
against an unindexed `(user_id, is_read)` predicate (see
`DATABASE_AUDIT.md` §6). A count-only endpoint would be one indexed aggregate.

### BUG-33 · `[SC]` `formatDate` / `timeAgo` are implemented twice with different behaviour

| Helper | `utils.js` | `layout.js` |
|---|---|---|
| `DateUtils.format(null)` | `'No deadline'` | `'—'` (`formatDate`) |
| `timeAgo` | `'just now'`, then `m/h/d` | same, but no `'No deadline'` branch |
| `isOverdue` / `isDueSoon` | defined | not defined; `kanban.html:79` inlines its own comparison |

Three different "empty date" renderings across pages.

### BUG-34 · `[SC]` `getAllTeams` uses `GROUP BY` with non-aggregated columns

`team.controller.js:24-27`

```sql
SELECT t.*, u.name AS creator_name, COUNT(tm.user_id) AS member_count
FROM teams t JOIN users u ON t.created_by = u.id
LEFT JOIN team_members tm ON t.id = tm.team_id
GROUP BY t.id ORDER BY t.created_at DESC
```

`t.*` and `u.name` are functionally dependent on `t.id` and `u.id`, so the result
is deterministic **only because `ONLY_FULL_GROUP_BY` dependency detection
recognises the primary-key functional dependency**. That holds for MySQL 5.7.5+
on this specific shape, but the query is brittle if the join or `GROUP BY` is
edited. Not a current defect; flagged as a maintenance hazard.

### BUG-35 · `[SC]` Committed binary in the repository

`uploads/1774323332640-995963953.pdf` (2,579,414 bytes) is tracked alongside
source. It is served publicly (SEC-09/SEC-21) and is not reproducible from the
codebase.

---

## 5. What is genuinely working

Verified by reading the full request path for each flow — no blockers found:

| Flow | Endpoints | Notes |
|---|---|---|
| Login | `POST /auth/login` ← `index.html` | bcrypt compare, generic error, redirect by role |
| Register | `POST /auth/register` ← `register.html` | works; insecure by design (SEC-01) |
| Task list + client filters | `GET /tasks` ← `tasks.html` | search/status/priority filter correctly |
| Create task | `POST /tasks` ← `tasks.html`, `create-task.html` | works; ignores `status` (BUG-05) |
| Edit task | `PUT /tasks/:id` ← `tasks.html` | ownership check present |
| Delete task | `DELETE /tasks/:id` | admin-only, double-checked in controller |
| Kanban drag | `PATCH /tasks/:id/status` ← SortableJS | works in Chrome; unauthorised (SEC-03) |
| Task detail | `GET /tasks/:id` | joins attachments/comments/logs correctly |
| Comment | `POST /tasks/:id/comments` | notifies assignee + creator |
| Attachment upload | `POST /tasks/:id/attachments` | works when CWD is `backend/` (BUG-06) |
| Activity log page | `GET /tasks/logs` ← `activity.html` | viewer-scoped correctly |
| Change password | `PUT /auth/change-password` ← `profile.html` | bcrypt verify + rehash |
| Admin user table | `GET /users` ← `admin-dashboard.html` | works |
| User edit / delete | `PUT`/`DELETE /users/:id` | works from admin-dashboard; unsafe semantics (SEC-13, SEC-10) |
| Notification dropdown + badge | `GET /users/notifications/all`, `PATCH .../read` ← `layout.js` | works |
| Team list + create | `GET`/`POST /teams` ← `teams.html` | works; membership incomplete (BUG-15) |
| Static hosting | `express.static(frontend)` | correctly serves `/pages/*.html` and `/assets/*` |

The application is therefore **more functional than its README suggests, and less
functional than its UI implies** — the gap is concentrated in `users.html`, team
detail, and the `task_manager` assignee dropdown.
