# Testing Report

**Release:** TaskFlow Pro 3.0.0 (Phase 11 + follow-up hardening)

**Test date:** 2026-12-23

**Test host:** Windows (local workstation), Node.js **v24.14.0**, npm **11.16.0**

**Result:** `npm test` — **31 tests, 31 pass, 0 fail, 0 skipped**, duration
**~12.95 s**; `npm run check` exit 0; isolated fresh-database
migrate/seed/verify chain exit 0; `npm audit --omit=dev` reports
**0 vulnerabilities**.

> Scope note: this report records the checks actually run for this phase. It
> does not measure line/branch coverage (no coverage instrumentation is
> configured), and it distinguishes API/script/browser-smoke evidence from
> real-SMTP, live-provider and target-host checks that were not run.
> Deployment-specific acceptance still requires completing the checklist in
> [`DEPLOYMENT_GUIDE.md`](DEPLOYMENT_GUIDE.md) on the target host.

---

## 1. Test strategy and safety

| Aspect | Implementation |
|---|---|
| Runner | Node's built-in `node:test` + `node:assert/strict`, no extra test dependencies |
| App under test | Real `createApp()` Express app, real migrations `001`–`008`, real `001_reference_data.sql`, real SQLite (`node:sqlite`) |
| Isolation | Every test file bootstraps its own temp directory, temp SQLite DB, temp `UPLOAD_DIR`, test JWT secret and test-only users; bind only `127.0.0.1` ephemeral port; clean up in `after` |
| Real credentials | None. Tests never read/write production DB/uploads, never print secrets, never use `.env` credentials or real AI/SMTP accounts |
| External AI | Local OpenAI-compatible mock HTTP server on loopback with a random per-run key; verifies provider header/body handling, timeout, invalid JSON, safe errors, rollback and quota without real network |
| Rate limits | Dedicated test files calibrate low limits before config loads, because the limiter is built at app startup; auth limiter and global limiter tested separately |
| Upload limits | Integration uses normal limit; security suite sets 2048-byte max to test oversize quickly; spoofed types/traversal/missing-file behavior tested |
| Performance | Direct bulk seeding via prepared statements inside a transaction (10 projects, 600 tasks, 2,000 notifications, 1,000 time entries, dependencies), then real HTTP calls with generous local thresholds |
| Upgrade compatibility | Dedicated `tests/upgrades.test.js` uses the real upgraded `nodemailer` with a local JSON transport (no SMTP network) and the real `node-cron` scheduler with a stopped job handle |
| Browser smoke | `tests/ui-smoke.test.js` drives an installed Chromium-based browser (Chrome/Edge) through the Chrome DevTools Protocol with a throwaway profile and the real isolated app; no Playwright/Cypress dependency. Skipped only if no browser is found; override with `BROWSER_PATH`/`CHROME_PATH` |
| Operations | Deployment suite spawns real `scripts/check-env.js`, `scripts/backup-database.js`, `scripts/check-health.js` and real migration CLI against throwaway files/mock HTTP responses |

The shared harness is `tests/helpers/harness.js`. Each Node test worker process
creates its own database; sharing one process between tests never shares data
between files. The harness reserves its loopback port first and sets
`APP_URL=http://127.0.0.1:<port>` so browser same-origin `Origin` headers match
the default CORS policy exactly.

---

## 2. Executed test suites and recorded results

Command exactly as run:

```powershell
npm test
```

Package script:

```
node --disable-warning=ExperimentalWarning --test
  tests/unit.test.js tests/integration.test.js tests/security.test.js
  tests/security-rate-limit-auth.test.js tests/security-rate-limit-global.test.js
  tests/ai-external.test.js tests/performance.test.js tests/deployment.test.js
  tests/upgrades.test.js tests/ui-smoke.test.js
```

Recorded summary:

```
ℹ tests 31
ℹ suites 0
ℹ pass 31
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 12950.4078
```

### 2.1 Unit tests — `tests/unit.test.js` (6 tests)

