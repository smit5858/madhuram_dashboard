const { Route, UserPermission } = require("../models");

// Like authorize.js, but grants access if the user has `action` (default "read") on ANY of the
// given route paths. Used where one endpoint serves two audiences: the customer ledger (Sells reps
// via /sells, Account via /account/debited), and serial review (Sales or the Courier team).
// Everywhere else, prefer the single-path authorize().
//
// Access is granted per-user only (Settings → Route Setting) — there is no role-based
// permission fallback. Absence of a UserPermission row for a route means no access.
// `action` may also be a list — then ANY of those actions on ANY of the paths is enough (e.g. the
// product description image upload, used while creating or while editing).
module.exports = (routePaths, action = "read") => {
  const actionKeys = (Array.isArray(action) ? action : [action]).map((a) => `can${a.charAt(0).toUpperCase()}${a.slice(1)}`);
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
        if (userPermission && actionKeys.some((key) => userPermission[key])) return next();
      }

      return res.status(403).json({ success: false, message: "Insufficient permissions" });
    } catch (err) {
      return res.status(500).json({ success: false, message: err.message });
    }
  };
};
