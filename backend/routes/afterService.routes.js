const express = require("express");
const router = express.Router();
const authenticate = require("../middlewares/authenticate");
const emitOnSuccess = require("../middlewares/emitOnSuccess");
const authorize = require("../middlewares/authorize");
const afterServiceUpload = require("../middlewares/afterServiceUpload");
const afterServiceController = require("../controllers/afterService.controller");

// Realtime: emit these events after a write succeeds (see middlewares/emitOnSuccess.js).
const realtime = emitOnSuccess("after_service", ["afterServices:changed"]);

const ROUTE_PATH = "/after-services";

// Public: customers open these links from WhatsApp without logging in. Access is granted by the
// signed, expiring token in the URL (see getShareLinks).
router.get("/shared/:token/:name", afterServiceController.downloadSharedFile);

router.get("/", authenticate, authorize(ROUTE_PATH, "read"), afterServiceController.getAfterServices);
// authenticate/authorize run before multer, so an unauthorized request is rejected before any
// file bytes are written to disk.
router.post("/", authenticate, authorize(ROUTE_PATH, "create"), afterServiceUpload, realtime("created"), afterServiceController.createAfterService);
router.get("/:id", authenticate, authorize(ROUTE_PATH, "read"), afterServiceController.getAfterServiceById);
router.patch("/:id", authenticate, authorize(ROUTE_PATH, "update"), realtime("updated"), afterServiceController.updateAfterService);
router.delete("/:id", authenticate, authorize(ROUTE_PATH, "delete"), realtime("deleted"), afterServiceController.deleteAfterService);

router.post("/:id/files", authenticate, authorize(ROUTE_PATH, "update"), afterServiceUpload, realtime("files_added"), afterServiceController.addFiles);
router.get("/:id/share-links", authenticate, authorize(ROUTE_PATH, "read"), afterServiceController.getShareLinks);
router.get("/:id/files/:fileId/download", authenticate, authorize(ROUTE_PATH, "read"), afterServiceController.downloadFile);
router.delete("/:id/files/:fileId", authenticate, authorize(ROUTE_PATH, "update"), realtime("file_deleted"), afterServiceController.deleteFile);

module.exports = router;
