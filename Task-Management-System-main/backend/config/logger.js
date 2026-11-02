'use strict';

/**
 * Structured application logger.
 *
 * Emits a single JSON object per line in production so log shippers can parse
 * it, and a compact coloured line in development so it stays readable.
 * No third-party dependency: this is deliberately small and predictable.
 */

const config = require('./index');

const LEVELS = { error: 0, warn: 1, info: 2, debug: 3, trace: 4 };
const COLOURS = {
  error: '\x1b[31m',
  warn: '\x1b[33m',
  info: '\x1b[36m',
  debug: '\x1b[90m',
  trace: '\x1b[90m',
  reset: '\x1b[0m',
  dim: '\x1b[2m',
};

const threshold = LEVELS[config.logging.level] ?? LEVELS.info;

function serialiseError(value) {
  if (!(value instanceof Error)) return value;
  return {
    name: value.name,
    message: value.message,
    code: value.code,
    stack: config.isProduction ? undefined : value.stack,
  };
}

function build(level, message, meta) {
  const entry = {
    ts: new Date().toISOString(),
    level,
    pid: process.pid,
    instance: config.instanceId,
    msg: message,
  };

  if (meta && typeof meta === 'object') {
    for (const [key, value] of Object.entries(meta)) {
      if (value === undefined) continue;
      entry[key] = value instanceof Error ? serialiseError(value) : value;
    }
  }

  return entry;
}

function write(level, message, meta) {
  if (LEVELS[level] > threshold) return;

  const entry = build(level, message, meta);

  if (config.logging.pretty) {
    const colour = COLOURS[level] || '';
    const { ts, level: lvl, pid, instance, msg, ...rest } = entry;
    const time = ts.slice(11, 23);
    const tail = Object.keys(rest).length ? ' ' + JSON.stringify(rest) : '';
    const line = `${COLOURS.dim}${time}${COLOURS.reset} ${colour}${lvl.toUpperCase().padEnd(5)}${COLOURS.reset} ${msg}${COLOURS.dim}${tail}${COLOURS.reset}`;
    if (level === 'error' || level === 'warn') process.stderr.write(line + '\n');
    else process.stdout.write(line + '\n');
  } else {
    const line = JSON.stringify(entry);
    if (level === 'error' || level === 'warn') process.stderr.write(line + '\n');
    else process.stdout.write(line + '\n');
  }
}

const logger = {
  error: (message, meta) => write('error', message, meta),
  warn: (message, meta) => write('warn', message, meta),
  info: (message, meta) => write('info', message, meta),
  debug: (message, meta) => write('debug', message, meta),
  trace: (message, meta) => write('trace', message, meta),

  /** Returns a logger that prefixes every entry with the given bindings. */
  child(bindings) {
    const wrap = (level) => (message, meta) =>
      write(level, message, { ...bindings, ...(meta || {}) });

    return {
      error: wrap('error'),
      warn: wrap('warn'),
      info: wrap('info'),
      debug: wrap('debug'),
      trace: wrap('trace'),
    };
  },
};

module.exports = logger;
