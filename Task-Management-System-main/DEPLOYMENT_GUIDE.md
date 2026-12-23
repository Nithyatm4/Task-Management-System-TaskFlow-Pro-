# Deployment Guide

This guide deploys TaskFlow Pro 3.0 as a **single-host production service**:
one Node.js/Express process serves the API, frontend and Socket.IO; one SQLite
database file holds all data; Nginx terminates TLS; systemd supervises the
process, runs scheduled database backups and probes health. Templates are in
[`deploy/`](deploy/).

> Architecture: [`ARCHITECTURE.md`](ARCHITECTURE.md) · Schema/backups:
> [`DATABASE_DOCUMENTATION.md`](DATABASE_DOCUMENTATION.md) · Tests:
> [`TESTING_REPORT.md`](TESTING_REPORT.md)

---

## 1. What is production-ready, and what stays your responsibility

Implemented in the application:

* fail-fast configuration validation with production-specific guards
  (`npm run env:check`)
* versioned SQLite migrations, RBAC/audit triggers, reference/admin seeds
* JWT + server-side session revocation, RBAC, resource-level policies,
  rate limiting, Helmet headers, same-origin CORS by default, explicit CORS
  allow-list
* upload extension/magic-byte/size validation and non-executable delivery
* structured single-line JSON logs (no request bodies, passwords, JWT secrets
  or API keys)
* liveness/readiness endpoints, online `VACUUM INTO` backup script with
  integrity check and retention, health-check script
* systemd, Nginx, backup timer and health timer templates

Your hosting responsibilities:

* provision the host, service account, local disk, firewall and DNS
* obtain/manage TLS certificates and keep the reverse proxy patched
* keep `.env`/the environment file secret (`chmod 600`, root-owned) and rotate
  any exposed credential
* copy backups off-host and **test restores**; back up `UPLOAD_DIR` separately
  from the database
* monitor disk, service health, certificates, backup freshness and alerts
* run one TaskFlow Pro instance per SQLite database (see limitations)

Do not treat this guide as a substitute for applying your organization's
security baseline. The recorded test results and known limitations are in
[`TESTING_REPORT.md`](TESTING_REPORT.md).

---

## 2. Reference topology

```mermaid
flowchart TB
    I[Internet] -->|80 redirect, 443 HTTPS| N[Nginx TLS reverse proxy]
    N -->|127.0.0.1:5000| A[systemd: taskflow.service<br/>Node 24, NODE_ENV=production]
    A --> D[(/var/lib/taskflow/taskflow.sqlite<br/>WAL: -wal / -shm)]
    A --> U[(/var/lib/taskflow/uploads)]
    A --> J[journald JSON logs]
    T1[taskflow-backup.timer] --> B[backup-database.js<br/>VACUUM INTO + verify + retain]
    B --> D
    B --> BK[(/var/backups/taskflow)]
    T2[taskflow-health.timer] --> H[check-health.js<br/>liveness + readiness]
    H --> N
    BK -. replicate / copy .-> O[Off-host backup storage]
```

* SQLite WAL files (`-wal`, `-shm`) live beside the DB and must share its local
  filesystem. Do not place the DB on SMB/NFS or an eventually-consistent
  volume.
* Only Nginx should be reachable publicly. The app listens on `PORT` (default
  5000) on all interfaces; **firewall port 5000** to the host/proxy only. Do
  not expose Node directly to the internet.
* `trust proxy` is fixed to `1`. Put exactly one reverse proxy in front of the
  app and have it overwrite `X-Forwarded-For`/`X-Forwarded-Proto` as shown in
  `deploy/nginx-taskflow.conf`.
* Ubuntu/Debian paths are used for examples. Adapt paths for RHEL/Windows.

---

## 3. Prepare the host and service account

Install Node.js **22.13+** (24 LTS recommended; this release was tested on
v24.14.0), Nginx and systemd tooling. Example on Debian/Ubuntu:

```bash
sudo apt-get update
sudo apt-get install -y nginx ca-certificates curl tar
# Install Node.js 22.13+ from your approved distribution (NodeSource,
# distro packages, or a pinned tarball). Verify:
node --version   # >= v22.13.0
```

Create the service account and directories:

