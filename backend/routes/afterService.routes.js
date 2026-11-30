const express = require("express");
const router = express.Router();
const authenticate = require("../middlewares/authenticate");
const authorize = require("../middlewares/authorize");
const afterServiceUpload = require("../middlewares/afterServiceUpload");
const afterServiceController = require("../controllers/afterService.controller");

const ROUTE_PATH = "/after-services";

router.get("/", authenticate, authorize(ROUTE_PATH, "read"), afterServiceController.getAfterServices);
// authenticate/authorize run before multer, so an unauthorized request is rejected before any
// file bytes are written to disk.
router.post("/", authenticate, authorize(ROUTE_PATH, "create"), afterServiceUpload, afterServiceController.createAfterService);
router.get("/:id", authenticate, authorize(ROUTE_PATH, "read"), afterServiceController.getAfterServiceById);
router.patch("/:id", authenticate, authorize(ROUTE_PATH, "update"), afterServiceController.updateAfterService);
router.delete("/:id", authenticate, authorize(ROUTE_PATH, "delete"), afterServiceController.deleteAfterService);

router.post("/:id/files", authenticate, authorize(ROUTE_PATH, "update"), afterServiceUpload, afterServiceController.addFiles);
router.get("/:id/files/:fileId/download", authenticate, authorize(ROUTE_PATH, "read"), afterServiceController.downloadFile);
router.delete("/:id/files/:fileId", authenticate, authorize(ROUTE_PATH, "update"), afterServiceController.deleteFile);

module.exports = router;
