const express = require("express");
const router = express.Router();
const authenticate = require("../middlewares/authenticate");
const emitOnSuccess = require("../middlewares/emitOnSuccess");
const authorize = require("../middlewares/authorize");
const complaintController = require("../controllers/complaint.controller");
const authorizeAny = require("../middlewares/authorizeAny");
const rawImageBody = require("../middlewares/rawImageBody");

// Realtime: emit these events after a write succeeds (see middlewares/emitOnSuccess.js).
const realtime = emitOnSuccess("complaint", ["complaints:changed"]);

const ROUTE_PATH = "/complaints";

// Static paths are declared before /:id so they are never swallowed by the param route.
router.get("/stats", authenticate, authorize(ROUTE_PATH, "read"), complaintController.getComplaintStats);
router.get("/lookups/users", authenticate, authorize(ROUTE_PATH, "read"), complaintController.getAssignableUsers);
router.get("/lookups/customers", authenticate, authorize(ROUTE_PATH, "read"), complaintController.searchCustomers);
router.get("/lookups/products", authenticate, authorize(ROUTE_PATH, "read"), complaintController.searchProducts);

// Image inserted into the rich reason editor — allowed while logging or editing a complaint.
router.post("/description-media", authenticate, authorizeAny([ROUTE_PATH], ["create", "update"]), rawImageBody, complaintController.uploadReasonMedia);

router.get("/", authenticate, authorize(ROUTE_PATH, "read"), complaintController.getComplaints);
router.post("/", authenticate, authorize(ROUTE_PATH, "create"), realtime("created"), complaintController.createComplaint);
router.get("/:id", authenticate, authorize(ROUTE_PATH, "read"), complaintController.getComplaintById);
router.put("/:id", authenticate, authorize(ROUTE_PATH, "update"), realtime("updated"), complaintController.updateComplaint);
// Relationship-based (assignee/creator/Admin) — enforced in the controller, see canTransition.
router.patch("/:id/status", authenticate, authorize(ROUTE_PATH, "read"), realtime("status_changed"), complaintController.updateComplaintStatus);
// Work logs — relationship-based (assignee/creator/Admin), enforced in the controller.
router.post("/:id/logs", authenticate, authorize(ROUTE_PATH, "read"), realtime("log_added"), complaintController.addComplaintLog);
// Admin-only (marks an ISSUE log solved) — enforced in the controller.
router.patch("/:id/logs/:logId/resolve", authenticate, authorize(ROUTE_PATH, "read"), realtime("issue_resolved"), complaintController.resolveComplaintLog);
// Admin-only — enforced in the controller too.
router.delete("/:id", authenticate, authorize(ROUTE_PATH, "delete"), realtime("deleted"), complaintController.deleteComplaint);

module.exports = router;
