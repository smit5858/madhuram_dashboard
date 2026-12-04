const express = require("express");
const router = express.Router();
const authenticate = require("../middlewares/authenticate");
const emitOnSuccess = require("../middlewares/emitOnSuccess");
const { BUNDLES } = require("../helper/realtimeEvents");
const authorize = require("../middlewares/authorize");
const saleController = require("../controllers/sells.controller");

// Realtime: emit these events after a write succeeds (see middlewares/emitOnSuccess.js).
const realtime = emitOnSuccess("sale", ["sales:updated", ...BUNDLES.saleRipple]);

router.get("/", authenticate, authorize("/sells", "read"), saleController.getSales);
router.get("/export", authenticate, authorize("/sells", "read"), saleController.exportSales);
router.get("/totals", authenticate, authorize("/sells", "read"), saleController.getSellsTotals);
router.get("/daily-trend", authenticate, authorize("/sells", "read"), saleController.getSalesDailyTrend);
// Gated on "update" only (never "create") — same permission as every other add/edit-line-item
// action below (addSaleItem, updateSaleItem, payments), regardless of whether this is backing a
// brand-new sale still being composed or an existing one being edited.
router.post("/quick-add-product", authenticate, authorize("/sells", "update"), emitOnSuccess("product", ["stock:changed"])("product_created"), saleController.quickAddProduct);
router.post("/", authenticate, authorize("/sells", "create"), realtime("created", ["sales:created", ...BUNDLES.saleRipple]), saleController.createSale);
router.get("/:id", authenticate, authorize("/sells", "read"), saleController.getSaleById);
router.put("/:id", authenticate, authorize("/sells", "update"), realtime("updated"), saleController.updateSale);
router.delete("/:id", authenticate, authorize("/sells", "delete"), realtime("cancelled", ["sales:cancelled", ...BUNDLES.saleRipple]), saleController.deleteSale);

router.get("/:id/invoice.pdf", authenticate, authorize("/sells", "read"), saleController.getSaleInvoicePdf);
router.get("/:id/payments",authenticate, authorize("/sells", "read"), saleController.getPayments);
router.post("/:id/payments", authenticate, authorize("/sells", "update"), realtime("payment_added", [...BUNDLES.payment]), saleController.recordPayment);
router.put("/:id/payments/:paymentId", authenticate, authorize("/sells", "update"), realtime("payment_updated", [...BUNDLES.payment]), saleController.updatePayment);
router.delete("/:id/payments/:paymentId", authenticate, authorize("/sells", "update"), realtime("payment_deleted", [...BUNDLES.payment]), saleController.deletePayment);
router.post("/:id/items", authenticate, authorize("/sells", "update"), realtime("item_added"), saleController.addSaleItem);
router.put("/:id/items/:itemId", authenticate, authorize("/sells", "update"), realtime("item_updated"), saleController.updateSaleItem);
router.post("/:id/items/:itemId/return", authenticate, authorize("/sells", "update"), realtime("item_returned"), saleController.returnOrderItem);
router.post("/:id/items/:itemId/cancel", authenticate, authorize("/sells", "update"), realtime("item_cancelled"), saleController.cancelOrderItem);

module.exports = router;
