const express = require("express");
const router = express.Router();
const authenticate = require("../middlewares/authenticate");
const emitOnSuccess = require("../middlewares/emitOnSuccess");
const authorize = require("../middlewares/authorize");
const expenseController = require("../controllers/expense.controller");

// Realtime: emit these events after a write succeeds (see middlewares/emitOnSuccess.js).
const realtime = emitOnSuccess("expense", ["accounts:changed", "dashboard:changed"]);

// Static sub-paths declared before /:id so they are never swallowed by the param route.
router.get("/totals", authenticate, authorize("/account/expense", "read"), expenseController.getExpenseTotals);
router.get("/export", authenticate, authorize("/account/expense", "read"), expenseController.exportExpenses);
router.get("/employee-suggestions", authenticate, authorize("/account/expense", "read"), expenseController.getEmployeeSuggestions);

router.get("/", authenticate, authorize("/account/expense", "read"), expenseController.getExpenses);
router.post("/", authenticate, authorize("/account/expense", "create"), realtime("created"), expenseController.createExpense);
router.get("/:id", authenticate, authorize("/account/expense", "read"), expenseController.getExpenseById);
// Edit/Delete/Approve are Admin-only — enforced inline in the controller, independent of the
// generic canUpdate/canDelete permission (see expense.controller.js).
router.put("/:id", authenticate, realtime("updated"), expenseController.updateExpense);
router.delete("/:id", authenticate, realtime("deleted"), expenseController.deleteExpense);
router.put("/:id/approve", authenticate, realtime("approved"), expenseController.approveExpense);
router.put("/:id/reject", authenticate, realtime("rejected"), expenseController.rejectExpense);

module.exports = router;
