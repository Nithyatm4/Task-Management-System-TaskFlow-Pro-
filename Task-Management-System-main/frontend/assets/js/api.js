// ============================================================
// TaskFlow Pro - API Helper
// ------------------------------------------------------------
// Two clients, because the backend keeps two mounts:
//   api   → legacy `/api` (raw legacy shapes) — used by pages that
//           have not been migrated yet.
//   apiV1 → canonical `/api/v1` ({ success, data, meta } envelope).
// Both read the same token so a session works across pages.
// ============================================================
const API_BASE = '/api';
const API_V1 = '/api/v1';

const getToken = () => localStorage.getItem('tf_token');
const getUser = () => JSON.parse(localStorage.getItem('tf_user') || 'null');

const saveSession = (token, user) => {
  localStorage.setItem('tf_token', token);
  localStorage.setItem('tf_user', JSON.stringify(user));
};

const clearSession = () => {
  localStorage.removeItem('tf_token');
  localStorage.removeItem('tf_user');
};

// Codes the error handler emits when the caller is not authenticated.
// On these, a shared page should drop the stale session and re-login.
const AUTH_FAIL_CODES = new Set([
  'TOKEN_MISSING', 'TOKEN_INVALID', 'TOKEN_EXPIRED', 'MALFORMED_TOKEN',
  'SESSION_REVOKED', 'SESSION_EXPIRED', 'SESSION_NOT_FOUND', 'USER_INACTIVE',
]);

// ── legacy client (unchanged contract) ──────────────────────────────────────
const authHeaders = () => ({
  'Content-Type': 'application/json',
  'Authorization': `Bearer ${getToken()}`
});

const api = {
  async request(method, path, data = null) {
    const opts = { method, headers: authHeaders() };
    if (data) opts.body = JSON.stringify(data);
    const res = await fetch(API_BASE + path, opts);
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.message || 'Request failed');
    return json;
  },

  get: (path) => api.request('GET', path),
  post: (path, data) => api.request('POST', path, data),
  put: (path, data) => api.request('PUT', path, data),
  patch: (path, data) => api.request('PATCH', path, data),
  delete: (path) => api.request('DELETE', path),

  async upload(path, formData) {
    const res = await fetch(API_BASE + path, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${getToken()}` },
      body: formData
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.message || 'Upload failed');
    return json;
  }
};

// ── v1 client ────────────────────────────────────────────────────────────────
const v1Error = (json) => {
  const error = json && json.error ? json.error : {};
  const details = Array.isArray(error.details)
    ? error.details.map((d) => d.message).filter(Boolean).join('; ')
    : '';
  const message = error.message || (json && json.message) || 'Request failed';
  const err = new Error(details ? `${message}: ${details}` : message);
  // Pages need the machine-readable code (e.g. BLOCKED_BY_DEPENDENCIES) to
  // decide whether to offer an override flow.
  err.code = error.code || null;
  err.details = error.details || null;
  return err;
};

const apiV1 = {
  async request(method, path, data = null) {
    const headers = { 'Content-Type': 'application/json' };
    const token = getToken();
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(API_V1 + path, {
      method,
      headers,
      body: data === null || data === undefined ? undefined : JSON.stringify(data),
    });
    const json = await res.json().catch(() => ({}));

    // A revoked/expired session means the stored token is dead: clear it and
    // send the user back to the login page (unless this IS a login attempt).
    if (!res.ok && AUTH_FAIL_CODES.has(json?.error?.code) && !path.startsWith('/auth/login')) {
      clearSession();
      window.location.href = '/index.html';
      throw v1Error(json);
    }
    if (!res.ok) throw v1Error(json);
    // `data` may legitimately be null/undefined for empty responses.
    return json?.data !== undefined ? json.data : json;
  },

  get: (path) => apiV1.request('GET', path),
  post: (path, data) => apiV1.request('POST', path, data),
  put: (path, data) => apiV1.request('PUT', path, data),
  patch: (path, data) => apiV1.request('PATCH', path, data),
  delete: (path) => apiV1.request('DELETE', path),
};

// ── session helpers shared by every page ────────────────────────────────────
function requireAuth() {
  if (!getToken()) window.location.href = '/index.html';
}
function requireGuest() {
  if (getToken()) {
    const user = getUser();
    window.location.href = landingPageFor(user);
  }
}

/** Canonical home page per role; falls back safely for legacy sessions. */
function landingPageFor(user) {
  if (!user) return '/pages/dashboard.html';
  const managerRoles = ['system_admin', 'organization_manager', 'project_manager', 'admin'];
  return managerRoles.includes(user.role)
    ? '/pages/admin-dashboard.html'
    : '/pages/dashboard.html';
}

/** Users that have not changed their temp password must do so first. */
function enforceMustChangePassword() {
  const user = getUser();
  if (!user || !user.mustChangePassword) return;
  const onProfilePage = window.location.pathname.endsWith('/pages/profile.html');
  if (!onProfilePage) window.location.href = '/pages/profile.html?must=1';
}

/** True when the stored role grants `permission` (wildcard included). */
function hasPermission(permission) {
  const user = getUser();
  if (!user) return false;
  const list = user.permissions;
  if (Array.isArray(list)) return list.includes('*') || list.includes(permission);
  // Legacy sessions carry no permission list — approximate from the role.
  if (user.role === 'admin') return true;
  if (['manager', 'task_manager'].includes(user.role)) {
    return ['task:read:any', 'team:read:any', 'user:list:assignable', 'activity:read:own'].includes(permission);
  }
  return false;
}

/** Human label for a canonical (or legacy) role. */
function roleLabel(role) {
  const labels = {
    system_admin:         'System Admin',
    organization_manager: 'Org Manager',
    project_manager:      'Project Manager',
    team_leader:          'Team Leader',
    employee:             'Employee',
    viewer:               'Viewer',
  };
  return labels[role] || (role ? role.replace(/_/g, ' ') : '—');
}

const ROLE_OPTIONS = [
  ['system_admin', 'System Admin'],
  ['organization_manager', 'Org Manager'],
  ['project_manager', 'Project Manager'],
  ['team_leader', 'Team Leader'],
  ['employee', 'Employee'],
  ['viewer', 'Viewer'],
];

function logout() {
  // Best effort server-side revocation so the session row is closed too.
  const token = getToken();
  if (token) {
    fetch(`${API_V1}/auth/logout`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } })
      .catch(() => {});
  }
  clearSession();
  window.location.href = '/index.html';
}
