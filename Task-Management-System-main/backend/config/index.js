'use strict';

/**
 * Central configuration loader.
 *
 * This is the ONLY place in the application that reads `process.env`.
 * Every other module imports `config` so that:
 *   - the .env file is parsed exactly once, from a path that does not depend
 *     on the process working directory;
 *   - missing or malformed variables fail at startup with an actionable message
 *     instead of surfacing as an obscure 500 at request time.
 */

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
const ENV_PATH = path.join(PROJECT_ROOT, '.env');

require('dotenv').config({ path: ENV_PATH });

const errors = [];

function str(name, fallback = undefined) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  return raw.trim();
}

function required(name, { min = 0 } = {}) {
  const value = str(name);
  if (!value) {
    errors.push(`${name} is required but missing or empty`);
    return '';
  }
  if (min && value.length < min) {
    errors.push(`${name} must be at least ${min} characters (got ${value.length})`);
  }
  return value;
}

function int(name, fallback) {
  const raw = str(name);
  if (raw === undefined) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (Number.isNaN(parsed)) {
    errors.push(`${name} must be an integer (got "${raw}")`);
    return fallback;
  }
  return parsed;
}

function bool(name, fallback) {
  const raw = str(name);
  if (raw === undefined) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(raw.toLowerCase());
}

function list(name) {
  const raw = str(name);
  if (!raw) return [];
  return raw.split(',').map((item) => item.trim()).filter(Boolean);
}

const nodeEnv = str('NODE_ENV', 'development');
const isProduction = nodeEnv === 'production';

// ── Required secrets ────────────────────────────────────────────────────────
const jwtSecret = required('JWT_SECRET', { min: 32 });

if (jwtSecret && !isProduction && /^(secret|changeme|password|test)/i.test(jwtSecret)) {
  errors.push('JWT_SECRET looks like a placeholder; generate a random value');
}

// ── Database ────────────────────────────────────────────────────────────────
// SQLite is embedded: the "database" is a single file next to the project.
// A relative DB_FILE is resolved against the project root, never the process
// working directory, so `npm start` behaves the same from any shell.
function resolveDbFile(value) {
  if (value === ':memory:') return value;
  return path.isAbsolute(value) ? value : path.join(PROJECT_ROOT, value);
}

const database = {
  file: resolveDbFile(str('DB_FILE', 'data/taskflow.sqlite')),
  busyTimeoutMs: int('DB_BUSY_TIMEOUT_MS', 5_000),
};

// ── Uploads ─────────────────────────────────────────────────────────────────
const uploadRoot = path.isAbsolute(str('UPLOAD_DIR', 'uploads'))
  ? str('UPLOAD_DIR', 'uploads')
  : path.join(PROJECT_ROOT, str('UPLOAD_DIR', 'uploads'));

// ── E-mail ──────────────────────────────────────────────────────────────────
const emailEnabled = bool('EMAIL_ENABLED', false);
if (emailEnabled && !str('EMAIL_HOST')) {
  errors.push('EMAIL_ENABLED=true requires EMAIL_HOST (and usually EMAIL_USER/EMAIL_PASS)');
}

// AI assistant. Disabled by default: with no provider configured the assistant
// runs its deterministic local rule engine and labels results accordingly.
const aiEnabled = bool('AI_ENABLED', false);
const aiProvider = str('AI_PROVIDER', 'openai-compatible') || 'openai-compatible';
const aiBaseUrl = str('AI_API_BASE_URL', 'https://api.openai.com/v1') || '';
const aiApiKey = str('AI_API_KEY', '') || '';
const aiModel = str('AI_MODEL', 'gpt-4o-mini') || '';

function boundedInt(name, fallback, min, max) {
  const value = int(name, fallback);
  if (value < min || value > max) {
    errors.push(`${name} must be between ${min} and ${max} (got ${value})`);
    return fallback;
  }
  return value;
}

const aiTimeoutMs = boundedInt('AI_TIMEOUT_MS', 15_000, 1000, 120_000);
const aiMaxInputChars = boundedInt('AI_MAX_INPUT_CHARS', 12_000, 512, 100_000);
const aiMaxOutputTokens = boundedInt('AI_MAX_OUTPUT_TOKENS', 1_200, 64, 8_192);
const aiMaxTasksPerGeneration = boundedInt('AI_MAX_TASKS_PER_GENERATION', 8, 1, 30);
const aiDailyRequestLimit = boundedInt('AI_DAILY_REQUEST_LIMIT', 50, 1, 10_000);

if (aiEnabled) {
  if (aiProvider !== 'openai-compatible') {
    errors.push('AI_PROVIDER must be "openai-compatible" when AI_ENABLED=true');
  }
  if (!aiModel) errors.push('AI_MODEL is required when AI_ENABLED=true');
  if (!aiApiKey) errors.push('AI_API_KEY is required when AI_ENABLED=true');
  let parsed = null;
  try { parsed = new URL(aiBaseUrl); } catch (_) { parsed = null; }
  if (!parsed || !['http:', 'https:'].includes(parsed.protocol)) {
    errors.push('AI_API_BASE_URL must be a valid http(s) URL when AI_ENABLED=true');
  }
}

