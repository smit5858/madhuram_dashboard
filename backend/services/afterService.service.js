const fs = require("fs");
const path = require("path");
const { AfterServiceFile } = require("../models");
const logger = require("../helper/logger");
const { ALLOWED_FILE_TYPES, PREVIEWABLE_CATEGORIES, UPLOAD_ROOT } = require("../config/afterService");

// File storage + validation for After Services. Files are written by
// middlewares/afterServiceUpload.js into STAGING_DIR, checked here, then moved into
// <UPLOAD_DIR>/after_services/<id>/ in the same transaction that creates their DB rows. Uploaded
// files are never executed or extracted — archives are stored byte-for-byte.

const BASE_DIR = path.join(UPLOAD_ROOT, "after_services");
const STAGING_DIR = path.join(BASE_DIR, "_staging");
const HEADER_BYTES = 16;

const httpError = (message, statusCode) => Object.assign(new Error(message), { statusCode });

/** Lower-cased extension without the dot ("" if none). */
const getExtension = (fileName) => path.extname(String(fileName || "")).slice(1).toLowerCase();

const entryDir = (afterServiceId) => path.join(BASE_DIR, String(Number(afterServiceId)));

/** Absolute path of a stored file. storedName is always our own UUID + extension; basename() is a
 *  second guard so a tampered row can never point outside the entry folder. */
const storedFilePath = (afterServiceId, storedName) => path.join(entryDir(afterServiceId), path.basename(storedName));

/** Display name only (never used on disk): drops any client-side folder path and control
 *  characters, and caps the length at the column size while keeping the extension. */
const sanitizeOriginalName = (name) => {
  const base = String(name || "")
    .split(/[\\/]/)
    .pop()
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim();
  if (!base) return "file";
  if (base.length <= 255) return base;
  const ext = path.extname(base);
  return base.slice(0, 255 - ext.length) + ext;
};

const readHeader = async (filePath) => {
  const handle = await fs.promises.open(filePath, "r");
  try {
    const buffer = Buffer.alloc(HEADER_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, HEADER_BYTES, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
};

const matchesAt = (buf, { offset, bytes }) =>
  buf.length >= offset + bytes.length && bytes.every((b, i) => buf[offset + i] === b);

const matchesSignature = (buf, signatures) =>
  signatures.some((sig) => (sig.allOf ? sig.allOf.every((part) => matchesAt(buf, part)) : matchesAt(buf, sig)));

/** Best-effort removal of multer's staged files (after a rejected request). */
const removeStagedFiles = async (files = []) => {
  await Promise.all(files.map((f) => fs.promises.unlink(f.path).catch(() => {})));
};

/**
 * Checks every staged file by extension, emptiness and (where the type has one) magic bytes. Throws a
 * 400 naming the first offending file. Returns the file descriptors to persist.
 */
const validateStagedFiles = async (files = []) => {
  const result = [];
  for (const file of files) {
    const displayName = sanitizeOriginalName(file.originalname);
    const extension = getExtension(file.originalname);
    const type = ALLOWED_FILE_TYPES[extension];
    if (!type) throw httpError(`"${displayName}" is not an allowed file type`, 400);
    if (!file.size) throw httpError(`"${displayName}" is empty`, 400);
    if (type.signatures) {
      const header = await readHeader(file.path);
      if (!matchesSignature(header, type.signatures)) {
        throw httpError(`"${displayName}" does not look like a valid .${extension} file`, 400);
      }
    }
    result.push({
      stagedPath: file.path,
      storedName: path.basename(file.path), // multer already named it <uuid>.<ext>
      originalName: displayName,
      mimeType: type.mime,
      extension,
      sizeBytes: file.size,
    });
  }
  return result;
};

/**
 * Creates the DB rows for validated files and moves them from staging into the entry folder. Must
 * run inside the caller's transaction: if a move fails, the files already moved are deleted and
 * the error is rethrown so the transaction rolls back (no row ever points at a missing file).
 */
const persistFiles = async (afterServiceId, validatedFiles, { transaction }) => {
  if (!validatedFiles.length) return [];
  const rows = await AfterServiceFile.bulkCreate(
    validatedFiles.map((f) => ({
      afterServiceId,
      originalName: f.originalName,
      storedName: f.storedName,
      mimeType: f.mimeType,
      extension: f.extension,
      sizeBytes: f.sizeBytes,
    })),
    { transaction }
  );

  const dir = entryDir(afterServiceId);
  await fs.promises.mkdir(dir, { recursive: true });
  const moved = [];
  try {
    for (const f of validatedFiles) {
      const target = storedFilePath(afterServiceId, f.storedName);
      await fs.promises.rename(f.stagedPath, target);
      moved.push(target);
    }
  } catch (err) {
    await Promise.all(moved.map((p) => fs.promises.unlink(p).catch(() => {})));
    throw err;
  }
  return rows;
};

const deleteStoredFile = async (afterServiceId, storedName) => {
  try {
    await fs.promises.unlink(storedFilePath(afterServiceId, storedName));
  } catch (err) {
    if (err.code !== "ENOENT") logger.error(`Failed to delete After Service file ${afterServiceId}/${storedName}: ${err.message}`);
  }
};

const categoryOf = (extension) => ALLOWED_FILE_TYPES[extension]?.category || "other";
const isPreviewable = (extension) => PREVIEWABLE_CATEGORIES.includes(categoryOf(extension));

const serializeFile = (row) => ({
  id: row.id,
  originalName: row.originalName,
  extension: row.extension,
  mimeType: row.mimeType,
  sizeBytes: row.sizeBytes,
  category: categoryOf(row.extension),
  previewable: isPreviewable(row.extension),
  createdAt: row.createdAt,
});

/** RFC 6266 Content-Disposition with an ASCII fallback plus the exact UTF-8 name (filename*). */
const contentDisposition = (type, fileName) => {
  const fallback = fileName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `${type}; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
};

/**
 * Streams a file from disk. The Content-Type always comes from our own config, and nosniff stops the
 * browser from second-guessing it. Also used for software PDFs (softwarePdf.service.js).
 */
const streamStoredFile = async (res, { filePath, extension, originalName, disposition = "attachment" }) => {
  let stat;
  try {
    stat = await fs.promises.stat(filePath);
  } catch {
    return res.status(404).json({ success: false, message: "File not found" });
  }

  res.set({
    "Content-Type": ALLOWED_FILE_TYPES[extension]?.mime || "application/octet-stream",
    "Content-Length": String(stat.size),
    "Content-Disposition": contentDisposition(disposition, originalName),
    "X-Content-Type-Options": "nosniff",
  });

  const stream = fs.createReadStream(filePath);
  stream.on("error", (err) => {
    logger.error(`Failed to stream file ${filePath}: ${err.message}`);
    if (!res.headersSent) res.status(500).json({ success: false, message: "Failed to read file" });
    else res.destroy(err);
  });
  return stream.pipe(res);
};

const streamFile = (res, fileRow) =>
  streamStoredFile(res, {
    filePath: storedFilePath(fileRow.afterServiceId, fileRow.storedName),
    extension: fileRow.extension,
    originalName: fileRow.originalName,
  });

module.exports = {
  STAGING_DIR,
  getExtension,
  removeStagedFiles,
  validateStagedFiles,
  persistFiles,
  deleteStoredFile,
  serializeFile,
  streamFile,
  streamStoredFile,
};