```bash
sudo useradd --system --home /var/lib/taskflow --shell /usr/sbin/nologin taskflow
sudo install -d -o taskflow -g taskflow -m 0750 /var/lib/taskflow /var/lib/taskflow/uploads
sudo install -d -o taskflow -g taskflow -m 0700 /var/backups/taskflow
sudo install -d -o root -g taskflow -m 0750 /etc/taskflow
```

Deploy the code to `/opt/taskflow` (owned by root, read-only to `taskflow`),
install production dependencies only and run checks:

```bash
cd /opt/taskflow
npm ci --omit=dev
# scripts/tests need dev tooling only where applicable; runtime deps above are enough
```

Keep the directory read-only to the service account (`root:root`, files 0644,
directories 0755) so a compromised process cannot modify application code.
Write access is limited to `/var/lib/taskflow` via the unit's
`ReadWritePaths`.

---

## 4. Production environment file

Start from `.env.production.example` and place it at
`/etc/taskflow/taskflow.env`, root-owned `0600`. Systemd reads
`EnvironmentFile` as root before dropping privileges to `taskflow`.

```bash
sudo install -o root -g root -m 0600 .env.production.example /etc/taskflow/taskflow.env
sudo editor /etc/taskflow/taskflow.env
```

Required/important values:

| Variable | Production guidance |
|---|---|
| `NODE_ENV` | `production` |
| `PORT` | Keep `5000` for the local proxy target (firewalled), or another unused local port; update Nginx/health check accordingly |
| `APP_URL` | Public HTTPS origin, e.g. `https://tasks.example.com` — **must be `https://`** |
| `DB_FILE` | Absolute path, e.g. `/var/lib/taskflow/taskflow.sqlite` |
| `UPLOAD_DIR` | Absolute path, e.g. `/var/lib/taskflow/uploads` |
| `JWT_SECRET` | Unique random value ≥ 32 chars (use 64+ hex chars). Placeholder values are rejected; **never reuse** dev/test secrets |
| `JWT_EXPIRES_IN` | e.g. `2h`; shorter reduces token exposure |
| `CORS_ORIGINS` | Leave empty for same-origin frontend/API. If another browser origin must call the API, list explicit `https://` origins, never `*` |
| `UPLOAD_MAX_FILE_SIZE_BYTES` | Default `10485760` (10 MiB); keep Nginx `client_max_body_size` slightly above it |
| `RATE_LIMIT_*`, `AUTH_RATE_LIMIT_*` | Tune to traffic; defaults 300 global / 10 auth per 15 min per client IP |
| `LOG_LEVEL` / `LOG_PRETTY` | `info` / `false` for JSON log shipping; no stack traces in production error logs |
| `EMAIL_ENABLED` | Keep `false` until SMTP is configured and tested; then set host/port/user/password/from and `EMAIL_SECURE` appropriately |
| `AI_ENABLED` | Keep `false` for deterministic local assistant, or configure provider URL/key/model; remote provider URL must be `https://` in production (loopback sidecar may be HTTP) |
| `JOBS_ENABLED` | `true` for deadline reminder cron; set `DEADLINE_CRON` and `TIMEZONE` (UTC recommended) |
| `BACKUP_DIR`, `BACKUP_KEEP` | e.g. `/var/backups/taskflow`, 14–30 snapshots depending on off-host replication |
| `SEED_ADMIN_*`, `SEED_DEMO_*` | Only needed during initial seeding; remove password values from the runtime env file after seeding. Never enable demo data in production |

Generate a JWT secret locally, for example:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

Validate before every start/restart:

```bash
sudo -u taskflow env $(sudo cat /etc/taskflow/taskflow.env | xargs) \
  node --disable-warning=ExperimentalWarning /opt/taskflow/scripts/check-env.js
```

If using systemd, the unit's `ExecStartPre` runs `scripts/check-env.js` and
prevents startup with invalid configuration. `check-env` prints only
non-secret facts (mode, URL, paths, feature flags). The validator rejects
non-HTTPS `APP_URL`, placeholder `JWT_SECRET`, wildcard/non-HTTPS CORS origins
and insecure remote AI endpoints in production.

