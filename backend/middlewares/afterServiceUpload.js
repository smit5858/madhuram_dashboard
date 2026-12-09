const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const multer = require("multer");
const { ALLOWED_FILE_TYPES, MAX_FILE_BYTES, MAX_FILE_MB, MAX_FILES_PER_ENTRY } = require("../config/afterService");
const { STAGING_DIR, getExtension } = require("../services/afterService.service");

// Multipart upload for After Service files (field name "files", up to MAX_FILES_PER_ENTRY per
// request). Files are streamed to a staging folder under a random name — never the original
// filename — and only moved into <UPLOAD_DIR>/after_services/<id>/ by afterService.service.js
// after the magic-byte check passes and the DB rows are committed. Multer removes any partially
// written files itself when it aborts with an error.
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    fs.promises
      .mkdir(STAGING_DIR, { recursive: true })
      .then(() => cb(null, STAGING_DIR))
      .catch((err) => cb(err));
  },
  filename: (req, file, cb) => cb(null, `${crypto.randomUUID()}.${getExtension(file.originalname)}`),
});

const httpError = (message, statusCode) => Object.assign(new Error(message), { statusCode });

const upload = multer({
  storage,
  // Filenames sent by browsers are UTF-8; multer's default (latin1) would mangle e.g. "ગુજરાતી.pdf".
  defParamCharset: "utf8",
  limits: {
    fileSize: MAX_FILE_BYTES,
    files: MAX_FILES_PER_ENTRY,
    fields: 10,
    fieldSize: 100 * 1024,
  },
  fileFilter: (req, file, cb) => {
    if (!ALLOWED_FILE_TYPES[getExtension(file.originalname)]) {
      return cb(httpError(`"${path.basename(file.originalname)}" is not an allowed file type`, 400));
    }
    return cb(null, true);
  },
}).array("files", MAX_FILES_PER_ENTRY);

const MULTER_MESSAGES = {
  LIMIT_FILE_SIZE: Number.isFinite(MAX_FILE_MB) ? `Each file must be ${MAX_FILE_MB} MB or smaller` : "File is too large",
  LIMIT_FILE_COUNT: `You can upload at most ${MAX_FILES_PER_ENTRY} files at a time`,
  LIMIT_UNEXPECTED_FILE: `You can upload at most ${MAX_FILES_PER_ENTRY} files at a time`,
};

module.exports = (req, res, next) =>
  upload(req, res, (err) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) {
      const statusCode = err.code === "LIMIT_FILE_SIZE" ? 413 : 400;
      return res.status(statusCode).json({ success: false, message: MULTER_MESSAGES[err.code] || err.message });
    }
    return res.status(err.statusCode || 400).json({ success: false, message: err.message || "Upload failed" });
  });
