const express = require("express");
const router = express.Router();
const authenticate = require("../middlewares/authenticate");
const emitOnSuccess = require("../middlewares/emitOnSuccess");
const authorize = require("../middlewares/authorize");
const timesheetController = require("../controllers/timesheet.controller");

// Realtime: emit these events after a write succeeds (see middlewares/emitOnSuccess.js).
const realtime = emitOnSuccess("timesheet", ["tasks:changed"]);

const ROUTE_PATH = "/timesheets";

// Fixed paths first — they must not be swallowed by "/:id".
router.get("/", authenticate, authorize(ROUTE_PATH, "read"), timesheetController.getTimesheets);
router.get("/summary", authenticate, authorize(ROUTE_PATH, "read"), timesheetController.getTimesheetSummary);
router.get("/options", authenticate, authorize(ROUTE_PATH, "read"), timesheetController.getTimesheetOptions);
router.get("/activity", authenticate, authorize(ROUTE_PATH, "read"), timesheetController.getTimesheetActivity);
router.get("/active", authenticate, authorize(ROUTE_PATH, "read"), timesheetController.getActiveTimesheet);
// Anyone with create access logs their own hours; update/delete are Admin-only — enforced in the
// controller too, so a stray canUpdate/canDelete grant on a non-Admin never opens them up.
router.post("/", authenticate, authorize(ROUTE_PATH, "create"), realtime("created"), timesheetController.createTimesheet);
// Start/stop are how an employee logs their own hours via a live timer instead of typing times —
// same "create" trust level as POST /, and stop must work for the entry's owner even though PUT is
// Admin-only (see stopTimesheet's own-timer check).
router.post("/start", authenticate, authorize(ROUTE_PATH, "create"), realtime("started"), timesheetController.startTimesheet);
router.patch("/:id/stop", authenticate, authorize(ROUTE_PATH, "create"), realtime("stopped"), timesheetController.stopTimesheet);
router.put("/:id", authenticate, authorize(ROUTE_PATH, "update"), realtime("updated"), timesheetController.updateTimesheet);
router.delete("/:id", authenticate, authorize(ROUTE_PATH, "delete"), realtime("deleted"), timesheetController.deleteTimesheet);

module.exports = router;
