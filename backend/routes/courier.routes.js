const express = require("express");
const router = express.Router();
const authenticate = require("../middlewares/authenticate");
const emitOnSuccess = require("../middlewares/emitOnSuccess");
const authorize = require("../middlewares/authorize");
const { requireCourierListAccess } = require("../helper/courierDirectionAuth");
const courierController = require("../controllers/courier.controller");
const courierChargeController = require("../controllers/courierCharge.controller");

// Realtime: emit these events after a write succeeds (see middlewares/emitOnSuccess.js).
const realtime = emitOnSuccess("courier", ["courier:changed", "sales:updated", "stock:changed", "accounts:changed", "dashboard:changed"]);

// Outgoing and Incoming Courier are independently permissioned (see
// helper/courierDirectionAuth.js) even though they share this one router — list/export gate on
// the requested direction; :id-scoped mutations gate on the fetched record's own direction
// (checked inline in the controller, since the direction isn't known before the fetch).
router.get("/", authenticate, requireCourierListAccess("read"), courierController.getCouriers);
router.get("/export", authenticate, requireCourierListAccess("read"), courierController.exportCouriers);
// Must stay ahead of GET/PUT "/:id" below — otherwise "charge" would be captured as an :id.
// Courier Charge is Outgoing-only by nature (it only ever sums Outgoing, non-free charges).
router.get("/totals", authenticate, authorize("/couriers", "read"), courierController.getCourierTotals);
router.get("/daily-trend", authenticate, authorize("/couriers", "read"), courierController.getCourierDailyTrend);
router.get("/charge", authenticate, authorize("/couriers", "read"), courierChargeController.getCurrentCourierCharge);
router.put("/charge", authenticate, authorize("/couriers", "update"), emitOnSuccess("courier_charge", ["courier:changed", "dashboard:changed"])("charge_updated"), courierChargeController.setCurrentCourierCharge);
// Role-checked inline in the controller (Admin, or the Courier-role user "Vraj" specifically) —
// independent of canUpdate, same pattern as income.controller.js's update-balance route.
router.put("/charge/reset", authenticate, emitOnSuccess("courier_charge", ["courier:changed", "dashboard:changed"])("charge_reset"), courierChargeController.resetCurrentCourierCharge);
router.get("/:id", authenticate, courierController.getCourierById);
// Serial-number data for the Courier view/edit modals — courier-scoped, so no Sells/Products access needed.
router.get("/:id/serials", authenticate, courierController.getCourierSerials);
router.post("/", authenticate, realtime("created"), courierController.createCourier);
router.put("/:id", authenticate, realtime("updated"), courierController.updateCourier);
// Sale-wide status update for a multi-product shipment (see Couriers.tsx's grouped entry Truck
// action) — scoped to saleId (not shipmentGroupId) so a Ship Available Products split still lands
// on one Courier entry. The two-segment path can't collide with "/:id" above regardless of route order.
router.put("/sale/:saleId", authenticate, realtime("updated"), courierController.updateCourierBySale);
// Courier came back undelivered after Out for Delivery — restores stock (Admin / Courier only).
router.post("/:id/delivery-failed", authenticate, realtime("updated"), courierController.markDeliveryFailed);
// Shipment-type splitting only ever applies to Outgoing shipment groups.
router.put("/:id/shipment-type", authenticate, authorize("/couriers", "update"), realtime("shipment_type_changed"), courierController.updateShipmentType);
router.put("/:id/done", authenticate, authorize("/couriers/incoming", "update"), realtime("completed"), courierController.completeIncomingCourier);
router.delete("/:id", authenticate, realtime("deleted"), courierController.deleteCourier);
// Sale-wide delete for a multi-product shipment — same two-segment-path rationale as the PUT above.
router.delete("/sale/:saleId", authenticate, realtime("deleted"), courierController.deleteCourierBySale);

module.exports = router;
