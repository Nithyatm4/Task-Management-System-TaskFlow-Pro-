// ============================================================
// TaskFlow Pro - Shared Layout  (requires icons.js loaded first)
// ============================================================

function renderLayout(pageTitle, pageSubtitle, activePage) {
  const user = getUser();
  if (!user) return;
  enforceMustChangePassword();

  // Role-aware navigation. The v1 login stores a permission list on the user;
  // legacy sessions fall back to role names inside hasPermission().
  const canManageUsers = hasPermission('user:read:any');
  const canSeeDepartments = hasPermission('department:read');
  const canSeeProjects = hasPermission('project:read:own');
  const canSeeTime = hasPermission('time:read:own') || hasPermission('time:read:any');
  const canSeeAudit = hasPermission('audit:read');
  const canSeeApprovals = canSeeAudit || hasPermission('approval:decide');
  const canSeeAi = hasPermission('ai:use') || hasPermission('ai:review');

  const collaborationLinks = `
    <div class="nav-section-title">Collaboration</div>
    ${canSeeProjects ? `
    <div class="nav-item ${activePage === 'projects' ? 'active' : ''}" onclick="navigate('projects')">
      <span class="nav-icon">${icon('briefcase', 17)}</span><span class="nav-label">Projects</span>
    </div>` : ''}
    <div class="nav-item ${activePage === 'teams' ? 'active' : ''}" onclick="navigate('teams')">
      <span class="nav-icon">${icon('building-2', 17)}</span><span class="nav-label">Teams</span>
    </div>`;

  const timeLinks = canSeeTime ? `
    <div class="nav-section-title">Time</div>
    <div class="nav-item ${activePage === 'timesheets' ? 'active' : ''}" onclick="navigate('timesheets')">
      <span class="nav-icon">${icon('clock', 17)}</span><span class="nav-label">My Timesheets</span>
    </div>
    <div class="nav-item ${activePage === 'workload' ? 'active' : ''}" onclick="navigate('workload')">
      <span class="nav-icon">${icon('gauge', 17)}</span><span class="nav-label">Workload</span>
    </div>
    <div class="nav-item ${activePage === 'time-reports' ? 'active' : ''}" onclick="navigate('time-reports')">
      <span class="nav-icon">${icon('bar-chart', 17)}</span><span class="nav-label">Time Reports</span>
    </div>` : '';

  const adminLinks = `
    ${canSeeDepartments || canManageUsers || canSeeApprovals ? '<div class="nav-section-title">Admin</div>' : ''}
    ${canSeeDepartments ? `
    <div class="nav-item ${activePage === 'departments' ? 'active' : ''}" onclick="navigate('departments')">
      <span class="nav-icon">${icon('building-2', 17)}</span><span class="nav-label">Departments</span>
    </div>` : ''}
    ${canManageUsers ? `
    <div class="nav-item ${activePage === 'users' ? 'active' : ''}" onclick="navigate('users')">
      <span class="nav-icon">${icon('users', 17)}</span><span class="nav-label">User Management</span>
    </div>` : ''}
    ${canSeeApprovals ? `
    <div class="nav-item ${activePage === 'audit' ? 'active' : ''}" onclick="navigate('audit')">
      <span class="nav-icon">${icon('shield-check', 17)}</span><span class="nav-label">Audit &amp; Approvals</span>
    </div>` : ''}`;

  document.getElementById('app-layout').innerHTML = `
    <aside class="sidebar" id="sidebar">
      <div class="sidebar-brand">
        <div class="brand-icon-wrap">${icon('clipboard-list', 20)}</div>
        <div>
          <h2>Task<span>Flow</span> Pro</h2>
          <p>Task Management</p>
        </div>
      </div>

      <div class="sidebar-user">
        <div class="sidebar-avatar">${user.name.charAt(0).toUpperCase()}</div>
        <div class="sidebar-user-info">
          <p>${user.name}</p>
          <span>${roleLabel(user.role)}</span>
        </div>
      </div>

      <nav class="sidebar-nav">
        <div class="nav-section-title">Main</div>
        <div class="nav-item ${activePage === 'dashboard' ? 'active' : ''}" onclick="navigate('dashboard')">
          <span class="nav-icon">${icon('layout-dashboard', 17)}</span><span class="nav-label">Dashboard</span>
        </div>
        <div class="nav-item ${activePage === 'tasks' ? 'active' : ''}" onclick="navigate('tasks')">
          <span class="nav-icon">${icon('check-square', 17)}</span><span class="nav-label">All Tasks</span>
        </div>
        <div class="nav-item ${activePage === 'kanban' ? 'active' : ''}" onclick="navigate('kanban')">
          <span class="nav-icon">${icon('columns', 17)}</span><span class="nav-label">Kanban Board</span>
        </div>
        <div class="nav-item ${activePage === 'analytics' ? 'active' : ''}" onclick="navigate('analytics')">
          <span class="nav-icon">${icon('bar-chart', 17)}</span><span class="nav-label">Analytics</span>
        </div>
        ${canSeeAi ? `
        <div class="nav-item ${activePage === 'ai-assistant' ? 'active' : ''}" onclick="navigate('ai-assistant')">
          <span class="nav-icon">${icon('sparkles', 17)}</span><span class="nav-label">AI Assistant</span>
        </div>` : ''}
        <div class="nav-item ${activePage === 'activity' ? 'active' : ''}" onclick="navigate('activity')">
          <span class="nav-icon">${icon('activity', 17)}</span><span class="nav-label">Activity Log</span>
        </div>
        ${collaborationLinks}
        ${timeLinks}
        ${adminLinks}
        <div class="nav-section-title">Account</div>
        <div class="nav-item ${activePage === 'notifications' ? 'active' : ''}" onclick="navigate('notifications')">
          <span class="nav-icon">${icon('bell', 17)}</span><span class="nav-label">Notifications</span>
        </div>
        <div class="nav-item ${activePage === 'profile' ? 'active' : ''}" onclick="navigate('profile')">
          <span class="nav-icon">${icon('settings', 17)}</span><span class="nav-label">Profile & Settings</span>
        </div>
      </nav>

      <div class="sidebar-footer">
        <button class="logout-btn" onclick="logout()">
          ${icon('log-out', 15)}<span>Logout</span>
        </button>
      </div>
    </aside>

    <div class="main-content">
      <header class="topbar">
        <div class="topbar-left">
          <h3>${pageTitle}</h3>
          <p>${pageSubtitle}</p>
        </div>
        <div class="topbar-right">
          <div style="position:relative">
            <button class="notif-btn" id="notifBtn" onclick="toggleNotifications()" title="Notifications">
              ${icon('bell', 19)}
              <span class="notif-badge" id="notifCount" style="display:none">0</span>
            </button>
            <div class="notif-dropdown" id="notifDropdown">
              <div class="notif-panel-header">
                <div class="notif-panel-title">
                  ${icon('bell', 15)}
                  <span>Notifications</span>
                  <span class="notif-count-pill" id="notifPill" style="display:none">0</span>
                </div>
                <button class="notif-mark-all" onclick="markAllRead()">
                  ${icon('check', 12)} Mark all read
                </button>
              </div>
              <div id="notifList">
                <div class="notif-skeleton">${icon('clock', 14)} Loading...</div>
              </div>
              <div class="notif-panel-footer">
                <span>${icon('refresh-cw', 11)} Live updates</span>
                <button class="notif-mark-all" onclick="navigate('notifications')">
                  View all ${icon('arrow-right', 11)}
                </button>
              </div>
            </div>
          </div>

          <button class="topbar-profile-btn" onclick="navigate('profile')">
            <div class="topbar-avatar">${user.name.charAt(0).toUpperCase()}</div>
            <span>${user.name.split(' ')[0]}</span>
          </button>
        </div>
      </header>
      <div class="page-content" id="page-content"></div>
    </div>`;

  loadNotifications();
  if (window._notifTimer) clearInterval(window._notifTimer);
  window._notifTimer = setInterval(refreshNotifBadge, 30000);
}

