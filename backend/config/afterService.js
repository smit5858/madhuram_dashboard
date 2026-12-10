const path = require("path");

// After Service documents (firmware/dumps, PDFs, images, archives sent to a customer after their
// module/board is serviced). Everything that decides what may be uploaded lives here so the list is
// easy to extend — add an entry to ALLOWED_FILE_TYPES and both the upload check and the frontend
// (which mirrors this list in shared/constants/afterServiceFiles.ts) pick it up.
//
// `mime` is what we send back when serving the file — the client-supplied Content-Type is never
// trusted. `signatures` are magic-byte prefixes ({ offset, bytes }); a file must match at least one.
// Types without a reliable signature (.bin/.hex/.ori/.mod/.txt) are checked by extension + size only.
const SIG = {
  PDF: [{ offset: 0, bytes: [0x25, 0x50, 0x44, 0x46] }], // %PDF
  JPEG: [{ offset: 0, bytes: [0xff, 0xd8, 0xff] }],
  PNG: [{ offset: 0, bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] }],
  // RIFF....WEBP — two checks that must both hold, handled by `allOf` below.
  WEBP: [{ allOf: [{ offset: 0, bytes: [0x52, 0x49, 0x46, 0x46] }, { offset: 8, bytes: [0x57, 0x45, 0x42, 0x50] }] }],
  // PK\x03\x04 (normal), PK\x05\x06 (empty archive), PK\x07\x08 (spanned). .docx/.xlsx are zip containers.
  ZIP: [
    { offset: 0, bytes: [0x50, 0x4b, 0x03, 0x04] },
    { offset: 0, bytes: [0x50, 0x4b, 0x05, 0x06] },
    { offset: 0, bytes: [0x50, 0x4b, 0x07, 0x08] },
  ],
  OLE: [{ offset: 0, bytes: [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1] }], // legacy .doc/.xls
  RAR: [{ offset: 0, bytes: [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07] }], // Rar!\x1a\x07 (v4 and v5)
  SEVEN_Z: [{ offset: 0, bytes: [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c] }],
  EXE: [{ offset: 0, bytes: [0x4d, 0x5a] }], // MZ (Windows PE)
};

/** category drives the icon/preview behaviour: only "image" and "pdf" may be previewed inline. */
const ALLOWED_FILE_TYPES = {
  // Firmware / dumps — no reliable signature
  bin: { category: "firmware", mime: "application/octet-stream" },
  hex: { category: "firmware", mime: "application/octet-stream" },
  ori: { category: "firmware", mime: "application/octet-stream" },
  mod: { category: "firmware", mime: "application/octet-stream" },
  // Documents
  pdf: { category: "pdf", mime: "application/pdf", signatures: SIG.PDF },
  txt: { category: "document", mime: "text/plain; charset=utf-8" },
  doc: { category: "document", mime: "application/msword", signatures: SIG.OLE },
  docx: { category: "document", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", signatures: SIG.ZIP },
  xls: { category: "document", mime: "application/vnd.ms-excel", signatures: SIG.OLE },
  xlsx: { category: "document", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", signatures: SIG.ZIP },
  // Images
  jpg: { category: "image", mime: "image/jpeg", signatures: SIG.JPEG },
  jpeg: { category: "image", mime: "image/jpeg", signatures: SIG.JPEG },
  png: { category: "image", mime: "image/png", signatures: SIG.PNG },
  webp: { category: "image", mime: "image/webp", signatures: SIG.WEBP },
  // Archives — stored as-is, never extracted
  zip: { category: "archive", mime: "application/zip", signatures: SIG.ZIP },
  rar: { category: "archive", mime: "application/vnd.rar", signatures: SIG.RAR },
  "7z": { category: "archive", mime: "application/x-7z-compressed", signatures: SIG.SEVEN_Z },
  // Applications / installers — stored and served as downloads only, never executed or previewed
  exe: { category: "application", mime: "application/octet-stream", signatures: SIG.EXE },
  msi: { category: "application", mime: "application/octet-stream", signatures: SIG.OLE },
  apk: { category: "application", mime: "application/vnd.android.package-archive", signatures: SIG.ZIP },
};

const PREVIEWABLE_CATEGORIES = ["image", "pdf"];

const positiveNumber = (value, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

// No per-file size limit by default. Set AFTER_SERVICE_MAX_FILE_MB to a positive number to cap it again.
const MAX_FILE_MB = positiveNumber(process.env.AFTER_SERVICE_MAX_FILE_MB, Infinity);

module.exports = {
  ALLOWED_FILE_TYPES,
  PREVIEWABLE_CATEGORIES,
  MAX_FILE_MB,
  MAX_FILE_BYTES: Number.isFinite(MAX_FILE_MB) ? Math.floor(MAX_FILE_MB * 1024 * 1024) : Infinity,
  MAX_FILES_PER_ENTRY: positiveNumber(process.env.AFTER_SERVICE_MAX_FILES, 20),
  TITLE_MAX_LENGTH: 200,
  DESCRIPTION_MAX_LENGTH: 10000,
  // How long a WhatsApp download link keeps working (jsonwebtoken format: "30d", "12h", ...).
  SHARE_LINK_EXPIRY: process.env.AFTER_SERVICE_SHARE_LINK_EXPIRY || "30d",
  // Optional public address of this backend as customers reach it (e.g. https://example.com/api).
  // When unset, the dashboard builds download links from its own VITE_APP_BASE_URL, which is usually right.
  PUBLIC_API_URL: (process.env.PUBLIC_API_URL || "").replace(/\/+$/, ""),
  // Root for runtime uploads; After Service files live in <UPLOAD_DIR>/after_services/<id>/.
  UPLOAD_ROOT: path.resolve(process.env.UPLOAD_DIR || path.join(__dirname, "../uploads")),
};