> Sharing an environment file between tools can expose values via `ps`/shell
> history if you use `env $(cat ...)`. Prefer `sudo systemctl start taskflow`
> with `ExecStartPre`; for one-off CLI commands use `sudo systemd-run` or a
> root-only helper that does not echo the file.

---

## 5. First-time database initialisation

Run once with the production env loaded, **before** enabling public traffic.
Use a strong temporary admin password; sign in and change it immediately
afterwards.

```bash
cd /opt/taskflow
sudo systemd-run --uid=taskflow --gid=taskflow --wait --pipe \
  --property=EnvironmentFile=/etc/taskflow/taskflow.env \
  /usr/bin/node --disable-warning=ExperimentalWarning backend/database/migrate.js
# Repeat the same pattern for reference seed, admin seed, verify:
#   backend/database/seed-reference.js
#   backend/database/seed.js
#   backend/database/verify.js
```

Expected: `applied 8 new migration(s) of 8`, reference seed (`roles 6`,
`permissions 53`, `grants 194`), one administrator created, and
`Verification complete — no problems found` on a fresh database (30 tables,
5 views). Do **not** run the demo seed in production. After seeding, remove
`SEED_ADMIN_PASSWORD`/`SEED_DEMO_PASSWORD` from the runtime env file and
restart the service.

Verify the DB file and uploads directory are owned by `taskflow:taskflow` with
restricted permissions (`0600` DB, `0750` dirs/most files as appropriate).
SQLite needs write access to the DB file **and its directory** for WAL/SHM.

---

## 6. Install systemd units

Copy and adjust the templates from `deploy/`:

```bash
sudo cp deploy/taskflow.service /etc/systemd/system/taskflow.service
# optional scheduled backup + health units:
sudo cp deploy/taskflow-backup.service deploy/taskflow-backup.timer /etc/systemd/system/
sudo cp deploy/taskflow-health.service deploy/taskflow-health.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now taskflow.service
sudo systemctl enable --now taskflow-backup.timer taskflow-health.timer
```

If your Node binary is not `/usr/bin/node`, update `ExecStart` and
`ExecStartPre`. The unit runs as `taskflow`, uses
`EnvironmentFile=/etc/taskflow/taskflow.env`, restarts on failure, logs to
journald and has `ProtectSystem=strict` with only `/var/lib/taskflow` writable.
The backup timer runs daily at 02:15 with randomization; the health timer runs
every two minutes. Check:

```bash
systemctl status taskflow.service
journalctl -u taskflow.service -n 100 --no-pager
systemctl list-timers 'taskflow-*'
```

The backup service reads `DB_FILE`, `BACKUP_DIR`, `BACKUP_KEEP` from the
environment file and runs as `taskflow`; `/var/backups/taskflow` must be
writable by that user. If your backup destination is on another path, update
permissions and `ReadWritePaths`/unit settings accordingly.

---

## 7. HTTPS reverse proxy

Use `deploy/nginx-taskflow.conf`. Replace `tasks.example.com` and certificate
paths, copy to `/etc/nginx/sites-available/taskflow.conf`, enable it, test and
reload:

```bash
sudo ln -s /etc/nginx/sites-available/taskflow.conf /etc/nginx/sites-enabled/taskflow.conf
sudo nginx -t
sudo systemctl reload nginx
```

The template provides:

* HTTP → HTTPS permanent redirect (with ACME challenge path preserved)
* TLS 1.2/1.3, HSTS, `server_tokens off`, Nginx access/error logs
* WebSocket upgrade for Socket.IO
* `X-Real-IP`, `X-Forwarded-For`, `X-Forwarded-Proto` for audit/rate limiting
* `client_max_body_size 12m` (just above default 10 MiB app limit)
* only same-origin static/API paths proxied; uploads are served by Node with
  attachment/nosniff headers

Obtain certificates using your organization's ACME client (for example
Certbot: `sudo certbot --nginx -d tasks.example.com` or `certbot certonly`
with a webroot), ensure renewal reloads Nginx, and verify with
`curl -I https://tasks.example.com`. Do not disable TLS verification or expose
port 5000. HSTS commits browsers to HTTPS, so enable only when all intended
hostnames/subdomains are HTTPS-ready.

### Security headers and CSP limitation