if (isProduction) {
  if (jwtSecret && (/^(secret|changeme|change-me|password|test|dev)/i.test(jwtSecret) || /change.?me/i.test(jwtSecret))) {
    errors.push('JWT_SECRET looks like a placeholder; generate a random value for production');
  }

  const appUrl = str('APP_URL', 'http://localhost:5000');
  try {
    const parsed = new URL(appUrl);
    if (parsed.protocol !== 'https:') {
      errors.push('APP_URL must use https:// in production (TLS terminates at the reverse proxy)');
    }
  } catch (_) {
    errors.push('APP_URL must be a valid absolute URL in production');
  }

  for (const origin of list('CORS_ORIGINS')) {
    if (origin === '*') {
      errors.push('CORS_ORIGINS must not contain "*" in production; list explicit https origins');
      continue;
    }
    try {
      const parsed = new URL(origin);
      if (parsed.protocol !== 'https:') {
        errors.push(`CORS_ORIGINS entry "${origin}" must use https:// in production`);
      }
    } catch (_) {
      errors.push(`CORS_ORIGINS entry "${origin}" is not a valid absolute origin`);
    }
  }

  if (aiEnabled) {
    try {
      const parsed = new URL(aiBaseUrl);
      const loopback = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(parsed.hostname);
      if (parsed.protocol !== 'https:' && !loopback) {
        errors.push('AI_API_BASE_URL must use https:// outside loopback in production');
      }
    } catch (_) {
      // Already reported by the URL validation above.
    }
  }
}

const config = {
  env: nodeEnv,
  isProduction,
  isTest: nodeEnv === 'test',
  projectRoot: PROJECT_ROOT,
  envPath: ENV_PATH,
  envFileExists: fs.existsSync(ENV_PATH),

  server: {
    port: int('PORT', 5000),
    appUrl: str('APP_URL', 'http://localhost:5000'),
    requestTimeoutMs: int('REQUEST_TIMEOUT_MS', 30_000),
    jsonBodyLimit: str('JSON_BODY_LIMIT', '1mb'),
  },

  database,

  auth: {
    jwtSecret,
    jwtExpiresIn: str('JWT_EXPIRES_IN', '2h'),
    jwtIssuer: 'taskflow-pro',
    jwtAudience: 'taskflow-pro-web',
    bcryptRounds: isProduction ? 12 : 10,
    passwordMinLength: 8,
    // Canonical Phase 3 roles. The legacy values are still accepted on input
    // and normalised by permission.service, so bookmarked clients keep working.
    roles: [
      'system_admin',
      'organization_manager',
      'project_manager',
      'team_leader',
      'employee',
      'viewer',
    ],
    legacyRoles: ['admin', 'task_manager'],
    resetTokenTtlMinutes: int('PASSWORD_RESET_TTL_MINUTES', 60),
    sessionTouchMinutes: int('SESSION_TOUCH_MINUTES', 5),
  },

  rateLimit: {
    windowMs: int('RATE_LIMIT_WINDOW_MS', 15 * 60 * 1000),
    max: int('RATE_LIMIT_MAX', 300),
    authWindowMs: int('AUTH_RATE_LIMIT_WINDOW_MS', 15 * 60 * 1000),
    authMax: int('AUTH_RATE_LIMIT_MAX', 10),
  },

  cors: {
    origins: list('CORS_ORIGINS'),
  },

  uploads: {
    root: uploadRoot,
    maxFileSizeBytes: int('UPLOAD_MAX_FILE_SIZE_BYTES', 10 * 1024 * 1024),
  },

  email: {
    enabled: emailEnabled,
    host: str('EMAIL_HOST', ''),
    port: int('EMAIL_PORT', 587),
    secure: bool('EMAIL_SECURE', false),
    user: str('EMAIL_USER', ''),
    pass: str('EMAIL_PASS', ''),
    from: str('EMAIL_FROM', 'TaskFlow Pro <no-reply@taskflow.local>'),
  },

  jobs: {
    enabled: bool('JOBS_ENABLED', true),
    deadlineCron: str('DEADLINE_CRON', '0 8 * * *'),
    timezone: str('TIMEZONE', 'UTC'),
  },

  ai: {
    enabled: aiEnabled,
    provider: aiProvider,
    baseUrl: aiBaseUrl.replace(/\/+$/, ''),
    apiKey: aiApiKey,
    model: aiModel,
    timeoutMs: aiTimeoutMs,
    maxInputChars: aiMaxInputChars,
    maxOutputTokens: aiMaxOutputTokens,
    maxTasksPerGeneration: aiMaxTasksPerGeneration,
    dailyRequestLimit: aiDailyRequestLimit,
    localModel: 'taskflow-local-rules-v1',
    promptVersion: 'phase10-v1',
  },

  logging: {
    level: str('LOG_LEVEL', 'info'),
    pretty: bool('LOG_PRETTY', nodeEnv !== 'production'),
  },

  seed: {
    adminName: str('SEED_ADMIN_NAME', 'Administrator'),
    adminEmail: str('SEED_ADMIN_EMAIL', 'admin@taskflow.local'),
    adminPassword: str('SEED_ADMIN_PASSWORD', ''),
    // Demo data is optional and never enabled implicitly in production.
    demoPassword: str('SEED_DEMO_PASSWORD', ''),
    demoForce: bool('SEED_DEMO_FORCE', false),
  },
};

/** Generated at import so every log line in a process can be correlated. */
config.instanceId = crypto.randomBytes(6).toString('hex');

function assertValid() {
  if (errors.length > 0) {
    const lines = [
      '',
      '  ✖ Invalid environment configuration',
      '',
      `  Config file: ${ENV_PATH}${config.envFileExists ? '' : '  (NOT FOUND — copy .env.example to .env)'}`,
      '',
      ...errors.map((message) => `    • ${message}`),
      '',
    ];
    const error = new Error(lines.join('\n'));
    error.code = 'ENV_INVALID';
    throw error;
  }
}

module.exports = config;
module.exports.assertValid = assertValid;
module.exports.PROJECT_ROOT = PROJECT_ROOT;
