#!/usr/bin/env node
'use strict';

/**
 * Online, consistent SQLite backup using `VACUUM INTO`.
 *
 * The live database stays available to the running server (WAL mode allows the
 * backup's read transaction alongside normal traffic). The snapshot is written
 * to a temporary `.partial` file, its integrity is checked by opening it
 * read-only, and only then is it renamed to `taskflow-<UTC timestamp>.sqlite`.
 *
 * Usage:
 *   node --disable-warning=ExperimentalWarning scripts/backup-database.js
 *   node ... scripts/backup-database.js --out D:\backups\taskflow --keep 14
 *   node ... scripts/backup-database.js --db D:\data\taskflow.sqlite
 *
 * Environment (loaded from the project `.env`; explicit env/CLI wins):
 *   DB_FILE       source database file (default data/taskflow.sqlite)
 *   BACKUP_DIR    output directory (default backups)
 *   BACKUP_KEEP   number of recent snapshots to keep (default 14, minimum 1)
 *
 * Database backups do not include uploaded files; back up UPLOAD_DIR
 * separately as documented in DEPLOYMENT_GUIDE.md.
 */

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const dotenv = require('dotenv');

const ROOT = path.resolve(__dirname, '..');
dotenv.config({ path: path.join(ROOT, '.env') });

function argument(name) {
  const index = process.argv.indexOf(name);
  if (index < 0) return undefined;
  return process.argv[index + 1];
}

function resolveFromRoot(value) {
  return path.isAbsolute(value) ? value : path.join(ROOT, value);
}

function timestamp() {
  return new Date().toISOString().replace(/[-:]/g, '').replace('.', '');
}

function fail(message) {
  process.stderr.write(`backup failed: ${message}\n`);
  process.exit(1);
}

async function main() {
  const dbValue = argument('--db') || process.env.DB_FILE || 'data/taskflow.sqlite';
  if (dbValue === ':memory:') fail('cannot back up an in-memory database (:memory:)');

  const dbFile = resolveFromRoot(dbValue);
  if (!fs.existsSync(dbFile)) fail(`database file not found: ${dbFile}`);
  if (!fs.statSync(dbFile).isFile()) fail(`database path is not a file: ${dbFile}`);

  const backupDir = resolveFromRoot(argument('--out') || process.env.BACKUP_DIR || 'backups');
  const keepRaw = argument('--keep') || process.env.BACKUP_KEEP || '14';
  const keep = Number.parseInt(keepRaw, 10);
  if (!Number.isInteger(keep) || keep < 1) fail(`--keep/BACKUP_KEEP must be an integer >= 1 (got "${keepRaw}")`);

  fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });

  const name = `taskflow-${timestamp()}.sqlite`;
  const finalFile = path.join(backupDir, name);
  const partialFile = `${finalFile}.partial`;

  let source = null;
  try {
    fs.rmSync(partialFile, { force: true });
    source = new DatabaseSync(dbFile);
    source.exec('PRAGMA busy_timeout = 10000');
    const vacuum = source.prepare('VACUUM INTO ?');
    vacuum.run(partialFile);
    source.close();
    source = null;

    // Prove the copy is a complete, internally consistent database before
    // publishing it under its final name.
    const copy = new DatabaseSync(partialFile, { readOnly: true });
    try {
      const check = copy.prepare('PRAGMA integrity_check').all();
      const verdict = check.map((row) => Object.values(row)[0]).join(', ');
      if (verdict !== 'ok') {
        throw new Error(`integrity_check returned "${verdict.slice(0, 160)}"`);
      }
      const tables = copy
        .prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
        .get();
      if (!tables || Number(tables.count) < 1) {
        throw new Error('snapshot has no application tables');
      }
    } finally {
      copy.close();
    }

    fs.renameSync(partialFile, finalFile);

    const snapshotFiles = fs
      .readdirSync(backupDir)
      .filter((file) => /^taskflow-\d{8}T\d{9}Z\.sqlite$/.test(file))
      .sort()
      .reverse();
    const removed = [];
    for (const file of snapshotFiles.slice(keep)) {
      fs.rmSync(path.join(backupDir, file), { force: true });
      removed.push(file);
    }

    const bytes = fs.statSync(finalFile).size;
    process.stdout.write(
      `backup complete: ${finalFile} (${bytes} bytes, integrity ok, kept ${Math.min(keep, snapshotFiles.length)})\n`
    );
    if (removed.length) {
      process.stdout.write(`removed old snapshots: ${removed.join(', ')}\n`);
    }
  } catch (error) {
    if (source) {
      try { source.close(); } catch (_) { /* ignore */ }
    }
    try { fs.rmSync(partialFile, { force: true }); } catch (_) { /* ignore */ }
    fail(error instanceof Error ? error.message : String(error));
  }
}

main();
