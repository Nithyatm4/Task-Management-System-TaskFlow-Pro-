# Deployment templates

These files are **examples** for a single Linux host running one TaskFlow Pro
process. Replace usernames, paths, domain names and certificate paths before
using them. Step-by-step instructions, Windows notes, backup/restore drills,
monitoring and rollback are in [`../DEPLOYMENT_GUIDE.md`](../DEPLOYMENT_GUIDE.md).

| File | Purpose |
|---|---|
| `taskflow.service` | systemd unit for the Node.js backend; serves both API and static frontend |
| `nginx-taskflow.conf` | HTTPS reverse proxy, HTTP→HTTPS redirect, WebSocket upgrade, upload size |
| `taskflow-backup.service` / `.timer` | Daily online SQLite backup via `scripts/backup-database.js` |
| `taskflow-health.service` / `.timer` | Periodic liveness/readiness probe via `scripts/check-health.js` |

Suggested host layout:

```
/opt/taskflow/                 application code (read-only to service user)
/etc/taskflow/taskflow.env     production environment (chmod 600, root:taskflow)
/var/lib/taskflow/             taskflow.sqlite (+ -wal/-shm) and uploads/
/var/backups/taskflow/         timestamped SQLite snapshots (BACKUP_DIR)
/var/log/nginx/                reverse-proxy access/error logs
```

Create the service account and directories (Debian/Ubuntu example):

```bash
sudo useradd --system --home /var/lib/taskflow --shell /usr/sbin/nologin taskflow
sudo install -d -o taskflow -g taskflow -m 0750 /var/lib/taskflow /var/lib/taskflow/uploads
sudo install -d -o taskflow -g taskflow -m 0700 /var/backups/taskflow
sudo install -d -o root -g taskflow -m 0750 /etc/taskflow
sudo install -o root -g taskflow -m 0640 .env.production.example /etc/taskflow/taskflow.env
# edit /etc/taskflow/taskflow.env, then:
sudo chmod 600 /etc/taskflow/taskflow.env
```

Install the units after editing paths, then:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now taskflow.service
sudo systemctl enable --now taskflow-backup.timer taskflow-health.timer
```

Backups do not include uploaded files; copy snapshot files off-host and back up
`UPLOAD_DIR` separately as described in the deployment guide.
