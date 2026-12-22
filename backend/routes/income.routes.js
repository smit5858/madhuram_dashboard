const express = require("express");
const router = express.Router();
const authenticate = require("../middlewares/authenticate");
const emitOnSuccess = require("../middlewares/emitOnSuccess");
const authorize = require("../middlewares/authorize");
const incomeController = require("../controllers/income.controller");

// Realtime: emit these events after a write succeeds (see middlewares/emitOnSuccess.js).
const realtime = emitOnSuccess("income", ["accounts:changed", "customer:changed", "dashboard:changed"]);

// Static sub-paths declared before /:id so they are never swallowed by the param route.
router.get("/totals", authenticate, authorize("/account/income", "read"), incomeController.getIncomeTotals);
router.get("/export", authenticate, authorize("/account/income", "read"), incomeController.exportIncome);
router.get("/daily-balances", authenticate, authorize("/account/income", "read"), incomeController.getDailyBalances);
// Role-checked inline in the controller (Admin or Account) — independent of canUpdate, since
// Account can perform this balance correction even though it cannot edit Income records.
router.post("/update-balance", authenticate, realtime("balance_updated"), incomeController.updateBalance);

router.get("/", authenticate, authorize("/account/income", "read"), incomeController.getIncomeEntries);
router.post("/", authenticate, authorize("/account/income", "create"), realtime("created"), incomeController.createIncomeEntry);
router.get("/:id", authenticate, authorize("/account/income", "read"), incomeController.getIncomeById);
router.put("/:id", authenticate, authorize("/account/income", "update"), realtime("updated"), incomeController.updateIncomeEntry);
router.delete("/:id", authenticate, authorize("/account/income", "delete"), realtime("deleted"), incomeController.deleteIncomeEntry);
// Admin-only — enforced inline in the controller, independent of the generic canUpdate
// permission (see income.controller.js#approveIncome / #rejectIncome).
router.put("/:id/approve", authenticate, realtime("approved"), incomeController.approveIncome);
router.put("/:id/reject", authenticate, realtime("rejected"), incomeController.rejectIncome);

module.exports = router;