Helmet sets baseline headers (nosniff, frame protections, referrer policy,
etc.). The current CSP allows inline scripts/styles because the shipped
frontend pages contain inline script blocks; moving to external scripts/nonces
is a planned hardening item (see `TESTING_REPORT.md`). Do not add permissive
CORS `*` to work around a misconfigured origin; list explicit origins or keep
the frontend same-origin.

### Uploads and storage security

* Keep `UPLOAD_DIR` outside `/opt/taskflow/frontend` and never serve it from
  Nginx directly. The app writes UUID-based names and serves them with
  `Content-Disposition: attachment` and `X-Content-Type-Options: nosniff`.
* The app validates extension allow-list, magic bytes and configured max size
  before writing. Nginx's body limit is a second guard.
* Treat uploaded content as untrusted: no server-side execution, no inline
  rendering, no antivirus scanning built in. Add external malware scanning or
  download sandboxing if your policy requires it.
* Back up `UPLOAD_DIR` with restricted permissions. Old attached files may
  remain if a task is deleted depending on the delete policy; orphan cleanup
  is an operational task, not automatic database garbage collection.

### Optional TLS with another proxy

If you terminate TLS with Caddy, traefik, IIS/ARR or a cloud load balancer,
preserve the same guarantees: HTTPS-only public endpoint with redirect,
WebSocket upgrade, single trusted proxy forwarding client IP/proto, body limit
above upload max, HSTS, no direct app exposure. Set `APP_URL` accordingly.
`trust proxy = 1` means adding a second proxy hop without updating the app
would break client IP trust; keep one hop.

---

## 8. Logging and monitoring

### Logging

In production the app emits one JSON object per line to stdout/stderr:

```json
{"ts":"…","level":"info","msg":"http.request","requestId":"…","method":"GET","path":"/api/v1/tasks","status":200,"durationMs":4.2,"userId":3,"ip":"…"}
```

* Ship journald (`journalctl -u taskflow -o cat`) or Docker logs to your log
  platform; keep Nginx access/error logs as well for proxy/TLS issues.
* Logs include request id, path, status, duration, safe error codes and
  `userId`. They deliberately do **not** log request bodies, passwords, JWTs,
  AI prompts/provider responses or environment secrets. Avoid enabling debug
  logging with sensitive payloads; production default is `info`.
* Do not put `.env` contents in deployment logs/CI output. `check-env` only
  prints safe configuration facts.
* Configure journald retention and disk limits; logs are on the same host as
  SQLite, so a full disk can corrupt/stop the database. Monitor free space.

### Health probes

| Endpoint | Meaning | Expected |
|---|---|---|
| `GET /api/v1/health` | Liveness, no DB access | `200 {"status":"ok","time":"…"}` |
| `GET /api/v1/health/ready` | Reads SQLite, checks required tables/version | `200` when healthy; `503` with `database.missingTables` when degraded |

`npm run health:check` / `scripts/check-health.js` calls both and exits 0 only
when both succeed. It accepts `--url`, `--timeout`, `--json`; by default uses
`HEALTH_URL`, `APP_URL`, or `http://127.0.0.1:$PORT`. Use it for:

* systemd timer (`deploy/taskflow-health.timer`) with `OnFailure=` alerting
* external uptime monitors against `https://tasks.example.com/api/v1/health/ready`
* load-balancer/container readiness checks (single instance expected for
  SQLite)

The unauthenticated health endpoints expose only liveness/status and DB
version/latency/table counts/missing table names. If your policy forbids that
without auth, restrict the health location at the proxy to monitoring source
IPs while keeping a localhost check for systemd.

Additional alerts to configure: service restarts (`systemctl`), 5xx rate and
`ERROR`/`FATAL` log volume, `429` spikes, disk/inode usage, WAL growth, backup
timer failures, age of newest backup, TLS certificate expiry. The app does
not include a Prometheus `/metrics` exporter; use log/health monitoring and
host exporters (not a blocker for single-host deployment).

---

## 9. Backup and restore

### Database backup

The online backup script is tested in `tests/deployment.test.js`:

```bash
npm run backup
# or:
node --disable-warning=ExperimentalWarning scripts/backup-database.js \
  --db /var/lib/taskflow/taskflow.sqlite \
  --out /var/backups/taskflow --keep 14
```

