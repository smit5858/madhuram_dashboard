const express = require("express");
const router = express.Router();
const authenticate = require("../middlewares/authenticate");
const authorize = require("../middlewares/authorize");
const requirePersonalUnlock = require("../middlewares/requirePersonalUnlock");
const emitOnSuccess = require("../middlewares/emitOnSuccess");
const personalController = require("../controllers/personal.controller");

// Account → Personal. Permission flags on "/account/personal" (no new columns):
//   view = canRead, move (in and back) = canUpdate, export = canRead + unlocked.
// Admin always passes authorize(); nobody else has access until granted in Route Setting.
const ROUTE_PATH = personalController.ROUTE_PATH;
const read = [authenticate, authorize(ROUTE_PATH, "read")];
const unlocked = [...read, requirePersonalUnlock];

// Moves change Income/Expense lists, totals, daily balance and the Personal page — refetch signals
// only (no data in the payload, see emitOnSuccess.js).
const realtime = emitOnSuccess("personal", ["accounts:changed", "dashboard:changed", "personal:changed"]);

// Lock / password — no unlock token (these are how you get one).
router.get("/status", ...read, personalController.getStatus);
router.post("/password", ...read, personalController.setPassword);
router.put("/password", ...read, personalController.changePassword);
router.post("/password/reset", ...read, personalController.resetPassword);
router.post("/unlock", ...read, personalController.unlock);
router.post("/lock", authenticate, personalController.lock);

// Moving INTO Personal from the Income/Expense pages: canUpdate, no unlock needed.
router.post("/move", authenticate, authorize(ROUTE_PATH, "update"), realtime("moved_to_personal"), personalController.moveToPersonal);
router.post("/move-back", authenticate, authorize(ROUTE_PATH, "update"), requirePersonalUnlock, realtime("moved_to_business"), personalController.moveBackToBusiness);

// Personal data — unlocked only.
router.get("/summary", ...unlocked, personalController.getSummary);
router.get("/export", ...unlocked, personalController.exportEntries);
router.get("/entries", ...unlocked, personalController.getEntries);
router.get("/entries/:id", ...unlocked, personalController.getEntryById);

// Admin only (checked in the controller); no amounts in it, so no unlock needed.
router.get("/audit", ...read, personalController.getAuditLog);

module.exports = router;
