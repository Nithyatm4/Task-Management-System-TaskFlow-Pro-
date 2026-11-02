# TaskFlow Pro — Existing Architecture (As-Is)

> Phase 0 deliverable. Describes the system **exactly as extracted** from
> `Task-Management-System-main.zip`. No files were modified to produce this document.

## 1. Identification

| Property | Value |
|---|---|
| Source archive | `D:\Microsoft Edge\Task-Management-System-main.zip` |
| Extracted to | `D:\OneDrive\Documents\Default Project\Task-Management-System-main\` |
| Files | 38 (excluding directories) |
| Total size | 2,745,019 bytes |
| Application name | TaskFlow Pro (UI) / Task Management System (repo name) |
| Version metadata | **None** — no `package.json`, no `version` field anywhere |
| VCS metadata | **None** — no `.git`, no `.gitignore`, no `.env`, no `.env.example` |

## 2. Top-level layout

```
Task-Management-System-main/
├── README.md                      # generic template, does not describe this codebase
├── backend/                       # Express API (15 files)
│   ├── server.js                  # app bootstrap + static hosting + cron
│   ├── config/
│   │   ├── db.config.js           # mysql2 pool
│   │   └── email.config.js        # nodemailer transport
│   ├── controllers/               # 5 files
│   │   ├── auth.controller.js
│   │   ├── task.controller.js
│   │   ├── user.controller.js
│   │   ├── team.controller.js
│   │   └── notification.controller.js
│   ├── middleware/
│   │   ├── auth.middleware.js
│   │   └── upload.middleware.js
│   └── routes/                    # 5 files
│       ├── auth.routes.js
│       ├── task.routes.js
│       ├── user.routes.js
│       ├── team.routes.js
│       └── notification.routes.js
├── database/
│   └── schema.sql                 # single DDL file, 8 tables, 100 lines
├── frontend/                      # static SPA-ish multipage app (21 files)
│   ├── index.html                 # login
│   ├── pages/                     # 11 HTML pages
│   └── assets/
│       ├── css/                   # 3 stylesheets
│       └── js/                    # 5 script files
└── uploads/
    └── 1774323332640-995963953.pdf  # committed fixture/binary (2.5 MB)
