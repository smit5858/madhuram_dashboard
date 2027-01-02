const fs = require("fs");
const crypto = require("crypto");
const multer = require("multer");
const { STAGING_DIR, getExtension } = require("../services/afterService.service");
const { MAX_PDF_BYTES } = require("../services/softwarePdf.service");

// Multipart upload of a software item's PDF: one file, field name "file", max 50 MB. Staged under a
// random name like After Service files (see afterServiceUpload.js); the %PDF signature is checked in
// softwarePdf.service.js before the file is kept.
const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => {
      fs.promises
        .mkdir(STAGING_DIR, { recursive: true })
        .then(() => cb(null, STAGING_DIR))
        .catch((err) => cb(err));
    },
    filename: (req, file, cb) => cb(null, `${crypto.randomUUID()}.pdf`),
  }),
  defParamCharset: "utf8",
  limits: { files: 1, fileSize: MAX_PDF_BYTES },
  fileFilter: (req, file, cb) =>
    getExtension(file.originalname) === "pdf" ? cb(null, true) : cb(new Error("Only PDF files are allowed")),
}).single("file");

const MULTER_MESSAGES = {
  LIMIT_FILE_SIZE: "PDF must be 50 MB or smaller",
  LIMIT_FILE_COUNT: "Only one PDF can be uploaded",
  LIMIT_UNEXPECTED_FILE: "Only one PDF can be uploaded",
};

module.exports = (req, res, next) =>
  upload(req, res, (err) => {
    if (!err) return next();
    return res
      .status(err.code === "LIMIT_FILE_SIZE" ? 413 : 400)
      .json({ success: false, message: MULTER_MESSAGES[err.code] || err.message || "Upload failed" });
  });
