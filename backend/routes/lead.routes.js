const express = require("express");
const router = express.Router();
const authenticate = require("../middlewares/authenticate");
const emitOnSuccess = require("../middlewares/emitOnSuccess");
const authorize = require("../middlewares/authorize");
const leadController = require("../controllers/lead.controller");

// Realtime: emit these events after a write succeeds (see middlewares/emitOnSuccess.js).
const realtime = emitOnSuccess("lead", ["leads:changed"]);

const ROUTE_PATH = "/leads";

router.get("/stats", authenticate, authorize(ROUTE_PATH, "read"), leadController.getLeadStats);
// Declared before /:id so "export" is never swallowed by the param route.
router.get("/export", authenticate, authorize(ROUTE_PATH, "read"), leadController.exportLeads);
router.get("/", authenticate, authorize(ROUTE_PATH, "read"), leadController.getLeads);
router.post("/", authenticate, authorize(ROUTE_PATH, "create"), realtime("created"), leadController.createLead);
router.get("/:id", authenticate, authorize(ROUTE_PATH, "read"), leadController.getLeadById);
router.put("/:id", authenticate, authorize(ROUTE_PATH, "update"), realtime("updated"), leadController.updateLead);
router.delete("/:id", authenticate, authorize(ROUTE_PATH, "delete"), realtime("deleted"), leadController.deleteLead);

// Approve/Reject are Admin-only — enforced inline in the controller, independent of the
// generic canUpdate permission (same layering as pendingBill.controller.js's verify/reject).
router.post("/:id/approve", authenticate, realtime("approved", ["leads:changed", "customer:changed"]), leadController.approveLead);
router.post("/:id/reject", authenticate, realtime("rejected"), leadController.rejectLead);

module.exports = router;
