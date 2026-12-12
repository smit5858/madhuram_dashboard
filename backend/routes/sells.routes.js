const express = require("express");
const router = express.Router();
const authenticate = require("../middlewares/authenticate");
const emitOnSuccess = require("../middlewares/emitOnSuccess");
const { BUNDLES } = require("../helper/realtimeEvents");
const authorize = require("../middlewares/authorize");
const authorizeAny = require("../middlewares/authorizeAny");
const saleController = require("../controllers/sells.controller");

// Realtime: emit these events after a write succeeds (see middlewares/emitOnSuccess.js).
const realtime = emitOnSuccess("sale", ["sales:updated", ...BUNDLES.saleRipple]);
// Serial review changes which unit is on a sale: stock lists, sale detail and courier pickers.
const serialRealtime = emitOnSuccess("sale", ["stock:changed", "sales:updated", "courier:changed", "dashboard:changed"]);
// Serial review is shared by the Sales and Courier teams (Products may read, from the unit view).
const canReadSerials = authorizeAny(["/sells", "/couriers", "/products"], "read");
const canEditSerials = authorizeAny(["/sells", "/couriers"], "update");

router.get("/", authenticate, authorize("/sells", "read"), saleController.getSales);
router.get("/export", authenticate, authorize("/sells", "read"), saleController.exportSales);
router.get("/totals", authenticate, authorize("/sells", "read"), saleController.getSellsTotals);
router.get("/daily-trend", authenticate, authorize("/sells", "read"), saleController.getSalesDailyTrend);
router.get("/serial-review/count", authenticate, authorize("/sells", "read"), saleController.getSerialReviewCount);
// Gated on "update" only (never "create") — same permission as every other add/edit-line-item
// action below (addSaleItem, updateSaleItem, payments), regardless of whether this is backing a
// brand-new sale still being composed or an existing one being edited.
router.post("/quick-add-product", authenticate, authorize("/sells", "update"), emitOnSuccess("product", ["stock:changed"])("product_created"), saleController.quickAddProduct);
router.post("/", authenticate, authorize("/sells", "create"), realtime("created", ["sales:created", ...BUNDLES.saleRipple]), saleController.createSale);
router.get("/:id", authenticate, authorize("/sells", "read"), saleController.getSaleById);
router.put("/:id", authenticate, authorize("/sells", "update"), realtime("updated"), saleController.updateSale);
router.delete("/:id", authenticate, authorize("/sells", "delete"), realtime("cancelled", ["sales:cancelled", ...BUNDLES.saleRipple]), saleController.deleteSale);
// Cancel uses the same "delete" permission the Cancel Sale action has always required.
router.get("/:id/cancel-preview", authenticate, authorize("/sells", "delete"), saleController.getCancelPreview);
router.patch("/:id/cancel", authenticate, authorize("/sells", "delete"), realtime("cancelled", ["sales:cancelled", ...BUNDLES.saleRipple]), saleController.cancelSale);

router.get("/:id/invoice.pdf", authenticate, authorize("/sells", "read"), saleController.getSaleInvoicePdf);
router.get("/:id/payments",authenticate, authorize("/sells", "read"), saleController.getPayments);
router.post("/:id/payments", authenticate, authorize("/sells", "update"), realtime("payment_added", [...BUNDLES.payment]), saleController.recordPayment);
router.put("/:id/payments/:paymentId", authenticate, authorize("/sells", "update"), realtime("payment_updated", [...BUNDLES.payment]), saleController.updatePayment);
router.delete("/:id/payments/:paymentId", authenticate, authorize("/sells", "update"), realtime("payment_deleted", [...BUNDLES.payment]), saleController.deletePayment);
router.post("/:id/items", authenticate, authorize("/sells", "update"), realtime("item_added"), saleController.addSaleItem);
router.put("/:id/items/:itemId", authenticate, authorize("/sells", "update"), realtime("item_updated"), saleController.updateSaleItem);
router.post("/:id/items/:itemId/return", authenticate, authorize("/sells", "update"), realtime("item_returned"), saleController.returnOrderItem);
router.post("/:id/items/:itemId/swap", authenticate, authorize("/sells", "update"), realtime("item_swapped"), saleController.swapSaleItem);
router.post("/:id/items/:itemId/cancel", authenticate, authorize("/sells", "update"), realtime("item_cancelled"), saleController.cancelOrderItem);

router.get("/:id/serials", authenticate, canReadSerials, saleController.getSaleSerials);
router.post("/:id/items/:itemId/serials/fill", authenticate, canEditSerials, serialRealtime("serial_filled"), saleController.fillSaleSerials);
router.post("/:id/items/:itemId/serials/:unitId/confirm", authenticate, canEditSerials, serialRealtime("serial_confirmed"), saleController.confirmSaleSerial);
router.post("/:id/items/:itemId/serials/:unitId/swap", authenticate, canEditSerials, serialRealtime("serial_swapped"), saleController.swapSaleSerial);

module.exports = router;
