const express = require("express");
const router = express.Router();
const authenticate = require("../middlewares/authenticate");
const emitOnSuccess = require("../middlewares/emitOnSuccess");
const authorize = require("../middlewares/authorize");
const inventoryController = require("../controllers/inventory.controller");

// Realtime: emit these events after a write succeeds (see middlewares/emitOnSuccess.js).
const realtime = emitOnSuccess("inventory", ["stock:changed", "courier:changed", "sales:updated", "dashboard:changed"]);

// Inventory has no standalone page/permission — it's the stock-receiving and serial-tracking
// surface embedded in the Products page, so it's gated by the "/products" permission the user
// already needs to be on that page at all (see Products.tsx's inventoryService calls).
router.post("/receive", authenticate, authorize("/products", "create"), realtime("received", ["stock:changed", "courier:changed", "sales:updated", "accounts:changed", "dashboard:changed"]), inventoryController.receiveStock);
router.post("/historical-serials", authenticate, authorize("/products", "create"), realtime("added", ["stock:changed"]), inventoryController.addHistoricalSerials);
router.get("/serials", authenticate, authorize("/products", "read"), inventoryController.getSerials);
router.get("/serials/:id", authenticate, authorize("/products", "read"), inventoryController.getSerialById);
router.put("/serials/:id", authenticate, authorize("/products", "update"), realtime("updated"), inventoryController.updateSerialStatus);
router.put("/serials/:id/details", authenticate, authorize("/products", "update"), realtime("updated"), inventoryController.updateSerialUnit);
router.get("/products/:productId/sale-lines", authenticate, authorize("/products", "read"), inventoryController.getAssignableSaleLines);
router.put("/reservations/:saleItemId/free", authenticate, authorize("/products", "update"), realtime("freed"), inventoryController.freeReservation);
router.delete("/serials/:id",authenticate, authorize("/products", "delete"), realtime("deleted"), inventoryController.deleteSerialUnit);
router.get("/backorders", authenticate, authorize("/products", "read"), inventoryController.getBackorders);

module.exports = router;
