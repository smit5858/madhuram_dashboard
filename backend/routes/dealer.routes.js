const express = require("express");
const router = express.Router();
const authenticate = require("../middlewares/authenticate");
const emitOnSuccess = require("../middlewares/emitOnSuccess");
const authorize = require("../middlewares/authorize");
const dealerController = require("../controllers/dealer.controller");

// Realtime: emit these events after a write succeeds (see middlewares/emitOnSuccess.js).
const realtime = emitOnSuccess("dealer", ["stock:changed"]);

// Dealers has no standalone page/permission — it's the dealer picker/creation surface embedded
// in the Products page (add-product flow), so it's gated by the "/products" permission the user
// already needs to be on that page at all (see Products.tsx's dealerService calls).
router.get("/", authenticate, authorize("/products", "read"), dealerController.getDealers);
router.get("/:id", authenticate, authorize("/products", "read"), dealerController.getDealerById);
router.post("/", authenticate, authorize("/products", "create"), realtime("created"), dealerController.createDealer);
router.put("/:id", authenticate, authorize("/products", "update"), realtime("updated"), dealerController.updateDealer);
router.delete("/:id", authenticate, authorize("/products", "delete"), realtime("deleted"), dealerController.deleteDealer);

module.exports = router;
