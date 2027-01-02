const fs = require("fs");
const path = require("path");
const { Product } = require("../models");
const sequelize = require("../config/db");
const logger = require("../helper/logger");
const { UPLOAD_ROOT } = require("../config/afterService");
const { validateStagedFiles, removeStagedFiles, streamStoredFile } = require("./afterService.service");

// The single PDF attached to a SOFTWARE product. middlewares/softwarePdfUpload.js stages the upload
// under a random UUID name; it is checked here and moved to <UPLOAD_DIR>/software/<pdfKey>.pdf.

const PDF_DIR = path.join(UPLOAD_ROOT, "software");
const MAX_PDF_BYTES = 50 * 1024 * 1024;
const PDF_KEY_RE = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

const httpError = (message, statusCode) => Object.assign(new Error(message), { statusCode });
const pdfPath = (pdfKey) => path.join(PDF_DIR, `${path.basename(pdfKey)}.pdf`);

const serializePdf = (p) => (p.pdfKey ? { key: p.pdfKey, name: p.pdfName, sizeBytes: p.pdfSize } : null);

const deletePdfFile = async (pdfKey) => {
  try {
    await fs.promises.unlink(pdfPath(pdfKey));
  } catch (err) {
    if (err.code !== "ENOENT") logger.error(`Failed to delete software PDF ${pdfKey}: ${err.message}`);
  }
};

/** Writes the PDF columns (null clears them) and, once committed, deletes the previous file. */
const savePdfFields = async (productId, fields) => {
  const { product, oldKey } = await sequelize.transaction(async (transaction) => {
    // Locked so two simultaneous uploads each see, and clean up, the file they replace.
    const row = await Product.findByPk(productId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!row) throw httpError("Product not found", 404);
    const previous = row.pdfKey;
    await row.update(fields, { transaction });
    return { product: row, oldKey: previous };
  });
  if (oldKey) await deletePdfFile(oldKey);
  return serializePdf(product);
};

/** Sets (or replaces) the PDF from multer's staged file. */
const setPdf = async (productId, file) => {
  if (!file) throw httpError("Choose a PDF file", 400);
  let pdfKey = null;
  try {
    const [valid] = await validateStagedFiles([file]);
    await fs.promises.mkdir(PDF_DIR, { recursive: true });
    const key = path.basename(valid.storedName, ".pdf");
    await fs.promises.rename(valid.stagedPath, pdfPath(key));
    pdfKey = key;
    return await savePdfFields(productId, { pdfKey: key, pdfName: valid.originalName, pdfSize: valid.sizeBytes });
  } catch (err) {
    if (pdfKey) await deletePdfFile(pdfKey);
    else await removeStagedFiles([file]);
    throw err;
  }
};

const removePdf = (productId) => savePdfFields(productId, { pdfKey: null, pdfName: null, pdfSize: null });

/** The active software item a public PDF link belongs to, or null. */
const findByPdfKey = (pdfKey) =>
  PDF_KEY_RE.test(pdfKey) ? Product.findOne({ where: { pdfKey, productType: "SOFTWARE", isActive: true } }) : null;

/** Opens in the browser's PDF viewer (inline) under its original name. */
const streamPdf = (res, product) =>
  streamStoredFile(res, {
    filePath: pdfPath(product.pdfKey),
    extension: "pdf",
    originalName: product.pdfName,
    disposition: "inline",
  });

module.exports = { MAX_PDF_BYTES, serializePdf, setPdf, removePdf, findByPdfKey, streamPdf };