| Test | What it verifies |
|---|---|
| Permission service | Six canonical roles, role catalogue/normalization (legacy `admin`/`task_manager`), wildcard and role permission resolution, escalation checks |
| Auth service | Registration is viewer-only; passwords hashed (not returned/stored plain); duplicate e-mail and invalid login checks |
| Project service | Creation rules, membership visibility, manager membership/escalation constraints |
| Task dependency validation | Self/duplicate/circular dependencies rejected; completion guard for open mandatory dependencies |
| Task approval logic | Self-approval refused; only nominated approver may decide |
| Workload calculations | Task estimate spreading, capacity hours, logged time and remaining utilization |

### 2.2 Integration tests — `tests/integration.test.js` (7 tests)

| Test | What it verifies |
|---|---|
| Auth flow | Registration hardening, login/profile, session listing/rotation, password change, logout and legacy `/api` login compatibility; reset-password page served with form but without echoing the raw token into HTML |
| Project/task workflow | Project creation/membership scope, task creation, assignment/member validation, status lifecycle, comments, attachment upload, notifications, subtasks |
| Approvals | Task approval and milestone approval/rejection, self-approval refusal, default approver chain |
| Time tracking | Timer/manual entries, weekly timesheet submit, approval lock, rejection/immutability behavior, workload API scope |
| Analytics/reporting/audit | Overview/project/team reports, CSV/Excel/PDF exports with content types, audit logs and hash-chain verification |
| Role acceptance | Organization manager governance/reporting/audit access; team leader delivery scope, forbidden project creation, forbidden export/audit/AI review |
| AI local workflow | `/ai/status` local mode + quota; task-plan generate pending; employee review 403; premature apply 409; accept then apply transactionally creates tasks/subtasks; reapply 409; priority accept/apply changes task; summary advisory apply 409; deadline risk separates deterministic rules and not-configured AI predictions; audit rows exclude prompts; audit chain verifies |

### 2.3 Security tests — `tests/security.test.js` (5 tests)

| Test | What it verifies |
|---|---|
| SQL injection | Injection payloads in login, search, filters and path params are neutralized with parameterized SQL; LIKE wildcards escaped so search is literal |
| XSS/headers/CORS | Payloads stay JSON data; Helmet security headers present; default CORS blocks foreign origin (`403 CORS_BLOCKED`) while the exact configured origin works |
| Broken access control/IDOR | Cross-project/task/time/analytics/AI access denied for employees/viewers/foreign PM; RBAC escalation refused; AI review/apply restricted |
| File upload validation | Spoofed MIME/extension rejected by magic bytes; oversize `413`; disallowed extension rejected; traversal filenames cannot escape storage; missing stored files 404 |
| Authentication token handling | Forged signature, expired token, wrong-role claim/injected role, deactivated-user token and revoked session rejected |

### 2.4 Rate-limit suites (1 test each, separate processes)

* `tests/security-rate-limit-auth.test.js`: after three failed credential
  attempts (test-configured auth limit), next attempt returns
  `429 RATE_LIMITED` with `Retry-After`, and provider/service is not called.
* `tests/security-rate-limit-global.test.js`: after the test-configured global
  request budget is exhausted, requests are rejected with `429 RATE_LIMITED`
  / `Retry-After`.

### 2.5 External-AI integration — `tests/ai-external.test.js` (1 test)

Runs against a local mock OpenAI-compatible provider:

* `AI_ENABLED=true`, external mode label `source: external_ai` and API-key
  handling in the `Authorization` header only.
* Provider output bounded and validated; invalid JSON/malformed response maps
  to safe `AI_INVALID_RESPONSE` and stores no recommendation row.
* Provider HTTP error/timeout map to safe `AI_PROVIDER_ERROR`/
  `AI_PROVIDER_TIMEOUT`; timeout test uses the minimum allowed config timeout
  (1000 ms) against a delayed mock.
* Daily quota counted per requester/UTC day before provider calls; over-limit
  returns `429 AI_DAILY_LIMIT_REACHED` and mock provider call count does not
  increase. Other requesters have separate quota.
* Forced DB trigger failure during task-plan apply rolls back all task/subtask/
  dependency writes; recommendation remains `accepted`; retry after removing
  the forced trigger succeeds.
* Stored recommendation rows and test logs contain no API key value (tests
  assert key/prompt not persisted/leaked).

### 2.6 Performance tests — `tests/performance.test.js` (4 tests)