function navigate(page) {
  const routes = {
    dashboard:  '/pages/dashboard.html',
    tasks:      '/pages/tasks.html',
    kanban:     '/pages/kanban.html',
    analytics:  '/pages/analytics.html',
    'ai-assistant': '/pages/ai-assistant.html',
    activity:   '/pages/activity.html',
    projects:   '/pages/projects.html',
    timesheets: '/pages/timesheets.html',
    workload:   '/pages/workload.html',
    'time-reports': '/pages/time-reports.html',
    users:      '/pages/users.html',
    departments:'/pages/departments.html',
    audit:      '/pages/audit.html',
    teams:      '/pages/teams.html',
    notifications: '/pages/notifications.html',
    profile:    '/pages/profile.html',
  };
  if (routes[page]) window.location.href = routes[page];
}

async function refreshNotifBadge() {
  try {
    const notifs = await api.get('/users/notifications/all').catch(() => []);
    if (!Array.isArray(notifs)) return;
    _setBadge(notifs.filter(function(n){ return !n.is_read; }).length);
  } catch(_) {}
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

function _setBadge(count) {
  const label = count > 9 ? '9+' : String(count);
  const badge = document.getElementById('notifCount');
  const pill  = document.getElementById('notifPill');
  if (badge) { badge.textContent = label; badge.style.display = count > 0 ? 'flex' : 'none'; }
  if (pill)  { pill.textContent  = label; pill.style.display  = count > 0 ? 'inline-flex' : 'none'; }
}

async function loadNotifications() {
  const list = document.getElementById('notifList');
  try {
    const notifs = await api.get('/users/notifications/all').catch(() => []);
    if (!Array.isArray(notifs)) return;
    _setBadge(notifs.filter(function(n){ return !n.is_read; }).length);
    if (!list) return;

    if (notifs.length === 0) {
      list.innerHTML = '<div class="notif-empty">' + icon('inbox', 38) + '<p>All caught up!</p><span>No notifications yet</span></div>';
      return;
    }

    var cfgMap = {
      assigned:            { ico: 'user-check',     color: '#2563eb', label: 'Assignment' },
      reassigned:          { ico: 'user-check',     color: '#2563eb', label: 'Reassigned' },
      deadline:            { ico: 'clock',          color: '#ea580c', label: 'Deadline' },
      deadline_approaching:{ ico: 'clock',          color: '#ea580c', label: 'Deadline' },
      deadline_changed:    { ico: 'calendar',       color: '#d97706', label: 'Deadline changed' },
      updated:             { ico: 'pencil',         color: '#7c3aed', label: 'Updated' },
      completed:           { ico: 'check-circle',   color: '#16a34a', label: 'Completed' },
      comment:             { ico: 'message-circle', color: '#0891b2', label: 'Comment' },
      mention:             { ico: 'at-sign',        color: '#db2777', label: 'Mention' },
      approval_request:    { ico: 'clipboard-check',color: '#ca8a04', label: 'Approval requested' },
      approval_result:     { ico: 'shield-check',   color: '#15803d', label: 'Approval decision' },
      project_update:      { ico: 'briefcase',      color: '#4f46e5', label: 'Project update' },
    };

    list.innerHTML = notifs.slice(0, 15).map(function(n) {
      var c = cfgMap[n.type] || { ico: 'bell', color: '#64748b', label: 'Info' };
      var dot = !n.is_read ? '<div class="notif-dot"></div>' : '';
      return '<div class="notif-item ' + (n.is_read ? '' : 'unread') + '" onclick="readNotif(' + n.id + ', this, ' + (n.task_id || 'null') + ')">'
        + '<div class="notif-item-icon" style="background:' + c.color + '18;color:' + c.color + '">' + icon(c.ico, 15) + '</div>'
        + '<div class="notif-item-body">'
        + '<div class="notif-item-label">' + c.label + '</div>'
        + '<div class="notif-item-msg">' + escapeHtml(n.message) + '</div>'
        + '<div class="notif-item-time">' + icon('clock', 10) + ' ' + timeAgo(n.created_at) + '</div>'
        + '</div>' + dot + '</div>';
    }).join('');
  } catch(e) {
    if (list) list.innerHTML = '<div class="notif-empty"><p>Could not load</p></div>';
  }
}

async function readNotif(id, el, taskId) {
  await api.patch('/users/notifications/' + id + '/read').catch(function(){});
  el.classList.remove('unread');
  var dot = el.querySelector('.notif-dot');
  if (dot) dot.remove();
  refreshNotifBadge();
  if (taskId) window.location.href = '/pages/task-detail.html?id=' + taskId;
}

async function markAllRead() {
  await api.patch('/users/notifications/read-all').catch(function(){});
  loadNotifications();
}

function toggleNotifications() {
  var d = document.getElementById('notifDropdown');
  var opening = d.classList.toggle('open');
  if (opening) loadNotifications();
}

document.addEventListener('click', function(e) {
  if (!e.target.closest('#notifBtn') && !e.target.closest('#notifDropdown')) {
    var d = document.getElementById('notifDropdown');
    if (d) d.classList.remove('open');
  }
});

function timeAgo(dateStr) {
  var diff = Math.floor((Date.now() - new Date(dateStr)) / 1000);
  if (diff < 60)    return 'just now';
  if (diff < 3600)  return Math.floor(diff / 60) + 'm ago';
  if (diff < 86400) return Math.floor(diff / 3600) + 'h ago';
  return Math.floor(diff / 86400) + 'd ago';
}

function formatDate(d) {
  if (!d) return '—';
  return new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function priorityBadge(p) {
  var map = {
    critical: ['badge-high', 'alert-circle', 'Critical'],
    high:   ['badge-high',   'flame',             'High'],
    medium: ['badge-medium', 'minus-circle',      'Medium'],
    low:    ['badge-low',    'arrow-down-circle', 'Low'],
  };
  var arr = map[p] || map.medium;
  return '<span class="badge ' + arr[0] + '">' + icon(arr[1], 11) + ' ' + arr[2] + '</span>';
}

function statusBadge(s) {
  var map = {
    backlog:    ['badge-todo',       'inbox',        'Backlog'],
    todo:       ['badge-todo',       'list',         'To Do'],
    inprogress: ['badge-inprogress', 'zap',          'In Progress'],
    in_review:  ['badge-inprogress', 'eye',          'In Review'],
    blocked:    ['badge-high',       'alert-circle', 'Blocked'],
    completed:  ['badge-done',       'check-circle', 'Completed'],
    done:       ['badge-done',       'check-circle', 'Completed'],
    cancelled:  ['badge-low',        'x',            'Cancelled'],
  };
  var arr = map[s] || map.todo;
  return '<span class="badge ' + arr[0] + '">' + icon(arr[1], 11) + ' ' + arr[2] + '</span>';
}

function fileIcon(type) {
  type = type || '';
  if (type.includes('image'))                          return icon('image', 20);
  if (type.includes('pdf'))                            return icon('file-text', 20);
  if (type.includes('word') || type.includes('doc'))   return icon('file-text', 20);
  if (type.includes('sheet') || type.includes('xls'))  return icon('file', 20);
  if (type.includes('zip'))                            return icon('archive', 20);
  return icon('file', 20);
}

// Load the Socket.IO client only after a session exists. The server serves the
// matching client bundle, so no second CDN or version can drift.
(function loadRealtimeClient() {
  if (window._tfRealtimeLoaded) return;
  if (typeof getToken !== 'function' || !getToken()) return;
  window._tfRealtimeLoaded = true;

  var socketScript = document.createElement('script');
  socketScript.src = '/socket.io/socket.io.js';
  socketScript.onload = function () {
    var client = document.createElement('script');
    client.src = '/assets/js/realtime.js';
    document.body.appendChild(client);
  };
  socketScript.onerror = function () {
    window._tfRealtimeLoaded = false;
  };
  document.body.appendChild(socketScript);
})();
