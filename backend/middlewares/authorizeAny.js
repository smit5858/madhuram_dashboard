const { Route, UserPermission } = require("../models");

// Like authorize.js, but grants access if the user has `action` (default "read") on ANY of the
// given route paths. Used where one endpoint serves two audiences: the customer ledger (Sells reps
// via /sells, Account via /account/debited), and serial review (Sales or the Courier team).
// Everywhere else, prefer the single-path authorize().
//
// Access is granted per-user only (Settings → Route Setting) — there is no role-based
// permission fallback. Absence of a UserPermission row for a route means no access.
module.exports = (routePaths, action = "read") => {
  const actionKey = `can${action.charAt(0).toUpperCase()}${action.slice(1)}`;
  return async (req, res, next) => {
    try {
      const user = req.user;
      if (!user || !user.roleId) {
        return res.status(401).json({ success: false, message: "Unauthorized" });
      }

      if (user.roleName === "Admin") {
        return next();
      }

      for (const path of routePaths) {
        const route = await Route.findOne({ where: { path } });
        if (!route) continue;

        const userPermission = await UserPermission.findOne({ where: { userId: user.id, routeId: route.id } });
        if (userPermission && userPermission[actionKey]) return next();
      }

      return res.status(403).json({ success: false, message: "Insufficient permissions" });
    } catch (err) {
      return res.status(500).json({ success: false, message: err.message });
    }
  };
};
