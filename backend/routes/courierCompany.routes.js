const express = require("express");
const router = express.Router();
const authenticate = require("../middlewares/authenticate");
const emitOnSuccess = require("../middlewares/emitOnSuccess");
const authorize = require("../middlewares/authorize");
const courierCompanyController = require("../controllers/courierCompany.controller");

// Realtime: emit these events after a write succeeds (see middlewares/emitOnSuccess.js).
const realtime = emitOnSuccess("courier_company", ["courier:changed"]);

// Read is available to anyone with access to the couriers module (they need the list to pick a
// company on a courier record); create/update/delete are Admin-only via the seeded permission
// defaults for this route (see server.js#ensureAllRoutesAndPermissions).
router.get("/", authenticate, authorize("/couriers-companies", "read"), courierCompanyController.getCourierCompanies);
router.post("/", authenticate, authorize("/couriers-companies", "create"), realtime("created"), courierCompanyController.createCourierCompany);
router.put("/:id", authenticate, authorize("/couriers-companies", "update"), realtime("updated"), courierCompanyController.updateCourierCompany);
router.delete("/:id", authenticate, authorize("/couriers-companies", "delete"), realtime("deleted"), courierCompanyController.deleteCourierCompany);

module.exports = router;
