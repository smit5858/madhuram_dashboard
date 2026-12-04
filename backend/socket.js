/**
 * socket.js
 *
 * Singleton wrapper around the Socket.IO server, attached to the same HTTP server (and port) as
 * Express in server.js. Controllers never touch `io` directly — they use:
 *
 *   emitEvent(event, payload, options)   module data-change events (see helper/realtimeEvents.js)
 *   forceLogout(userId, reason)          kick every socket of a user (blocked / password changed / ...)
 *   refreshUserRooms(userId)             re-sync rooms after that user's permissions change
 *
 * Every connection is authenticated in the handshake with the same JWT + tokenInvalidatedAt check
 * as middlewares/authenticate.js. Rooms are joined SERVER-side from the user's permissions —
 * clients can no longer join arbitrary rooms — so nobody receives events they cannot read.
 */

const { verifyAccessToken } = require("./helper/token");
const logger = require("./helper/logger");
const {
  EVENT_MODULE,
  FORCE_LOGOUT_EVENT,
  MODULES,
  getModulesForRoutePaths,
  moduleRoom,
  roleRoom,
  userRoom,
} = require("./helper/realtimeEvents");

let io;

// Per-user connection limits (in-memory: correct for a single Node instance — see .env.example).
const MAX_SOCKETS_PER_USER = Number(process.env.SOCKET_MAX_CONNECTIONS_PER_USER) || 10;
const MAX_HANDSHAKES_PER_MINUTE = Number(process.env.SOCKET_MAX_HANDSHAKES_PER_MINUTE) || 30;
const HANDSHAKE_WINDOW_MS = 60 * 1000;
const handshakeLog = new Map(); // userId -> recent handshake timestamps

const isHandshakeRateLimited = (userId) => {
  const now = Date.now();
  const recent = (handshakeLog.get(userId) || []).filter((t) => now - t < HANDSHAKE_WINDOW_MS);
  recent.push(now);
  handshakeLog.set(userId, recent);
  return recent.length > MAX_HANDSHAKES_PER_MINUTE;
};

const authError = (message) => {
  const err = new Error(message);
  err.data = { code: "AUTH_FAILED" };
  return err;
};

// Legacy notification rooms ("admin", "account", "couriers", "leads", "tasks", "all") that
// services/notification.service.js#notify broadcasts to — same visibility rule the REST
// GET /notifications uses, so live and fetched notifications always agree.
const getNotificationRooms = async (user) => {
  const { getAllowedBroadcastModules } = require("./controllers/notification.controller");
  return getAllowedBroadcastModules({ id: user.userId, roleName: user.role });
};

/** Every room a connected user belongs to, computed from the DB (never from the client). */
const computeRooms = async (user) => {
  const { Route, UserPermission } = require("./models");

  let modules;
  if (user.role === "Admin") {
    modules = MODULES;
  } else {
    const perms = await UserPermission.findAll({
      where: { userId: user.userId, canRead: true },
      include: [{ model: Route, attributes: ["path"] }],
    });
    modules = getModulesForRoutePaths(perms.map((p) => p.Route && p.Route.path).filter(Boolean));
  }

  const notificationRooms = await getNotificationRooms(user);
  return [
    userRoom(user.userId),
    roleRoom(user.role),
    ...modules.map(moduleRoom),
    ...notificationRooms,
  ];
};