Fixture: 10 projects, 600 tasks (mixed statuses/priorities/due dates),
dependencies, 2,000 notifications and 1,000 time entries seeded into the
isolated real SQLite DB. Thresholds are local-machine guards against N+1/full
scans/blocking work, not hardware benchmarks.

| Area | Checks / measured budget | Result |
|---|---|---|
| Task listing/search/project list/indexes | 8/6/6 iterations; average < 250 ms each incl. HTTP; max task list < 1000 ms; index existence asserted (`idx_tasks_due_date`, `idx_tasks_project_status`, `idx_notif_user_read`, `idx_time_entries_user_date`) | Pass |
| Dashboard/analytics/reports | Overview 6 iterations average < 500 ms, max < 2000 ms; projects < 500 ms; project report < 500 ms; CSV export < 750 ms | Pass |
| Notifications/workload scale | Unread count >= 1000; 50-item page average < 250 ms; mark-all-read < 1500 ms total then unread 0; workload average < 500 ms + employee scope | Pass |
| Concurrency/audit integrity | 24 concurrent mixed reads all 200 and < 5000 ms total; 20 concurrent task creations all 201/unique ids/count increased and < 8000 ms total; audit verify `valid: true` over >20 rows in < 2000 ms | Pass |

Measured test-case durations in the final run: listing ~1.17 s, analytics
~0.34 s, notifications/workload ~1.05 s, concurrency ~1.30 s (includes fixture
warm-up/iterations).

### 2.7 Deployment operations — `tests/deployment.test.js` (3 tests)

| Test | What it verifies |
|---|---|
| Production environment validation | `scripts/check-env.js` accepts valid production env and never prints JWT secret; rejects HTTP `APP_URL`, placeholder `JWT_SECRET`, wildcard `CORS_ORIGINS`, non-HTTPS CORS origin, remote HTTP AI endpoint; error output never echoes secret values; `.env.production.example` contains required safe defaults/placeholders |
| Online SQLite backup | Fresh migration file with an open writer in WAL mode and uncheckpointed row; `backup-database.js` creates `.partial`, verifies `PRAGMA integrity_check` = `ok`, atomically renames; snapshot includes committed WAL row and excludes later row; retention keeps newest 2 and removes older snapshots; no leftover partials; missing DB exits 1 with clear error |
| Health monitor | Mock healthy liveness/readiness returns exit 0 with JSON report; degraded `503` readiness returns exit 1, liveness true, readiness false, missing tables reported; closed loopback port returns exit 1 with safe network error; script exits cleanly on Windows (no libuv close assertion) |

### 2.8 Upgrade compatibility — `tests/upgrades.test.js` (2 tests)

| Test | What it verifies |
|---|---|
| `nodemailer` v11 mail building | Real upgraded `nodemailer.createTransport({ jsonTransport: true })` through the email service's transport injection; password-reset message points to `/pages/reset-password.html?token=...`, includes plain-text fallback, and escapes HTML from the recipient name; no SMTP/network call |
| `node-cron` v4 scheduler | Real upgraded `node-cron` validates cron expressions, schedules the configured deadline-reminder job with timezone options, returns a task handle and stops cleanly through `jobs.stop()` |

### 2.9 Browser UI smoke — `tests/ui-smoke.test.js` (1 test)

Executed against installed Chrome via CDP on the isolated app; the test case
takes ~3.6 s in the final full run (~5 s in the standalone check), and the
standalone process ~14.3 s including browser startup/shutdown. Checked:

* Login page loads, **Forgot password?** opens the form, submitting a known
  account shows the generic confirmation and returns to the visible sign-in
  form.
* Real UI sign-in as project manager stores the session token and redirects to
  `/pages/admin-dashboard.html`; the dashboard fetches authenticated API data
  and renders a seeded task title.
* Reset-password page loads with a real one-time token hash seeded in SQLite;
  the raw token is not rendered in page text; mismatched passwords show the
  client validation error; a valid reset shows the success panel and clears
  the local session token.
* Real UI sign-in as the employee with the new password reaches the dashboard
  and stores a fresh session token.
* No uncaught browser runtime/JavaScript errors were recorded during the flow.

---

## 3. Additional verification commands

