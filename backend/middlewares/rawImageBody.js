const express = require("express");
const { MAX_IMAGE_BYTES } = require("../services/productImage.service");

// Product photo uploads are a raw binary body (image/jpeg or image/png; no multipart dependency), one
// photo per request. The real type is re-checked by magic bytes in productImage.service.js. Oversized
// bodies get a JSON 413 instead of Express's default HTML error page.
module.exports = (req, res, next) =>
  express.raw({ type: ["image/jpeg", "image/png"], limit: MAX_IMAGE_BYTES })(req, res, (err) => {
    if (err) return res.status(err.status || 400).json({ success: false, message: err.type === "entity.too.large" ? "Image must be 5 MB or smaller" : err.message });
    return next();
  });
