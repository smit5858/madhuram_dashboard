const express = require("express");
const router = express.Router();
const authenticate = require("../middlewares/authenticate");
const emitOnSuccess = require("../middlewares/emitOnSuccess");
const authorize = require("../middlewares/authorize");
const projectController = require("../controllers/project.controller");

// Realtime: emit these events after a write succeeds (see middlewares/emitOnSuccess.js).
const realtime = emitOnSuccess("project", ["tasks:changed"]);

const ROUTE_PATH = "/projects";

router.get("/", authenticate, authorize(ROUTE_PATH, "read"), projectController.getProjects);
router.post("/", authenticate, authorize(ROUTE_PATH, "create"), realtime("created"), projectController.createProject);
router.get("/:id", authenticate, authorize(ROUTE_PATH, "read"), projectController.getProjectById);
router.put("/:id", authenticate, authorize(ROUTE_PATH, "update"), realtime("updated"), projectController.updateProject);
// Admin-only — enforced in the controller too (authorize alone would let any user granted canDelete through).
router.delete("/:id", authenticate, authorize(ROUTE_PATH, "delete"), realtime("deleted"), projectController.deleteProject);
router.post("/:id/members", authenticate, authorize(ROUTE_PATH, "update"), realtime("members_added"), projectController.addProjectMembers);
router.delete("/:id/members/:memberId", authenticate, authorize(ROUTE_PATH, "update"), realtime("member_removed"), projectController.removeProjectMember);

module.exports = router;
