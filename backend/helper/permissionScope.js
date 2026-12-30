const { Route, UserPermission } = require("../models");

// Whether this (JWT) user should see ALL records on the module at routePath, rather than
// only ones they created — driven by the user's own UserPermission row (Settings → Route
// Setting); there is no role-based fallback. Admin always sees everything, same as
// everywhere else in the app.
const canViewAllRecords = async (jwtUser, routePath) => {
  if (!jwtUser) return false;
  if (jwtUser.roleName === "Admin") return true;

  const route = await Route.findOne({ where: { path: routePath } });
  if (!route) return false;

  const userPermission = await UserPermission.findOne({
    where: { userId: jwtUser.id, routeId: route.id },
  });
  return !!(userPermission && userPermission.viewAllRecords);
};

// The route behind returning / exchanging products already sent out (Settings → Route Setting →
// Sells → Return / Exchange). Admin-only until an Admin grants "Edit" on it to a user.
const RETURN_EXCHANGE_PATH = "/sells/return-exchange";

// For endpoints that only need it in some cases (removing/swapping a line is a return only once the
// line was dispatched). An endpoint that always needs it uses authorize(RETURN_EXCHANGE_PATH, "update").
const canReturnExchange = async (jwtUser) => {
  if (!jwtUser) return false;
  if (jwtUser.roleName === "Admin") return true;

  const route = await Route.findOne({ where: { path: RETURN_EXCHANGE_PATH } });
  if (!route) return false;

  const userPermission = await UserPermission.findOne({
    where: { userId: jwtUser.id, routeId: route.id },
  });
  return !!(userPermission && userPermission.canUpdate);
};

module.exports = { canViewAllRecords, canReturnExchange, RETURN_EXCHANGE_PATH };
