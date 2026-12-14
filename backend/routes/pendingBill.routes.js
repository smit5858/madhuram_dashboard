const express = require("express");
const router = express.Router();
const authenticate = require("../middlewares/authenticate");
const emitOnSuccess = require("../middlewares/emitOnSuccess");
const authorize = require("../middlewares/authorize");
const pendingBillController = require("../controllers/pendingBill.controller");

// Realtime: emit these events after a write succeeds (see middlewares/emitOnSuccess.js).
const realtime = emitOnSuccess("pending_bill", ["accounts:changed", "dashboard:changed"]);

const ROUTE_PATH = "/account/pending-bill";

router.get("/", authenticate, authorize(ROUTE_PATH, "read"), pendingBillController.getPendingBills);
router.post("/", authenticate, authorize(ROUTE_PATH, "create"), realtime("created"), pendingBillController.createPendingBill);

// Accounts — one per Seller/Dealer/Company, the main Pending Bill list and its Account Details
// page (see pendingBill.controller.js). Declared before "/:id" so "accounts" isn't read as an id.
router.get("/accounts", authenticate, authorize(ROUTE_PATH, "read"), pendingBillController.getPendingBillAccounts);
router.get("/accounts/:accountKey", authenticate, authorize(ROUTE_PATH, "read"), pendingBillController.getPendingBillAccount);
router.post("/accounts/:accountKey/payments", authenticate, authorize(ROUTE_PATH, "create"), realtime("payment_added"), pendingBillController.createAccountPayment);
// "Settle" — write off part of what's owed with no Expense; Admin/Account only, checked inline
// in the controller on top of canCreate (same rule as Debited's Discount).
router.post("/accounts/:accountKey/settlements", authenticate, authorize(ROUTE_PATH, "create"), realtime("settled"), pendingBillController.createAccountSettlement);

router.get("/:id", authenticate, authorize(ROUTE_PATH, "read"), pendingBillController.getPendingBillById);
router.put("/:id", authenticate, authorize(ROUTE_PATH, "update"), realtime("updated"), pendingBillController.updatePendingBill);
// Delete/Cancel/Verify/Reject are Admin-only — enforced inline in the controller, independent of
// the generic canDelete permission (see pendingBill.controller.js).
router.delete("/:id", authenticate, realtime("deleted"), pendingBillController.deletePendingBill);
router.post("/:id/cancel", authenticate, realtime("cancelled"), pendingBillController.cancelPendingBill);

// Payment against one specific bill (full or custom/partial amount) — takes effect immediately and
// creates its own linked Expense. Delete/verify/reject only apply to payments recorded under the
// old submit-then-verify flow; they're gated inline in the controller (own not-yet-verified
// submission, or Admin) rather than via canDelete, since an accountant retracting their own
// mistaken entry isn't a "delete" permission.
router.post("/:id/payments", authenticate, authorize(ROUTE_PATH, "create"), realtime("payment_added"), pendingBillController.createPayment);
router.delete("/:billId/payments/:paymentId", authenticate, realtime("payment_deleted"), pendingBillController.deletePayment);
router.post("/:billId/payments/:paymentId/verify", authenticate, realtime("payment_verified"), pendingBillController.verifyPayment);
router.post("/:billId/payments/:paymentId/reject", authenticate, realtime("payment_rejected"), pendingBillController.rejectPayment);

module.exports = router;
