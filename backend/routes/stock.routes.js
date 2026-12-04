const express = require("express");
const router = express.Router();
const authenticate = require("../middlewares/authenticate");
const emitOnSuccess = require("../middlewares/emitOnSuccess");
const authorize = require("../middlewares/authorize");
const stockController = require("../controllers/stock.controller");

// Realtime: emit these events after a write succeeds (see middlewares/emitOnSuccess.js).
const realtime = emitOnSuccess("stock", ["stock:changed", "dashboard:changed"]);

// router.get("/", authenticate, authorize("/stock", "read"), stockController.getStock);
router.get("/", authenticate, authorize("/stock", "read"), stockController.getStock);
router.put("/:productId/adjust", authenticate, authorize("/stock", "update"), realtime("adjusted"), stockController.adjustStock);
router.get("/:productId/movements", authenticate, authorize("/stock", "read"), stockController.getStockMovements);

module.exports = router;
