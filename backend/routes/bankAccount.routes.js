const express = require("express");
const router = express.Router();
const authenticate = require("../middlewares/authenticate");
const emitOnSuccess = require("../middlewares/emitOnSuccess");
const authorize = require("../middlewares/authorize");
const bankAccountController = require("../controllers/bankAccount.controller");

// Realtime: emit these events after a write succeeds (see middlewares/emitOnSuccess.js).
const realtime = emitOnSuccess("bank_account", ["accounts:changed"]);

// Admin-only module — see server.js#ensureAllRoutesAndPermissions, which never grants any
// role other than Admin access to this route, so authorize() effectively locks every action
// (including read) to Admin.
// Must stay ahead of the plain GET "/" below only in intent, not routing (no conflicting :id
// GET route exists) — kept first for readability, same convention as courier.routes.js#charge.
router.get("/active", authenticate, authorize("/sells", "read"), bankAccountController.getActiveBankAccounts);
router.get("/", authenticate, authorize("/account/bank-accounts", "read"), bankAccountController.getBankAccounts);
router.post("/", authenticate, authorize("/account/bank-accounts", "create"), realtime("created"), bankAccountController.createBankAccount);
router.put("/:id", authenticate, authorize("/account/bank-accounts", "update"), realtime("updated"), bankAccountController.updateBankAccount);
router.delete("/:id", authenticate, authorize("/account/bank-accounts", "delete"), realtime("deleted"), bankAccountController.deleteBankAccount);

module.exports = router;