```

## 3. Deployment model

The backend serves **both** the API and the static frontend from a single Express
process (`backend/server.js:17-18`):

```js
app.use('/uploads', express.static(path.join(__dirname, '../uploads')));
app.use(express.static(path.join(__dirname, '../frontend')));
```

There is no build step, no bundler, no transpiler and no test runner.
The frontend is plain ES2017+ executed directly by the browser.

**Consequence:** the URL space is shared. A missing API route does not return
JSON — it is swallowed by the SPA fallback at `backend/server.js:30-32` and
returns `index.html` with `Content-Type: text/html`.

## 4. Request lifecycle (as built)

```
Browser
  │
  ├─ GET /pages/*.html ──────► express.static(frontend)  → HTML file
  ├─ GET /assets/*    ──────► express.static(frontend)  → css/js
  ├─ GET /uploads/*   ──────► express.static(uploads)   → attachment
  │
  └─ /api/*
        │
        ├─ cors()                        (global, wide open)
        ├─ express.json()                (default 100 kb limit)
        ├─ express.urlencoded()
        │
        ├─ verifyToken middleware        (JWT in Authorization: Bearer)
        ├─ isAdmin / isTaskManagerOrAdmin (role gate, coarse)
        │
        └─ controller  ──► mysql2 pool.query()   ← SQL lives in the controller
                       └► sendEmail()             ← side effect in the controller
```

There is **no** controller → service → repository separation. Controllers talk to
the database pool directly and also send e-mail and write notifications inline
(e.g. `backend/controllers/task.controller.js:78-105`).

## 5. Frontend architecture

### 5.1 Two incompatible frontend generations coexist

This is the single most important structural finding.

| | **Generation A ("icons/layout")** | **Generation B ("utils/sidebar")** |
|---|---|---|
| Scripts | `icons.js` + `api.js` + `layout.js` | `utils.js` + `sidebar.js` |
| Global `api` | object with `.get/.post/.put/.patch/.delete/.upload` (`api.js:14-40`) | **function** `api(endpoint, options)` (`utils.js:41`) |
| Layout API | `renderLayout(title, subtitle, activePage)` into `#app-layout` | `Sidebar.init(activePage, title, subtitle)` into `#app` |
| Root class | `.app-layout` / `.page-content` | `.app-wrapper` / `.page-body` |
| Response shape | bare arrays / `{message}` | `{success, data}` envelope |
| Roles | `admin`, `task_manager`, `viewer` | `admin`, `manager`, `member` |
| Used by | `index.html`, `dashboard.html`, `tasks.html`, `kanban.html`, `teams.html`, `activity.html`, `task-detail.html`, `create-task.html`, `profile.html`, `register.html`, `admin-dashboard.html` | `users.html` only |
| CSS support | present in `style.css` | **absent** — `style.css` has no `.app-wrapper`, `.page-body`, `.nav-link`, `.topbar-title`, `.toast`, `.search-bar`, `.filter-select`, `.table-container`, `.brand-text`, `.logo-icon` |

`api.js` declares `const api = {...}` and `utils.js` declares `const api = async (...)`.
Loading both on one page is a **syntax error** (`Identifier 'api' has already been
declared`). No page loads both, but the two files define incompatible contracts for
the same global name.

`users.html` is therefore orphaned: its shell renders unstyled, and its data calls
expect a `{success, users}` envelope the API never returns. `admin-dashboard.html`
is the working replacement for it, but `users.html` is still reachable at
`/pages/users.html` and is the only link target in `sidebar.js:75`.

### 5.2 Page inventory

| Page | Generation | Shell | Data sources | State |
|---|---|---|---|---|
| `frontend/index.html` | A | own markup | `POST /auth/login` | working |
| `frontend/pages/register.html` | A | own markup | `POST /auth/register` | working (insecure) |
| `frontend/pages/dashboard.html` | A | `layout.js` | `GET /tasks` | working |
| `frontend/pages/tasks.html` | A | `layout.js` | `GET /tasks`, `GET /users` | partially broken (see BUG-04) |
| `frontend/pages/kanban.html` | A | `layout.js` | `GET /tasks`, `PATCH /tasks/:id/status` | working (fragile) |
| `frontend/pages/task-detail.html` | A | `layout.js` | `GET /tasks/:id`, comments, upload | working |
| `frontend/pages/create-task.html` | A | `layout.js` | `GET /users`, `GET /teams`, `POST/PUT /tasks` | partially broken (BUG-04, BUG-05) |
| `frontend/pages/teams.html` | A | `layout.js` | `GET /teams`, `POST /teams` | list/create only |
| `frontend/pages/activity.html` | A | `layout.js` | `GET /tasks/logs` | working |
| `frontend/pages/profile.html` | A | `layout.js` | `PUT /auth/change-password` | working |
| `frontend/pages/admin-dashboard.html` | A | `layout.js` | `GET /tasks`, `GET /users`, `PUT/DELETE /users/:id` | working |
| `frontend/pages/users.html` | B | `sidebar.js` | `GET /users`, `PUT /users/:id` | **broken** (BUG-01) |

### 5.3 Navigation graph

`layout.js:111-122` is the only router:

```
dashboard ─► /pages/dashboard.html
tasks     ─► /pages/tasks.html
kanban    ─► /pages/kanban.html
activity  ─► /pages/activity.html
users     ─► /pages/admin-dashboard.html   (label says "User Management")
teams     ─► /pages/teams.html
profile   ─► /pages/profile.html
```

Bare `requireAuth()` calls which add **no** role gate: `tasks.html:45`,
`kanban.html:16`, `task-detail.html:15`, `activity.html:15`, `profile.html:15`,
`dashboard.html:15`. Only `admin-dashboard.html:39`, `create-task.html:22` and
`teams.html:30` branch on role — and three of those are cosmetic redirects, not
security controls.

### 5.4 Broken / missing links

| From | Target | Status |
|---|---|---|
| `teams.html:79` `viewTeam()` | `/pages/team-detail.html?id=` | **file does not exist** |
| `sidebar.js:33` | `/frontend/index.html` | wrong prefix; works only because the catch-all serves `index.html` |
| `utils.js:33,55,198` | `/frontend/index.html` | same accidental fallback |
| `sidebar.js:26,75` | `/frontend/pages/*.html` | same accidental fallback |
| `frontend/index.html:27` | `/pages/register.html` | resolves (static root is `frontend/`) |

The `/frontend/`-prefixed URLs only work because `backend/server.js:30` returns
`index.html` for every unmatched GET. Direct navigation to
`/frontend/pages/dashboard.html` would render the **login page** at the dashboard
URL — a silent, confusing failure that is not obvious in click-through testing.

### 5.5 Dead frontend assets

| File | Why dead |
|---|---|
| `frontend/assets/css/kanban.css` | Not referenced by any HTML. Its selectors (`.kanban-wrapper`, `.column-header`, `.column-title`, `.column-cards`, `.card-priority-stripe`) do not match `kanban.html`, which uses `.kanban-board`, `.kanban-column-header`, `.kanban-count`, `#col-*`, `.task-card-title`. Stale stylesheet from an earlier design. |
| `frontend/assets/css/admin.css` | Referenced only by the broken `users.html`. Selectors (`.role-select`, `.status-toggle`, `.toggle-switch`, `.teams-grid`, `.section-tabs`) are not used by any page. Also references CSS variables that do not exist: `--gray-600`, `--gray-700`, `--gray-500`, `--gray-200` (only `--gray` is declared in `style.css:9`). |
| `frontend/assets/js/sidebar.js` | Only `users.html` loads it, and its `loadNotifications()` calls the unmounted `/api/notifications`. |
| `frontend/assets/js/utils.js` | Only `users.html` loads it; duplicates `api.js` under a conflicting global name. |

`frontend/assets/js/icons.js` is live and correct — all 34 icon names referenced by
pages exist in the `ICONS` map (verified by diffing defined vs. used names).

## 6. Backend structure assessment

| Folder | Present? | Populated? |
|---|---|---|
| `config/` | yes | 2 files, but there is no central env loader — `dotenv.config()` is called in 5 separate modules |
| `modules/` | no | — |
| `middleware/` | yes | 2 files (auth, upload) — no error handler, no validator, no rate limiter, no security headers |
| `database/` | no (DDL lives in `/database` at repo root) | — |
| `services/` | no | all business logic is inside controllers |
| `jobs/` | no | cron is inlined at `server.js:35-60` |
| `utils/` | no | duplicated helpers across controllers |
| `validators/` | no | ad-hoc `if (!field)` checks inside controllers |
| `docs/` | no | — |

Duplicated logic that should live in one place:

| Logic | Locations |
|---|---|
| `logActivity()` | `task.controller.js:5-10` (and re-implemented implicitly in `task.controller.js:87,168,172,215,231,252,280`) |
| `createNotification()` | `task.controller.js:12-17`, inline at `server.js:53-54` |
| Assignment e-mail template | `task.controller.js:27-75` |
| Date formatting helpers | `utils.js` (`DateUtils`) **and** `layout.js:203-214` (`timeAgo`, `formatDate`) |
| Notification dropdown | `layout.js:124-201` **and** `sidebar.js:144-191` |
| `isAdmin` semantics | `auth.middleware.js:17-20` **and** inline `req.user.role !== 'admin'` in `task.controller.js:155,213`, `task.controller.js:291`, `notification.controller.js:55` |

## 7. Data flow

```
users ──created_by──┐
                    ├──< tasks >── assigned_to ── users
teams ──team_id─────┘   │
                        ├──< attachments >── users
                        ├──< comments >──── users
                        ├──< activity_logs >─ users
                        └──< notifications >─ users
team_members >── teams
             >── users
```

All write paths are synchronous HTTP request → SQL → response. There is no
queue, no transaction, no outbox. Notification and e-mail fan-out happen inside
the request handler (`task.controller.js:89-99`, `:185-201`, `:254-266`), so a slow
SMTP server delays the HTTP response even though the e-mail promise is not awaited
in one branch (`task.controller.js:51` returns a promise that is `.catch`-ed but not
awaited).

## 8. Security posture summary

Detailed in `SECURITY_AUDIT.md`. Headline findings:

- Self-service admin registration — `register.html` offers an `admin` option and
  `auth.controller.js:13` accepts any of the three roles without verification.
- No ownership check on `PATCH /api/tasks/:id/status`, `GET /api/tasks/:id`,
  `POST /api/tasks/:id/comments`, `POST /api/tasks/:id/attachments` (IDOR).
- Stored XSS through `innerHTML` rendering of task titles, descriptions,
  comments and user names (13 call sites).
- JWT in `localStorage`; no refresh, no revocation, no rotation.
- No rate limiting on `POST /api/auth/login`.
- Raw `err.message` returned to clients on ~20 error paths.

## 9. Phase 1 target

The restructure performed in Phase 1 replaces section 6 only. Sections 3
(deployment model), 4 (request lifecycle) and 7 (data flow) are preserved
deliberately so the existing frontend keeps functioning while the backend is
migrated module by module.