It uses `VACUUM INTO` while the service stays online, verifies
`PRAGMA integrity_check` on the read-only snapshot, atomically renames
`taskflow-<UTC>.sqlite`, and prunes beyond `BACKUP_KEEP`. Never rely on a raw
`cp` of only the `.sqlite` file while WAL writes are active.

### Uploads backup

Database snapshots do not contain uploaded files. Archive `UPLOAD_DIR` on a
schedule and retain alongside DB snapshots, for example:

```bash
sudo -u taskflow nice tar -C /var/lib/taskflow -czf \
  "/var/backups/taskflow/uploads-$(date -u +%Y%m%dT%H%M%SZ).tgz" uploads
```

Apply the same retention and off-host copy policy. Database and uploads
backups are separate; a restore may need both, and orphan DB attachment rows
pointing to missing files are possible if one backup is older.

### Off-host copies and restore drill

1. Replicate `/var/backups/taskflow` to encrypted off-host storage (e.g. cloud
   object storage with lifecycle/immutability or a second host) so host loss
   or ransomware does not destroy all snapshots.
2. Periodically restore the newest DB snapshot and an uploads archive into a
   temporary directory and run `npm run db:verify` against the restored copy
   (`DB_FILE=/tmp/restore/taskflow.sqlite npm run db:verify`). Confirm login
   and a sample task/attachment on a staging instance.
3. To restore production:
   ```bash
   sudo systemctl stop taskflow.service
   sudo install -o taskflow -g taskflow -m 0600 \
     /var/backups/taskflow/taskflow-YYYYMMDDTHHMMSSmmmZ.sqlite \
     /var/lib/taskflow/taskflow.sqlite
   sudo rm -f /var/lib/taskflow/taskflow.sqlite-wal /var/lib/taskflow/taskflow.sqlite-shm
   # restore uploads archive to /var/lib/taskflow/uploads if needed
   cd /opt/taskflow && sudo systemd-run --uid=taskflow --gid=taskflow --wait --pipe \
     --property=EnvironmentFile=/etc/taskflow/taskflow.env \
     /usr/bin/node --disable-warning=ExperimentalWarning backend/database/verify.js
   sudo systemctl start taskflow.service
   npm run health:check
   ```
4. Verify sign-in, project/task read, recent audit chain (`GET /api/v1/audit/verify`)
   and an attachment download, then inform users of any data between snapshot
   time and failure.

Retention: keep enough local snapshots for quick rollback (default 14 days if
daily) and longer off-host retention per policy. Monitor that backups continue
to run after upgrades.

---

## 10. Upgrades, rollback and maintenance

1. Read release notes and `TESTING_REPORT.md`; back up DB **and** uploads and
   copy off-host before upgrading.
2. Put the service in maintenance if schema changes are not backward
   compatible (`sudo systemctl stop taskflow`; schedule a window).
3. Deploy new code, run `npm ci --omit=dev`, validate environment with
   `scripts/check-env.js`, run `backend/database/migrate.js` (idempotent,
   forward-only, transactional per migration), then `db:verify`.
4. Start the service and run `health:check`; perform role smoke checks.
   Run `npm test` on a staging/copy environment (not the live production data
   directory); tests are isolated and never mutate production data. Use a
   staging install with dev dependencies (`npm ci`, which includes the
   test-only `socket.io-client`). With Chrome, Chromium or Edge installed the
   suite also runs the core browser smoke test; set `BROWSER_PATH`/`CHROME_PATH`
   if auto-detection fails. Avoid running tests on a tiny production host
   during peak traffic.
5. Rollback: application code rollback is possible only if the new release
   made no incompatible schema change. Since migrations are forward-only, the
   reliable rollback is to restore the pre-upgrade snapshot (and uploads) using
   the restore procedure; don't manually edit `schema_migrations`.

Routine maintenance:

* Run `npm run backup` or the systemd timer daily; verify off-host copy.
* Check `systemctl status`, health timer, disk/WAL usage, TLS certificate
  renewal, and apply Node/Nginx OS security updates on a cadence.
* Review `npm audit --omit=dev` and rerun `npm test` after dependency updates.
  The 2026-12-23 release reports **0 known production dependency advisories**
  after upgrading `zod`, `nodemailer` and `node-cron` (see `TESTING_REPORT.md`).