| Command | Result (2026-12-23) |
|---|---|
| `npm run check` | Exit 0 — syntax checks `backend/server.js`, `scripts/backup-database.js`, `scripts/check-health.js`, `scripts/check-env.js`; `require('./backend/app')` loads without binding a port |
| `npm test` | Exit 0 — **31 pass, 0 fail, 0 skipped** |
| `npm run test:deployment` | Exit 0 — 5 pass (3 deployment + 2 upgrade compatibility) |
| `npm run test:ui` | Exit 0 — 1 browser smoke pass (Chrome headless via CDP) |
| `npm audit --omit=dev` / `--json` | Exit 0 — `found 0 vulnerabilities`; metadata: 0 info, 0 low, 0 moderate, 0 high, 0 critical |
| `npm ls zod nodemailer node-cron uuid` | `zod@4.6.7`, `nodemailer@11.1.0`, `node-cron@4.6.0`; vulnerable `uuid@8.3.2` tree removed |
| Isolated `db:migrate` on temp `DB_FILE` | Exit 0 — fresh DB: `applied 8 new migration(s) of 8`; re-run idempotent (`applied 0`) (baseline verification; no schema/migration changes in follow-up) |
| Isolated `db:seed:reference` | Exit 0 — `roles 6`, `permissions 53`, `grants 194` |
| Isolated `db:seed` with test-only admin env | Exit 0 — `Administrator created` using temporary test credentials; not against project `.env` DB |
| Isolated `db:seed:demo` with test-only demo password | Exit 0 — `Demo data created`; production guard not bypassed |
| Isolated `db:verify` | Exit 0 — schema tables/indexes/views/triggers/FKs/RBAC counts (`permissions 53`, `grants 194`), `integrity check ok`, `Verification complete — no problems found` |
| `npm install zod@^4.6.7 nodemailer@^11.1.0 node-cron@^4.6.0` | Exit 0 — direct major upgrades; `npm audit` 0; full suite and targeted compatibility/browser tests rerun after upgrade |

Fresh schema snapshot from the verification runs contains 30 tables including
`schema_migrations`, 5 views and the 20 named business/audit triggers plus
indexes.

---

## 4. Defects found and fixed

| # | Defect / risk found by testing | Fix | Regression evidence |
|---|---|---|---|
| 1 | **Open CORS by default:** with empty `CORS_ORIGINS`, CORS helper allowed every origin instead of limiting to the configured app origin | `backend/app.js`: empty list → same-origin `APP_URL` only; explicit list used otherwise; foreign origins rejected `403 CORS_BLOCKED` | `tests/security.test.js` XSS/headers/CORS test |
| 2 | **Missing uploads fell through to SPA:** GET for a missing `/uploads/*` file fell through static/frontend fallback and returned HTTP 200 HTML index instead of 404, masking broken attachments | `backend/app.js`: `/uploads` 404 guard mounted before static SPA/HTML fallback | Security upload test (missing path 404) |
| 3 | **Weak production config acceptance:** production mode accepted HTTP `APP_URL`, placeholder-like JWT secrets, wildcard/HTTP CORS origins and HTTP remote AI provider URL | `backend/config/index.js`: production guards added; `scripts/check-env.js` no-secret preflight; tests cover each rejection and non-echo of secrets | `tests/deployment.test.js` production env test + all suites boot under valid config |
| 4 | **Health CLI Windows crash after fetch:** immediate `process.exit()` after fetch triggered libuv `UV_HANDLE_CLOSING` assertion despite correct JSON output | `scripts/check-health.js`: set `process.exitCode` and return normally | `tests/deployment.test.js` health monitor test (exit 0/1 cleanly) |
| 5 | **Dependency advisories (initial):** initial audit reported 8 findings (ws/engine.io/socket.io chain, semver, direct nodemailer/zod, node-cron/uuid) | Safe in-range transitive updates via `npm update` reduced the count to 4 | Full `npm test` rerun: 28/28 pass at that stage; `npm audit` reduced to 4 |
| 6 | **Missing reset-password page:** forgot-password emails linked to `/pages/reset-password.html`, which did not exist (would return the SPA login page) | Added `frontend/pages/reset-password.html` with token handling, password confirmation, client/server validation errors, success state and session clearing; server HTML does not echo the token | Integration page-serving assertion + browser smoke reset flow |
| 7 | **Forgot-password success hid the sign-in form:** confirmation appeared in the card with no visible way back to sign in (the back link was inside the hidden forgot form) | `frontend/index.html`: after successful request, show the sign-in form alongside the generic confirmation | Browser smoke forgot-password step |
| 8 | **Test harness CORS origin mismatch:** harness set `APP_URL=http://127.0.0.1` without the ephemeral port, so real-browser same-origin requests sent `Origin: http://127.0.0.1:<port>` and received `403 CORS_BLOCKED` | `tests/helpers/harness.js`: reserve the loopback listener first, derive exact `origin`, set `APP_URL=origin`; `tests/security.test.js` asserts exact origin | Browser smoke passes; security CORS test passes |
| 9 | **Remaining dependency advisories (4):** nodemailer 6.10.1 high, zod 3.25.76 high, node-cron 3.0.3 moderate, transitive uuid 8.3.2 moderate | Upgraded to `nodemailer@11.1.0`, `zod@4.6.7`, `node-cron@4.6.0` (uuid removed); verified existing validation, mail templates and scheduler APIs | `npm audit --omit=dev` 0; `tests/upgrades.test.js`; full 31-test suite |

