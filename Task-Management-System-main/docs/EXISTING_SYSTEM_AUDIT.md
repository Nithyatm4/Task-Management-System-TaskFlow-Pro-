# TaskFlow Pro — Existing System Audit (Phase 0)

> **Scope:** complete audit of the project extracted from
> `D:\Microsoft Edge\Task-Management-System-main.zip` into
> `D:\OneDrive\Documents\Default Project\Task-Management-System-main\`.
>
> **Method:** every one of the 38 files was read in full. Runtime checks were
> executed where the environment permitted. Nothing was modified, deleted or
> migrated during this phase.
>
> **Companion documents**
> - `EXISTING_ARCHITECTURE.md` — structure, frontend generations, data flow
> - `EXISTING_API_INVENTORY.md` — all 24 endpoints + frontend call matrix
> - `DATABASE_AUDIT.md` — 8 tables, ER diagram, constraints, indexes, 1NF gap
> - `SECURITY_AUDIT.md` — 23 findings, 4 critical
> - `BUG_REGISTER.md` — 35 defects, 2 blockers

---

## 1. Executive summary

TaskFlow Pro is a **single-process Express + MySQL + static-HTML task manager**
with JWT authentication. Functionally it covers the standard CRUD surface of a
small project tracker: tasks, teams, assignments, comments, attachments, activity
log, notification bell and a drag-and-drop Kanban board.

It is **not** currently installable or runnable. There is no `package.json`, so
`npm install` cannot resolve the ten external packages the code requires and
`node server.js` dies immediately on `Cannot find module 'express'` (runtime-verified).

Beyond the missing manifest, the codebase shows clear evidence of **two
generations of frontend written against two different backend contracts** that were
never reconciled. `users.html` — the only page from generation B — is fully broken
in three independent ways. The Kanban stylesheet and the admin stylesheet are both
orphaned from the pages they were written for.

Security is the most serious concern: four critical findings, three of which are
reproducible with a single `curl` command. Crucially, **the only way to obtain an
admin account on a fresh install is through a privilege-escalation bug** — the
public registration form accepts `role: "admin"`.

| Dimension | Grade | Rationale |
|---|---|---|
| Documentation | **F** | README is an unfilled template; no API docs; no setup guide |
| Installability | **F** | no `package.json`, no `.env.example`, no seed |
| Architecture | **D** | no layering, SQL in controllers, duplicated helpers |
| Code quality | **C-** | clean, consistent, readable — but no separation of concerns |
| Database design | **C+** | solid 3NF; one 1NF violation; dangerous cascades; wrong indexes |
| Security | **F** | 4 critical, 6 high |
| Functionality | **C** | 17 flows work; 6 are broken or partially reachable |
| Frontend consistency | **D** | two incompatible generations, 2 dead stylesheets, 1 dead page |

**Recommendation:** the backend should be rebuilt module by module (Phase 1) with
authentication and resource authorisation fixed first. The frontend needs a
consolidation pass but is out of scope for Phase 1. The database needs only
additive changes.

---

## 2. Objective 1 — Project structure analysis

Full structural breakdown is in `EXISTING_ARCHITECTURE.md` §2-6. Key points:

- **38 files, 2.75 MB**, of which **2.58 MB is a single committed PDF** in
  `uploads/`. Excluding it, the source is ~165 KB.
- No `package.json`, `package-lock.json`, `node_modules`, `.git`, `.gitignore`,
  `.env`, `.env.example`, `Dockerfile`, CI config, or test directory.
- The backend has `config/`, `controllers/`, `middleware/`, `routes/` and
  `server.js` — but **no** `services/`, `repositories/`, `validators/`, `utils/`,
  `jobs/` or `docs/`. Every SQL statement lives inside a controller.
- **Unused / dead files:** `backend/routes/notification.routes.js`,
  `backend/controllers/notification.controller.js` (complete but never mounted);
  `frontend/assets/css/kanban.css` (loaded by nothing, selectors match nothing);
  `frontend/assets/css/admin.css` (loaded only by the broken `users.html`,
  selectors match nothing, references 4 undefined CSS variables);
  `frontend/assets/js/sidebar.js` and `frontend/assets/js/utils.js` (used only by
  `users.html`).
- **Duplicates:** `api.js` vs `utils.js` (two API clients, conflicting global
  `api`), `layout.js` vs `sidebar.js` (two shells, two notification widgets),
  `layout.js:203-214` vs `utils.js:99-123` (two date-helper sets).
- **Missing files:** `package.json`, `.env.example`, `.gitignore`, seed SQL,
  `frontend/pages/team-detail.html`, `backend/docs/*`, any test file.

## 3. Objective 2 — Frontend analysis

### Pages (12 total)

`index.html` (login) and 11 pages under `pages/`. Full table in
`EXISTING_ARCHITECTURE.md` §5.2.

### Workflows that work end-to-end

Login → dashboard → task list → task detail → comment / attach / change status →
Kanban drag → activity log → change password. Admin: user table → edit role →
delete user.

### Workflows that break

| Workflow | Break point |
|---|---|
| Register → land in app | works (insecurely) |
| Receive a task → see it assigned | works only if the creator is an admin (BUG-04 blocks `task_manager`) |
| Create a team → add members | no member UI at all (BUG-15) |
| Open a team | page does not exist (BUG-11) |
| Manage users via `users.html` | page renders nothing (BUG-03) |
| Notification bell in generation B | endpoint not mounted (BUG-10) |
| Create a task already "In Progress" | status discarded (BUG-05) |

### Frontend → backend integration

21 of 24 endpoints are consumed. Full matrix in `EXISTING_API_INVENTORY.md` §7,
including the three endpoints called by dead code and the two calls that 403 for a
legitimate role.

### Interface consistency

The interface is **visually consistent where it works** (all live pages share
`style.css` and the Lucide icon helper) but **structurally inconsistent**: the
sidebar navigation differs between `layout.js:37-56` and `sidebar.js:21-86`
(different sections, different labels, different link targets for the same
destinations — `users` → `admin-dashboard.html` in one, `users.html` in the other).

## 4. Objective 3 — Backend analysis

### Endpoints: 24 registered + 4 unreachable

Detailed in `EXISTING_API_INVENTORY.md`. Distribution:

| Module | Endpoints | Auth | Role gate | Resource gate |
|---|---|---|---|---|
| auth | 4 | 2 public, 2 token | — | — |
| tasks | 9 | all token | 2 | **2 of 9** |
| users | 6 | all token | 3 admin | self-delete only |
| teams | 5 | all token | 3 | none |
| health | 1 | public | — | — |

### Missing endpoints

14 identified (`EXISTING_API_INVENTORY.md` §8): team CRUD, attachment/comment
deletion, self-service profile, avatar upload, dashboard aggregates, pagination,
token refresh, logout, unread-count.

### Duplicate implementations

| Concern | Duplicated in |
|---|---|
| getNotifications | `user.controller.js:32-42` **and** `notification.controller.js:4-18` |
| markRead / markAllRead | `user.controller.js:44-60` **and** `notification.controller.js:20-38` |
| getActivityLogs | `task.controller.js:287-298` **and** `notification.controller.js:41-65` |
| admin check | `auth.middleware.js:17-20` **and** inline at `task.controller.js:155,213,291`, `notification.controller.js:55` |
| notification insert | `task.controller.js:12-17` **and** `server.js:53-54` |
| activity insert | `task.controller.js:5-10` (single helper, but 7 call sites pass hand-built prose) |

### Validation, error handling, authentication

- **Validation:** ad-hoc `if (!x) return 400` in 6 of 24 handlers; 18 handlers
  validate nothing. No schema, no validator library, no coercion, no type checks.
  `PUT /api/tasks/:id` accepts an empty `title`.
- **Error handling:** every controller is `try { ... } catch { res.status(500)
  .json({message:'Server error', error: err.message}) }`. No central handler, no
  error codes, no `next(err)`, no distinction between 4xx and 5xx causes, and raw
  MySQL messages are returned to clients (SEC-12).
- **Authentication:** functional. `verifyToken` decodes a Bearer JWT and attaches
  the payload to `req.user`. Weaknesses: role snapshot from the token (SEC-05),
  no `is_active` re-check (SEC-11), `403` used for an invalid token instead of
  `401`, no algorithm pinning (SEC-20). **No SQL injection anywhere** — all
  queries are parameterised.

## 5. Objective 4 — Database analysis

Full detail in `DATABASE_AUDIT.md`. Summary:

- **8 tables, 9 foreign keys, 0 views, 0 triggers, 0 indexes beyond PK/UNIQUE/FK.**
- **Relationships:** 1 M:N (`users ↔ teams` via `team_members`), 8 × 1:N, 0 × 1:1.
  No self-referencing hierarchy (no manager, no subtasks, no dependencies).
- **Normalisation:** 2NF and 3NF are clean. **One 1NF violation:**
  `tasks.tags VARCHAR(255)` holds a comma-separated list, so tags cannot be
  indexed, counted or joined — and `"a,b"` ≠ `"b,a"`.
- **Constraint gaps (12):** nullable enum columns; no `CHECK` on dates; non-unique
  team names; `activity_logs.user_id NOT NULL ON DELETE CASCADE` destroys the audit
  trail; `tasks.created_by ON DELETE CASCADE` destroys a departed user's tasks
  (and cascades onward to comments, attachments, notifications).
- **Missing indexes (8 real ones):** `tasks(status)`, `tasks(due_date)`,
  `tasks(assigned_to, status)`, `notifications(user_id, is_read)` ← the hottest
  predicate in the app, polled every 30 s per user, plus `activity_logs(created_at)`,
  `activity_logs(task_id, created_at)`, `comments(task_id, created_at)`.
  FK columns *are* indexed automatically by InnoDB, so they are not counted as
  missing.
- **Query ineffiency:** `GET /api/tasks` runs two correlated subqueries per row
  with no `LIMIT`; `GET /teams` relies on functional-dependency `GROUP BY`.
- **ER diagram:** see `DATABASE_AUDIT.md` §3 (Mermaid).
- **Runtime verification: blocked.** MySQL 8 is installed and running, but
  `root@localhost` rejects password-less login (`ERROR 1045`). The live schema,
  charset, and the format of existing `password_hash` values are therefore
  unverified. A checklist to close this gap is in `DATABASE_AUDIT.md` §9.

## 6. Objective 5 — Security analysis

Full detail in `SECURITY_AUDIT.md`. The four critical findings:

| ID | Finding | One-line exploit |
|---|---|---|
| SEC-01 | Public registration accepts `role:"admin"` | `curl -X POST /api/auth/register -d '{"role":"admin",...}'` |
| SEC-02 | Upload filter uses `ext \|\| mime` and preserves the client extension | upload `x.html` with `Content-Type: image/png` → served as `text/html` → stored XSS |
| SEC-03 | `PATCH /tasks/:id/status` has no ownership check | a `viewer` closes any task in the company |
| SEC-04 | `GET /tasks/:id` has no ownership check | a `viewer` reads every task, comment and attachment path |

Six high findings: role trusted from token (SEC-05), no output encoding at 13
`innerHTML` sites (SEC-06), token in `localStorage` with no revocation (SEC-07),
no rate limiting (SEC-08), unauthenticated `/uploads` (SEC-09), destructive
cascade-on-user-delete (SEC-10).

Also confirmed **clean**: no SQL injection (60+ parameterised queries, zero
concatenation of user input), no CSRF exposure (Bearer auth, no cookies), generic
login error message (no user enumeration), `password_hash` never leaves the server,
bcrypt cost 10.

## 7. Objective 6 — Functionality matrix

| Feature | Status | Evidence |
|---|---|---|
| JWT login | ✅ full | `index.html` → `POST /auth/login` |
| Registration | ✅ full (insecure) | `register.html` → `POST /auth/register` |
| Change password | ✅ full | `profile.html` → `PUT /auth/change-password` |
| Task CRUD | ✅ full | `tasks.html` |
| Task status via Kanban | ✅ full | `kanban.html` + SortableJS |
| Task comments | ✅ full | `task-detail.html` |
| File attachments | ⚠️ partial | works only from a specific CWD (BUG-06); download is unauthenticated |
| Assignee notification (in-app + e-mail) | ✅ full | `task.controller.js:27-75` |
| Deadline reminder cron | ⚠️ partial | misses "due today", non-idempotent, UTC bug (BUG-31) |
| Notification bell / dropdown | ✅ full | `layout.js` (generation A) |
| Notification bell (generation B) | ❌ broken | endpoint unmounted (BUG-10) |
| Activity log page | ✅ full | `activity.html` |
| Teams list + create | ⚠️ partial | no membership UI (BUG-15) |
| Team detail | ❌ missing | page + endpoint absent (BUG-11) |
| User management (admin dashboard) | ✅ full | `admin-dashboard.html` |
| User management (`users.html`) | ❌ broken | BUG-03 |
| Profile edit (name/e-mail/avatar) | ❌ missing | read-only from `localStorage` |
| Dashboard statistics | ⚠️ partial | client-side, role-dependent semantics (BUG-18) |
| Search / filter | ✅ full | client-side only, no server-side `LIMIT` |
| Pagination | ❌ missing | BUG-30 |
| Password reset | ❌ missing | no endpoint, no e-mail flow |
| Logout (server-side) | ❌ missing | `localStorage` clear only |
| Audit of admin actions | ❌ missing | SEC-17 |
| Health / readiness | ⚠️ superficial | always `ok` (BUG-19) |

**Totals:** 12 full · 5 partial · 7 missing/broken.

## 8. Objective 7 — Runtime analysis

### What was executed

| Check | Command | Result |
|---|---|---|
| Node runtime | `node -v` | `v24.14.0` ✅ |
| npm | `npm -v` | `11.16.0` ✅ |
| MySQL binary | `Get-Command mysql` | `C:\Program Files\MySQL\MySQL Server 8.0\bin\mysql.exe` ✅ |
| MySQL service | `Get-Service '*mysql*'` | `MySQL80 — Running` ✅ |
| **Server start** | `node server.js` (in `backend/`) | ❌ `Error: Cannot find module 'express'` |
| **DB login** | `mysql -u root` (no password) | ❌ `ERROR 1045 (28000): Access denied` |
| Manifest | file listing | ❌ no `package.json` exists |
| Style/shell class coverage | grep `style.css` for generation-B selectors | ❌ 0 of 11 selectors defined |
| Icon coverage | diff `ICONS` keys vs `icon('…')` usages | ✅ 34/34 used names defined |

### Conclusion

**Install → configure → start → connect: all four steps fail.**

1. **Install** — impossible. No manifest to install from.
2. **Configure** — impossible to do correctly. No `.env.example`, 5 scattered
   `dotenv.config()` calls, 9 undocumented variables
   (`PORT`, `DB_HOST`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, `JWT_SECRET`,
   `JWT_EXPIRES_IN`, `EMAIL_HOST`, `EMAIL_PORT`, `EMAIL_USER`, `EMAIL_PASS`,
   `EMAIL_FROM`, `APP_URL` — 13 actually).
3. **Start** — impossible (runtime-verified).
4. **Connect to MySQL** — cannot even be tested, because the process never gets
   far enough to open a pool; and the server that *would* open it cannot
   authenticate as `root` without a password.

### Explicit statement on "implemented ≠ working"

The following look complete in source but do not work at runtime:

| Looks complete | Reality |
|---|---|
| `backend/routes/notification.routes.js` + `notification.controller.js` | never mounted → 404 |
| `frontend/pages/users.html` | renders nothing, all mutations report false failure |
| `frontend/assets/css/kanban.css` | matches zero elements |
| `frontend/assets/css/admin.css` | matches zero elements |
| `create-task.html` status selector | value discarded server-side |
| `teams.html` team cards | navigate to a non-existent page |
| `tasks.html` assignee dropdown for `task_manager` | always empty |
| `POST /api/tasks` for `task_manager` | allowed, but unusable without assignees |
| `GET /api/health` | returns `ok` when MySQL is dead |

The converse is also worth stating: `README.md` is an **unmodified template**
("Specify your actual stack here", "Future Improvements: User authentication and
authorization"). It describes a project that does not exist and understates the
one that does.

---

## 9. Prioritised backlog handed to Phase 1

### P0 — blockers (must precede any feature work)

1. Create `package.json` with pinned dependencies, `start`/`dev`/`seed` scripts. (BUG-01)
2. Create `.env.example` + `.gitignore`; centralise config with validation. (SEC-18, BUG-08)
3. Seed an initial admin so the app is usable without exploiting SEC-01. (BUG-02)
4. Fix `POST /auth/register` to force `role: 'viewer'`. (SEC-01)

### P1 — security boundary

5. Resource-level authorisation middleware for every task sub-resource. (SEC-03, SEC-04)
6. Re-load the user in `verifyToken`; enforce `is_active`. (SEC-05, SEC-11)
7. Rewrite file validation (extension **and** magic bytes), opaque filenames, authenticated download. (SEC-02, SEC-09)
8. `express-rate-limit` + `helmet` + strict CORS. (SEC-08, SEC-15, SEC-16)

### P2 — architecture

9. Split into `config/ modules/ middleware/ database/ services/ jobs/ utils/ validators/ docs/`; one module per bounded context, each with `routes · controller · service · repository · validation`. (Objective 3)
10. Centralised error handling + standard response envelope + request ids. (SEC-12, BUG-25)
11. Move SQL into repositories; move e-mail/notification side effects into services. (Objective 3)
12. API versioning (`/api/v1`) with a backward-compatible legacy facade. (Objective 5)

### P3 — data layer (additive only)

13. `tags` + `task_tags` to resolve the 1NF violation.
14. `NOT NULL` on enum-like columns; 8 indexes; unique team name.
15. Defer the cascade-delete changes until a backup exists.

### P4 — frontend (not Phase 1)

16. Retire `users.html`, `sidebar.js`, `utils.js`, `kanban.css`, `admin.css`.
17. Escape all interpolations (SEC-06).
18. Build `team-detail.html` and team membership UI.
19. Add pagination and a stats endpoint; fix BUG-04 (expose an assignable-users list to `task_manager`).

---

*End of Phase 0 audit. No file in `backend/`, `frontend/`, `database/` or
`uploads/` was created, modified or deleted while producing this document.*
