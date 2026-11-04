'use strict';

/**
 * Socket.IO realtime fan-out.
 *
 * Security model:
 *   - a socket is authenticated exactly like an HTTP request: JWT + live
 *     `user_sessions` row + active user;
 *   - sockets are placed in `user:<id>` and in the rooms of projects they may
 *     read (`project:read:any`, manager or project member);
 *   - clients cannot request arbitrary rooms, tasks or users. There is no
 *     client-to-server event that reads data, so authorisation is enforced once
 *     at connect time and every server push is addressed by room.
 */

const logger = require('../config/logger');
const db = require('../config/database');
const permissionService = require('./permission.service');
const { resolveRequestUser } = require('../middleware/auth');

let io = null;

function bearerToken(socket) {
  const fromAuth = socket.handshake.auth && socket.handshake.auth.token;
  if (fromAuth) return String(fromAuth);
  const fromQuery = socket.handshake.query && socket.handshake.query.token;
  if (fromQuery) return String(fromQuery);
  const header = socket.handshake.headers && socket.handshake.headers.authorization;
  const match = header && /^Bearer\s+(.+)$/i.exec(header);
  return match ? match[1] : null;
}

async function projectIdsFor(user) {
  if (permissionService.can(user, 'project:read:any')) {
    const rows = await db.query('SELECT id FROM projects');
    return rows.map((row) => Number(row.id));
  }

  const rows = await db.query(
    `SELECT id FROM projects WHERE manager_id = ?
     UNION
     SELECT project_id AS id FROM project_members WHERE user_id = ?`,
    [user.id, user.id]
  );
  return rows.map((row) => Number(row.id)).filter((id) => Number.isFinite(id));
}

/**
 * Attach Socket.IO to the HTTP server. Safe to call once per process.
 * @param {import('http').Server} httpServer
 */
function init(httpServer) {
  if (io) return io;

  // Lazy require keeps the dependency out of unit paths that never open a socket.
  const { Server } = require('socket.io');
  io = new Server(httpServer, {
    serveClient: true,
    pingInterval: 25_000,
    pingTimeout: 20_000,
    maxHttpBufferSize: 100_000,
    cors: false,
  });

  io.use(async (socket, next) => {
    try {
      const token = bearerToken(socket);
      if (!token) {
        const error = new Error('Authentication required');
        error.data = { code: 'TOKEN_MISSING' };
        return next(error);
      }

      const resolved = await resolveRequestUser(token);
      socket.user = resolved.user;
      socket.session = resolved.session;
      return next();
    } catch (error) {
      const failure = new Error(error.isApiError ? error.message : 'Authentication failed');
      failure.data = { code: error.code || 'TOKEN_INVALID' };
      return next(failure);
    }
  });

  io.on('connection', async (socket) => {
    const user = socket.user;
    socket.join(`user:${user.id}`);

    try {
      const projectIds = await projectIdsFor(user);
      for (const projectId of projectIds) socket.join(`project:${projectId}`);
    } catch (error) {
      logger.warn('realtime.project_rooms.failed', { userId: user.id, message: error.message });
    }

    logger.debug('realtime.connected', {
      userId: user.id,
      socketId: socket.id,
      role: user.role,
    });

    // The only client event: an authenticated liveness probe. It deliberately
    // exposes nothing but the caller's own identity.
    socket.on('ping', (ack) => {
      if (typeof ack === 'function') ack({ ok: true, userId: user.id });
    });

    socket.onAny((event) => {
      if (event !== 'ping' && event !== 'disconnect') {
        logger.warn('realtime.client_event_rejected', {
          userId: user.id,
          event: String(event).slice(0, 80),
        });
      }
    });

    socket.on('disconnect', (reason) => {
      logger.debug('realtime.disconnected', { userId: user.id, socketId: socket.id, reason });
    });
  });

  logger.info('realtime.ready', { transport: 'socket.io' });
  return io;
}

function emitToUser(userId, event, payload) {
  if (!io || !userId) return;
  io.to(`user:${Number(userId)}`).emit(event, payload);
}

function emitToProject(projectId, event, payload) {
  if (!io || !projectId) return;
  io.to(`project:${Number(projectId)}`).emit(event, payload);
}

/**
 * Task audience = project members plus the creator and assignee. A socket can
 * be in both rooms, so clients treat events as "reload this id", not as a
 * delta that must be applied exactly once.
 */
function emitTask(task, event, payload = {}) {
  if (!io || !task) return;
  const body = {
    taskId: Number(task.id),
    projectId: task.project_id === null || task.project_id === undefined
      ? null
      : Number(task.project_id),
    ...payload,
  };

  if (body.projectId) emitToProject(body.projectId, event, body);
  if (task.created_by) emitToUser(task.created_by, event, body);
  if (task.assigned_to) emitToUser(task.assigned_to, event, body);
}

function connectionCount() {
  return io ? io.engine.clientsCount : 0;
}

async function close() {
  if (!io) return;
  await new Promise((resolve) => {
    io.close(() => resolve());
  });
  io = null;
}

module.exports = {
  init,
  close,
  emitToUser,
  emitToProject,
  emitTask,
  connectionCount,
};