No Phase 0–10 working feature was removed or regressed by these fixes; the full
suite and isolated seed/verify commands pass after the changes.

---

## 5. Known issues, advisories and limitations

### 5.1 Dependency advisory status

`npm audit --omit=dev --json` reports **0 vulnerabilities** as of 2026-12-23
after the direct major upgrades:

| Package | Previous | Current | Resolution |
|---|---|---|---|
| `nodemailer` | 6.10.1 | 11.1.0 | Upgraded; JSON-transport mail-building regression test passes |
| `zod` | 3.25.76 | 4.6.7 | Upgraded; all request-validation suites pass |
| `node-cron` | 3.0.3 | 4.6.0 | Upgraded; scheduler regression test passes |
| `uuid` | 8.3.2 (transitive) | removed from tree | Removed with `node-cron` upgrade |

`npm audit fix --force` was not used. This clears known advisories at test time;
new advisories can appear after the report date, so production owners should
continue monitoring dependencies and rerun `npm audit --omit=dev` and the test
suite after upgrades.

### 5.2 Functional / integration limitations

* **Real SMTP is untested end-to-end.** Email is disabled by default. The
  reset-email template, escaping, nodemailer v11 transport handling and the
  reset-password page flow are covered with a local JSON transport and seeded
  token, but no real SMTP server delivery/verification was performed. Do not
  assume mail delivery until staging SMTP verification passes.
* **Real external AI provider is untested.** External mode is verified against
  a local OpenAI-compatible mock (headers, timeout, errors, schema validation,
  quota, rollback, redaction). A live vendor endpoint, model behavior/quality,
  rate limits and billing were not called. Keep `AI_ENABLED=false` or pilot
  with a controlled provider key/quota and review pending recommendations.
* **Browser smoke is deliberately narrow and optional on hosts without a
  browser.** It covers login, forgot-password UI, dashboard fetch/render and
  the reset-password page with a one-time token. It does not exercise every
  page, modal, Kanban drag/drop, downloads, admin/user management forms or
  realtime notifications. If no Chromium-based browser is installed, that test
  is skipped; set `BROWSER_PATH`/`CHROME_PATH` in CI/staging to include it.
* **Real-time/WebSocket and reverse-proxy upgrade behavior** is implemented
  and compatibility routes exist, but end-to-end Socket.IO browser behavior
  through the example Nginx configuration was not tested in this suite.
* **Production templates are not executed by tests.** `deploy/*.service`,
  `deploy/*.timer` and `deploy/nginx-taskflow.conf` are examples that require
  site-specific paths/domain/certificates; systemd/nginx config syntax and
  Linux host behavior must be validated on the target host. The Node scripts
  they call are tested on Windows.