const init = (httpServer) => {
  const { Server } = require("socket.io");
  io = new Server(httpServer, {
    // Same CORS policy as the REST API (server.js uses cors() with its defaults).
    cors: { origin: "*", methods: ["GET", "POST"] },
  });

  // Handshake auth — mirrors middlewares/authenticate.js, plus the active/deleted checks that
  // login and refresh enforce.
  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth && socket.handshake.auth.token;
      if (!token || typeof token !== "string") return next(authError("No token provided"));

      const decoded = verifyAccessToken(token);
      const { User, Role } = require("./models");
      const user = await User.findByPk(decoded.id, {
        attributes: ["id", "name", "isActive", "deletedAt", "tokenInvalidatedAt"],
        include: [{ model: Role, attributes: ["name", "isActive"] }],
      });

      if (!user || !user.isActive || user.deletedAt || (user.Role && !user.Role.isActive)) {
        return next(authError("User is not active"));
      }
      if (user.tokenInvalidatedAt) {
        const tokenIssuedAt = (decoded.iat || 0) * 1000;
        if (tokenIssuedAt < user.tokenInvalidatedAt.getTime()) {
          return next(authError("Session expired, please login again"));
        }
      }

      if (isHandshakeRateLimited(user.id)) {
        return next(Object.assign(new Error("Too many connection attempts"), { data: { code: "RATE_LIMITED" } }));
      }
      const existing = await io.in(userRoom(user.id)).fetchSockets();
      if (existing.length >= MAX_SOCKETS_PER_USER) {
        return next(Object.assign(new Error("Too many open connections"), { data: { code: "RATE_LIMITED" } }));
      }

      socket.data.user = {
        userId: user.id,
        name: user.name,
        role: (user.Role && user.Role.name) || decoded.roleName || null,
        tokenExp: decoded.exp || null,
      };
      socket.data.rooms = await computeRooms(socket.data.user);
      return next();
    } catch (err) {
      return next(authError("Invalid or expired token"));
    }
  });

  io.on("connection", (socket) => {
    socket.join(socket.data.rooms);

    // Drop the socket when its access token expires; the client reconnects with the refreshed
    // token, so an expired JWT never keeps receiving events.
    if (socket.data.user.tokenExp) {
      const msLeft = Math.min(socket.data.user.tokenExp * 1000 - Date.now(), 2 ** 31 - 1);
      const timer = setTimeout(() => socket.disconnect(true), Math.max(msLeft, 0));
      socket.on("disconnect", () => clearTimeout(timer));
    }
  });

  return io;
};

const getIO = () => {
  if (!io) {
    throw new Error("Socket.io not initialized. Call init(httpServer) first.");
  }
  return io;
};

/**
 * Emit a data-change event to its module room (or explicit rooms). Never throws — a socket
 * failure must not break an already-committed request.
 *
 * @param {string} event  one of helper/realtimeEvents.js EVENTS
 * @param {object} payload { entity, action, id, ids?, saleId?, by: { id, name }, at }
 * @param {{ rooms?: string[] }} [options]
 */
const emitEvent = (event, payload, options = {}) => {
  try {
    if (!io) return;
    const rooms = options.rooms || (EVENT_MODULE[event] ? [moduleRoom(EVENT_MODULE[event])] : []);
    if (rooms.length === 0) {
      logger.warn(`emitEvent: no room for event "${event}"`);
      return;
    }
    io.to(rooms).emit(event, payload);
  } catch (err) {
    logger.warn(`emitEvent(${event}) failed: ${err.message}`);
  }
};

/** Tell every open session of a user to log out, then close those sockets. */
const forceLogout = (userId, reason = "session_ended") => {
  try {
    if (!io || !userId) return;
    io.to(userRoom(userId)).emit(FORCE_LOGOUT_EVENT, { reason, at: new Date().toISOString() });
    io.in(userRoom(userId)).disconnectSockets(true);
  } catch (err) {
    logger.warn(`forceLogout(${userId}) failed: ${err.message}`);
  }
};

/** Re-join rooms for every socket of a user after their permissions changed. */
const refreshUserRooms = async (userId) => {
  try {
    if (!io || !userId) return;
    const sockets = await io.in(userRoom(userId)).fetchSockets();
    for (const s of sockets) {
      const nextRooms = await computeRooms(s.data.user);
      const nextSet = new Set(nextRooms);
      const stale = (s.data.rooms || []).filter((r) => !nextSet.has(r));
      stale.forEach((r) => s.leave(r));
      s.join(nextRooms);
      s.data.rooms = nextRooms;
    }
  } catch (err) {
    logger.warn(`refreshUserRooms(${userId}) failed: ${err.message}`);
  }
};

module.exports = { init, getIO, emitEvent, forceLogout, refreshUserRooms };
