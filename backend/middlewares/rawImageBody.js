const express = require("express");
const { MAX_IMAGE_BYTES } = require("../services/productImage.service");

// Product photo uploads are a raw binary body (image/jpeg or image/png; no multipart dependency), one
// photo per request, with no size limit. The real type is re-checked by magic bytes in
// productImage.service.js. Body errors get a JSON response instead of Express's default HTML page.
module.exports = (req, res, next) =>
  express.raw({ type: ["image/jpeg", "image/png"], limit: MAX_IMAGE_BYTES })(req, res, (err) => {
    if (err) return res.status(err.status || 400).json({ success: false, message: err.message });
    return next();
  });