* **SQLite single-host scope.** SQLite WAL supports one writer host; there is
  no PostgreSQL/MySQL adapter, clustering, read replicas or point-in-time
  recovery in this release. The busy timeout/backup script mitigate normal
  single-host operation only. Backup snapshots exclude uploads; off-host
  replication and full restore drills are operator procedures, not automated
  tests.
* **Coverage percentage not measured; mutation/fuzz testing not performed.**
  Tests target critical flows, authorization boundaries, common OWASP-style
  injection/XSS/IDOR/upload/token cases, rate limits, performance scaling,
  operations scripts, upgrade compatibility and a core browser smoke flow,
  not exhaustive protocol conformance.
* **Excel/PDF fidelity.** Excel export is HTML-table-compatible `.xls`, PDF is
  minimal tabular output; complex formatting/charts are not expected. Browser
  font rendering for PDF may vary by installed fonts.
* **CSP inline-script exception.** Helmet CSP still allows inline scripts for
  existing frontend pages. This is a known hardening gap until pages are moved
  to external/nonced scripts.
* **Audit/log redaction scope.** API keys, JWT secrets and passwords are not
  logged/audited/returned; prompts/raw provider responses are not stored in
  audit. In non-production, error logs can include stack traces by design
  (`LOG_PRETTY`/development logger); production omits stack traces.

---

## 6. Final acceptance matrix

| Role / workflow | Acceptance evidence | Status |
|---|---|---|
| Public / auth | Unit auth; integration auth flow; security token cases; auth rate limit; production env checks; browser login/forgot/reset smoke | Pass |
| System administrator | Seeded admin login; audit logs/verify; analytics exports; user/project governance flows in integration/security/performance | Pass (API/DB) |
| Organization manager | Integration role acceptance: users read, overview, CSV export, audit logs 200; project approval chain evaluated | Pass |
| Project manager | Integration project/task/approval/time/AI flows; external AI mock; performance task writes; browser dashboard fetch/render | Pass |
| Team leader | Role acceptance: member project read, task create/status update; create project/audit/export/AI review denied 403 | Pass |
| Employee | Task assignment/status/comments/upload, notifications, timesheet create/submit, workload own scope, AI review denied; browser login after reset | Pass |
| Viewer | Public registration yields viewer; read-only/IDOR/RBAC denial tests; viewer login in security fixtures | Pass |
| Projects/milestones | Create/membership/scope, milestone approval/rejection, self-approval refusal | Pass |
| Tasks/subtasks/dependencies/templates | Lifecycle transitions, blocked dependency completion, cycles/waiver, subtask/approval, template paths in integration/unit | Pass |
| Time/timesheets/workload | Timer/entry, submit/approve lock, rejected correction, workload/perf seeded scale | Pass |
| Notifications/realtime delivery hooks | Notification CRUD/read-all/unread, dedupe, pagination scale; Socket.IO server mounted (browser transport untested) | Pass with noted gap |
| Analytics/reports/audit | JSON reports, CSV/Excel/PDF, scoped exports, hash chain verifies after writes | Pass |
| AI local + external mock | Pending/review/apply transaction/rollback, labels, quota, failure safety, no key/prompt leakage | Pass with live-provider untested |
| Production config/backup/health | Env validation, online WAL backup integrity/retention, health monitor healthy/degraded/unreachable | Pass |
| Upgrade compatibility | nodemailer v11 JSON transport mail building; node-cron v4 validate/schedule/stop; zod v4 request validation via full suite | Pass |
| Browser smoke (core auth pages) | Real Chrome headless via CDP: forgot-password UI, login, dashboard fetch, reset page token flow and new-password sign-in; no JS exceptions | Pass (narrow scope; no browser => skipped) |
| Deployment host/HTTPS | Templates provided; target-host checklist/drill required | Not executed here |

### Final disposition

All implemented automated checks pass, including the dependency major-upgrade
regression tests and the core real-browser smoke flow, and the defects found
during testing were fixed with regression coverage. The release has **0 known
`npm audit --omit=dev` advisories** at the report date and is suitable for
controlled staging/deployment following
[`DEPLOYMENT_GUIDE.md`](DEPLOYMENT_GUIDE.md), subject to staging validation of
real SMTP/live AI and host-specific deployment acceptance. Re-run `npm test`
after any dependency upgrade or environment change and attach the new results
to the release record.
