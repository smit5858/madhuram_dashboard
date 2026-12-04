const express = require("express");
const router = express.Router();
const authenticate = require("../middlewares/authenticate");
const emitOnSuccess = require("../middlewares/emitOnSuccess");
const authorize = require("../middlewares/authorize");
const routeSettingController = require("../controllers/routeSetting.controller");

// Realtime: emit these events after a write succeeds (see middlewares/emitOnSuccess.js).
const realtime = emitOnSuccess("permission", ["users:changed", "settings:changed"]);

router.get(
  "/:userId/permissions",
  authenticate,
  authorize("/setting/route-setting", "read"),
  routeSettingController.getUserPermissions
);
router.put(
  "/:userId/permissions",
  authenticate,
  authorize("/setting/route-setting", "update"),
  realtime("updated"),
  routeSettingController.updateUserPermissions
);

module.exports = router;
