// ============================================================
// TaskFlow Pro - Socket.IO client bridge
// Loaded by layout.js only when a token exists.
// ============================================================

(function initTaskFlowRealtime() {
  if (window.tfSocket || typeof io === 'undefined') return;
  var token = typeof getToken === 'function' ? getToken() : null;
  if (!token) return;

  var socket = io({
    auth: { token: token },
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 10000,
  });
  window.tfSocket = socket;

  function dispatch(name, detail) {
    window.dispatchEvent(new CustomEvent(name, { detail: detail || {} }));
  }

  function showToast(notification) {
    if (!notification || !notification.message) return;
    var container = document.getElementById('tfToastHost');
    if (!container) {
      container = document.createElement('div');
      container.id = 'tfToastHost';
      container.className = 'tf-toast-host';
      document.body.appendChild(container);
    }

    var toast = document.createElement('div');
    toast.className = 'tf-toast';
    toast.innerHTML =
      '<div class="tf-toast-title">' +
      (notification.type === 'mention' ? 'You were mentioned' : 'New notification') +
      '</div><div class="tf-toast-body"></div>';
    toast.querySelector('.tf-toast-body').textContent = notification.message;
    container.appendChild(toast);

    setTimeout(function () {
      toast.classList.add('tf-toast-out');
      setTimeout(function () { toast.remove(); }, 250);
    }, 5000);
  }

  socket.on('connect', function () {
    dispatch('tf:realtime-connected', { id: socket.id });
  });

  socket.on('disconnect', function (reason) {
    dispatch('tf:realtime-disconnected', { reason: reason });
  });

  socket.on('notification:new', function (notification) {
    if (typeof refreshNotifBadge === 'function') refreshNotifBadge();
    var dropdown = document.getElementById('notifDropdown');
    if (dropdown && dropdown.classList.contains('open') && typeof loadNotifications === 'function') {
      loadNotifications();
    }
    showToast(notification);
    dispatch('tf:notification', notification);
  });

  socket.on('task:created', function (payload) {
    dispatch('tf:task-changed', Object.assign({ action: 'created' }, payload));
  });

  socket.on('task:updated', function (payload) {
    if (typeof refreshNotifBadge === 'function') refreshNotifBadge();
    dispatch('tf:task-changed', Object.assign({ action: 'updated' }, payload));
  });

  socket.on('task:deleted', function (payload) {
    dispatch('tf:task-changed', Object.assign({ action: 'deleted' }, payload));
  });

  socket.on('comment:new', function (payload) {
    dispatch('tf:comment', payload);
    dispatch('tf:task-changed', Object.assign({ action: 'comment' }, payload));
  });

  socket.on('project:updated', function (payload) {
    dispatch('tf:project-changed', payload);
  });

  socket.on('connect_error', function (error) {
    var code = error && error.data && error.data.code;
    if (code === 'SESSION_REVOKED' || code === 'ACCOUNT_INACTIVE') {
      if (typeof clearSession === 'function') clearSession();
      window.location.href = '/index.html';
    }
  });
})();
