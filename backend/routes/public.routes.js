const express = require("express");
const router = express.Router();
const productController = require("../controllers/product.controller");

// Public — no login. Customers open these from a shared product link. Only published, active
// products are served (see product.controller.js#findPublishedProduct), and only customer-safe fields.
// Share link put in WhatsApp messages: preview tags (cover photo, name, price) + redirect to the page.
router.get("/p/:shareKey", productController.getPublicProductLinkPreview);
router.get("/p/:shareKey/:slug", productController.getPublicProductLinkPreview);
router.get("/products/:shareKey", productController.getPublicProduct);
router.get("/products/:shareKey/images/:imageId", productController.getPublicProductImage);
// Images embedded in product descriptions (random, unguessable keys).
router.get("/product-media/:mediaKey", productController.getPublicDescriptionMedia);
// PDF attached to a software item (random, unguessable key).
router.get("/software-pdf/:pdfKey", productController.getPublicSoftwarePdf);
router.get("/software-pdf/:pdfKey/:name", productController.getPublicSoftwarePdf);

module.exports = router;
