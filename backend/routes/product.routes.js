const express = require("express");
const router = express.Router();
const authenticate = require("../middlewares/authenticate");
const authorize = require("../middlewares/authorize");
const productController = require("../controllers/product.controller");
const rawImageBody = require("../middlewares/rawImageBody");

router.get("/", authenticate, authorize("/products", "read"), productController.getProducts);
// Declared before /:id so "export" is never swallowed by the param route.
router.get("/export", authenticate, authorize("/products", "read"), productController.exportProducts);
router.get("/:id/share.pdf", authenticate, authorize("/products", "read"), productController.getProductSharePdf);

// Product photos (stored in the DB, up to 4 per product) — see middlewares/rawImageBody.js.
router.get("/:id/images/:imageId", authenticate, authorize("/products", "read"), productController.getProductImage);
router.post("/:id/images", authenticate, authorize("/products", "update"), rawImageBody, productController.uploadProductImage);
router.put("/:id/images/:imageId/cover", authenticate, authorize("/products", "update"), productController.setProductCoverImage);
router.delete("/:id/images/:imageId", authenticate, authorize("/products", "update"), productController.deleteProductImage);
router.get("/:id",authenticate, authorize("/products", "read"), productController.getProductById);
router.post("/", authenticate, authorize("/products", "create"), productController.createProduct);
router.put("/:id", authenticate, authorize("/products", "update"), productController.updateProduct);
router.delete("/:id", authenticate, authorize("/products", "delete"), productController.deleteProduct);

module.exports = router;
