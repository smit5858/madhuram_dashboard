const express = require("express");
const router = express.Router();
const authenticate = require("../middlewares/authenticate");
const emitOnSuccess = require("../middlewares/emitOnSuccess");
const authorize = require("../middlewares/authorize");
const requireProductType = require("../middlewares/requireProductType");
const rawImageBody = require("../middlewares/rawImageBody");
const softwarePdfUpload = require("../middlewares/softwarePdfUpload");
const authorizeAny = require("../middlewares/authorizeAny");
const productController = require("../controllers/product.controller");

// Realtime: emit these events after a write succeeds (see middlewares/emitOnSuccess.js).
const realtime = emitOnSuccess("software", ["stock:changed", "dashboard:changed"]);

// Software page: same product handlers as /products, but guarded by the "/software" permission
// and limited to SOFTWARE products only.
const softwareOnly = requireProductType("SOFTWARE");

router.get("/", authenticate, authorize("/software", "read"), productController.getSoftwareProducts);
// Share card PDF + photos — same handlers as /products, so a /software permission is enough to share.
router.get("/:id/share.pdf", authenticate, authorize("/software", "read"), softwareOnly, productController.getProductSharePdf);
router.post("/description-media", authenticate, authorizeAny(["/software"], ["create", "update"]), rawImageBody, productController.uploadDescriptionMedia);
router.put("/:id/publish", authenticate, authorize("/software", "update"), softwareOnly, realtime("published"), productController.setProductPublished);
router.get("/:id/images/:imageId", authenticate, authorize("/software", "read"), softwareOnly, productController.getProductImage);
router.post("/:id/images", authenticate, authorize("/software", "update"), softwareOnly, rawImageBody, realtime("image_added", ["stock:changed"]), productController.uploadProductImage);
router.put("/:id/images/:imageId/cover", authenticate, authorize("/software", "update"), softwareOnly, realtime("image_updated", ["stock:changed"]), productController.setProductCoverImage);
router.delete("/:id/images/:imageId", authenticate, authorize("/software", "update"), softwareOnly, realtime("image_deleted", ["stock:changed"]), productController.deleteProductImage);
// The item's single PDF (max 50 MB), shared with customers through /public/software-pdf/<key>.
router.post("/:id/pdf", authenticate, authorize("/software", "update"), softwareOnly, softwarePdfUpload, realtime("pdf_updated", ["stock:changed"]), productController.uploadSoftwarePdf);
router.delete("/:id/pdf", authenticate, authorize("/software", "update"), softwareOnly, realtime("pdf_deleted", ["stock:changed"]), productController.deleteSoftwarePdf);
router.get("/:id", authenticate, authorize("/software", "read"), softwareOnly, productController.getProductById);
router.post("/", authenticate, authorize("/software", "create"), softwareOnly, realtime("created"), productController.createProduct);
router.put("/:id", authenticate, authorize("/software", "update"), softwareOnly, realtime("updated"), productController.updateProduct);
router.delete("/:id", authenticate, authorize("/software", "delete"), softwareOnly, realtime("deleted"), productController.deleteProduct);

module.exports = router;
