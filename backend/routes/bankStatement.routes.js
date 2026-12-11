const express = require("express");
const router = express.Router();
const authenticate = require("../middlewares/authenticate");
const authorize = require("../middlewares/authorize");
const bankStatementController = require("../controllers/bankStatement.controller");

// Read-only module. Export is gated by "read", the same as every other module's /export route
// (e.g. income.routes.js), since there's no separate export permission flag.
// Static sub-paths are declared before /:accountId so the param route never swallows them.
router.get("/summary", authenticate, authorize("/account/bank-statement", "read"), bankStatementController.getSummary);
router.get("/summary/export", authenticate, authorize("/account/bank-statement", "read"), bankStatementController.exportSummary);
router.get("/:accountId/export", authenticate, authorize("/account/bank-statement", "read"), bankStatementController.exportStatement);
router.get("/:accountId", authenticate, authorize("/account/bank-statement", "read"), bankStatementController.getStatement);

module.exports = router;
