/**
 * realtimeEvents.js
 *
 * Single source of truth for the realtime (Socket.IO) contract on the backend:
 *  - which module rooms exist and which permissioned routes grant each one,
 *  - every event name the server emits and the module room it goes to.
 *
 * Mirrored on the frontend in frontend/src/socket/events.ts (SocketEvents) — keep both in sync.
 *
 * Payloads are deliberately tiny ({ entity, action, id, ids?, saleId?, by, at }): clients never
 * trust them for data, they only refetch through the normal REST APIs, so permissions,
 * per-record scoping (viewAllRecords) and formatting stay in one place.
 */

// Module room -> the route paths whose canRead grants it. A user joins `module:<name>` when they
// can read ANY of these routes (Admin joins all of them).
const MODULE_ROUTES = {
  sales: ["/sells"],
  courier: ["/couriers", "/couriers/incoming", "/couriers-companies"],
  accounts: [
    "/account",
    "/account/income",
    "/account/expense",
    "/account/pending-bill",
    "/account/debited",
    "/account/bank-accounts",
  ],
  stock: ["/products", "/software"],
  customers: ["/customers", "/account/debited"],
  dashboard: ["/dashboard"],
  leads: ["/leads"],
  tasks: ["/tasks", "/projects"],
  users: ["/users", "/setting/route-setting", "/setting/role-management"],
  settings: ["/settings/platforms", "/setting/route-setting", "/setting/role-management"],
  afterServices: ["/after-services"],
  complaints: ["/complaints"],
  // Account → Personal page. Signals carry no entry data (see emitOnSuccess.js).
  personal: ["/account/personal"],
};

const MODULES = Object.keys(MODULE_ROUTES);

const moduleRoom = (moduleName) => `module:${moduleName}`;
const userRoom = (userId) => `user:${userId}`;
const roleRoom = (roleName) => `role:${roleName}`;

// Event name -> module whose room receives it.
const EVENT_MODULE = {
  "sales:created": "sales",
  "sales:updated": "sales",
  "sales:cancelled": "sales",
  "courier:changed": "courier",
  "accounts:changed": "accounts",
  "stock:changed": "stock",
  "customer:changed": "customers",
  "dashboard:changed": "dashboard",
  "leads:changed": "leads",
  "tasks:changed": "tasks",
  "users:changed": "users",
  "settings:changed": "settings",
  "afterServices:changed": "afterServices",
  "complaints:changed": "complaints",
  "personal:changed": "personal",
};

const EVENTS = Object.freeze(
  Object.keys(EVENT_MODULE).reduce((acc, name) => ({ ...acc, [name]: name }), {})
);

/** Personal (user-room) events that are not module data changes. */
const FORCE_LOGOUT_EVENT = "auth:force_logout";

/** Module names a set of readable route paths grants. */
const getModulesForRoutePaths = (readablePaths) => {
  const paths = new Set(readablePaths.map((p) => String(p).toLowerCase()));
  return MODULES.filter((m) => MODULE_ROUTES[m].some((route) => paths.has(route)));
};

// Common bundles so route files read as intent, not as lists of strings.
const BUNDLES = {
  // Anything that touches a sale ripples into courier rows, account/ledger entries, reserved
  // stock, the customer's balance and the dashboard totals.
  saleRipple: [
    "courier:changed",
    "accounts:changed",
    "stock:changed",
    "customer:changed",
    "dashboard:changed",
  ],
  payment: ["accounts:changed", "sales:updated", "customer:changed", "dashboard:changed"],
};

module.exports = {
  MODULE_ROUTES,
  MODULES,
  EVENTS,
  EVENT_MODULE,
  FORCE_LOGOUT_EVENT,
  BUNDLES,
  moduleRoom,
  userRoom,
  roleRoom,
  getModulesForRoutePaths,
};