* Review audit logs/verify chain and AI/SMTP settings periodically.
* Keep one TaskFlow process and one SQLite writer host. Do not run the backup
  script and an offline schema migration simultaneously; online backup is safe
  alongside the server, migrations require stopping writers.

### SQLite capacity and tuning notes

* WAL supports concurrent readers and one writer; write transactions are
  serialized and surface `SQLITE_BUSY` only after `DB_BUSY_TIMEOUT_MS`
  (default 5000). Avoid long-running manual write transactions.
* SQLite is appropriate for small/medium team workloads on a local SSD with
  backups. For high write concurrency or multiple app servers, migrate the
  database layer to PostgreSQL/MySQL in a future release; not supported in 3.0.
* Monitor disk for DB + WAL + backups + uploads + logs. Never put
  `BACKUP_DIR` only on the same failing disk without off-host copies.

---

## 11. Windows / other hosts (brief)

The Node app and scripts work on Windows (the test suite was run on Windows),
but the Linux templates do not apply directly:

* Run the process under a dedicated low-privilege account using a service
  manager (NSSM, WinSW or Windows Service wrapper), or IIS/ARR/another reverse
  proxy in front of Kestrel-like forwarding (preserve the single trusted proxy
  headers/WebSocket support). Do not expose port 5000 publicly.
* Use NTFS permissions on the data/uploads/backup directories; store
  environment variables in the service account/service configuration rather
  than world-readable files; ensure `.env` ACL is restricted if used.
* Use IIS or Nginx-for-Windows for HTTPS/HSTS/upload limits, and Windows Task
  Scheduler or equivalent for `scripts/backup-database.js`,
  `scripts/check-health.js`, off-host copy, log rotation and monitoring.
* `node:sqlite` needs Node 22.13+ on Windows too; keep the OS/service account
  able to lock the SQLite file directory (avoid synced/network folders).
* Paths in `.env` like `DB_FILE`, `UPLOAD_DIR`, `BACKUP_DIR` can be absolute
  Windows paths; quote paths containing spaces when passing CLI arguments.

---

## 12. Production go-live checklist

- [ ] Node >= 22.13 installed; app marked version 3.0.0; code directory owned
      root and read-only to service user
- [ ] Dedicated `taskflow` account; only data/uploads/backups writable
- [ ] `/etc/taskflow/taskflow.env` contains strong random `JWT_SECRET`,
      `NODE_ENV=production`, `APP_URL=https://…`, absolute `DB_FILE`/`UPLOAD_DIR`;
      no demo seed flags, seed admin password removed after initial seeding
- [ ] `scripts/check-env.js` passes in production mode
- [ ] Fresh DB migrated (`8` migrations), reference seed applied, admin seed
      run once, `db:verify` clean
- [ ] Nginx/TLS with valid certificate + redirect + HSTS; WebSocket and upload
      size configured; port 5000 firewalled from public
- [ ] `CORS_ORIGINS` empty (same-origin) or explicit HTTPS origins; no `*`
- [ ] Uploads outside web root; attachments download as attachments/nosniff
- [ ] systemd service starts, stays active, logs JSON to journald
- [ ] Health probes healthy; timer/external monitor and `OnFailure` alerting
      configured; backup freshness alert configured
- [ ] Online backup timer tested; snapshot integrity verified; off-host copy
      configured; uploads backup scheduled; restore drill completed
- [ ] HTTPS production cookies/tokens: users sign in over HTTPS; initial admin
      password changed; temporary/demo accounts disabled; audit chain verifies
- [ ] SMTP tested if enabled; AI provider tested/approved if enabled; daily
      quota and acceptance workflow understood
- [ ] Rollback/restore procedure documented and backup snapshot retained
- [ ] Known limitations reviewed (`TESTING_REPORT.md`): expand browser smoke
      to full role/modals/Kanban/realtime coverage, real SMTP/external AI
      staging tests, CSP inline-script restriction, single-host SQLite scope
      (dependency audit is currently 0 advisories; recheck at go-live)

Do not announce production readiness until the checklist is complete on the
actual host and the acceptance tests in [`TESTING_REPORT.md`](TESTING_REPORT.md)
pass for the deployed version.
