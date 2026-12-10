const { Op } = require("sequelize");
const sequelize = require("../config/db");
const { AfterService, AfterServiceFile, User } = require("../models");
const { TITLE_MAX_LENGTH, DESCRIPTION_MAX_LENGTH, MAX_FILES_PER_ENTRY, SHARE_LINK_EXPIRY, PUBLIC_API_URL } = require("../config/afterService");
const { generateFileShareToken, verifyFileShareToken } = require("../helper/token");
const { removeStagedFiles, validateStagedFiles, persistFiles, deleteStoredFile, serializeFile, streamFile } = require("../services/afterService.service");

const errorResponse = (res, err) => res.status(err.statusCode || 500).json({ success: false, message: err.message });
const httpError = (message, statusCode) => Object.assign(new Error(message), { statusCode });

const NOT_FOUND = "After Service not found";

const BASE_INCLUDE = [{ model: User, as: "creator", attributes: ["id", "name"] }];
const FILE_INCLUDE = { model: AfterServiceFile, as: "files" };
const FILE_ORDER = [[FILE_INCLUDE, "id", "ASC"]];

const parseId = (value) => {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
};

// The file list is always included (lists are small: ≤ 20 files per message) so the Share button on
// the list page can fetch the files without a second request.
const serializeAfterService = (row) => {
  const files = row.files || [];
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    createdBy: row.createdBy,
    creator: row.creator || null,
    fileCount: files.length,
    files: files.map(serializeFile),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
};

const loadDetail = (id) => AfterService.findByPk(id, { include: [...BASE_INCLUDE, FILE_INCLUDE], order: FILE_ORDER });

const parseTitle = (value) => {
  const title = typeof value === "string" ? value.trim() : "";
  if (!title) throw httpError("Title is required", 400);
  if (title.length > TITLE_MAX_LENGTH) throw httpError(`Title must be ${TITLE_MAX_LENGTH} characters or fewer`, 400);
  return title;
};

const parseDescription = (value) => {
  if (value === undefined || value === null) return null;
  const description = String(value).replace(/\r\n/g, "\n").trim();
  if (description.length > DESCRIPTION_MAX_LENGTH) throw httpError(`Message must be ${DESCRIPTION_MAX_LENGTH} characters or fewer`, 400);
  return description || null;
};

// GET /after-services
exports.getAfterServices = async (req, res) => {
  try {
    const pageNum = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const limitNum = Math.min(Math.max(parseInt(req.query.limit, 10) || 10, 1), 100);
    const search = String(req.query.search || "").trim();
    const where = search ? { title: { [Op.like]: `%${search}%` } } : {};

    // Count and page ids separately so the files include can't skew LIMIT/OFFSET.
    const { rows: idRows, count } = await AfterService.findAndCountAll({
      where,
      attributes: ["id"],
      order: [["createdAt", "DESC"]],
      limit: limitNum,
      offset: (pageNum - 1) * limitNum,
    });
    const ids = idRows.map((r) => r.id);
    const rows = ids.length
      ? await AfterService.findAll({
          where: { id: { [Op.in]: ids } },
          include: [...BASE_INCLUDE, FILE_INCLUDE],
          order: [["createdAt", "DESC"], ...FILE_ORDER],
        })
      : [];

    return res.status(200).json({
      success: true,
      data: rows.map(serializeAfterService),
      meta: { page: pageNum, limit: limitNum, total: count, totalPages: Math.ceil(count / limitNum) || 1 },
    });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// GET /after-services/:id
exports.getAfterServiceById = async (req, res) => {
  try {
    const id = parseId(req.params.id);
    const row = id && (await loadDetail(id));
    if (!row) return res.status(404).json({ success: false, message: NOT_FOUND });
    return res.status(200).json({ success: true, data: serializeAfterService(row) });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// POST /after-services (multipart: title, description?, files[]?)
// Files are optional — the admin UI creates the message first, then uploads each file through
// POST /:id/files so it can show per-file progress.
exports.createAfterService = async (req, res) => {
  const files = req.files || [];
  try {
    const title = parseTitle(req.body.title);
    const description = parseDescription(req.body.description);
    const validated = await validateStagedFiles(files);

    const created = await sequelize.transaction(async (transaction) => {
      const row = await AfterService.create({ title, description, createdBy: req.user.id }, { transaction });
      await persistFiles(row.id, validated, { transaction });
      return row;
    });

    const detail = await loadDetail(created.id);
    return res.status(201).json({ success: true, message: "After Service created", data: serializeAfterService(detail) });
  } catch (err) {
    await removeStagedFiles(files);
    return errorResponse(res, err);
  }
};

// PATCH /after-services/:id — title / message
exports.updateAfterService = async (req, res) => {
  try {
    const id = parseId(req.params.id);
    const row = id && (await AfterService.findByPk(id));
    if (!row) return res.status(404).json({ success: false, message: NOT_FOUND });

    const updates = {};
    if (req.body.title !== undefined) updates.title = parseTitle(req.body.title);
    if (req.body.description !== undefined) updates.description = parseDescription(req.body.description);

    await row.update(updates);
    const detail = await loadDetail(id);
    return res.status(200).json({ success: true, message: "After Service updated", data: serializeAfterService(detail) });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// DELETE /after-services/:id — soft delete (paranoid)
exports.deleteAfterService = async (req, res) => {
  try {
    const id = parseId(req.params.id);
    const row = id && (await AfterService.findByPk(id));
    if (!row) return res.status(404).json({ success: false, message: NOT_FOUND });
    await row.destroy();
    return res.status(200).json({ success: true, message: "After Service deleted" });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// POST /after-services/:id/files (multipart files[])
exports.addFiles = async (req, res) => {
  const files = req.files || [];
  try {
    const id = parseId(req.params.id);
    if (!id) throw httpError(NOT_FOUND, 404);
    if (!files.length) throw httpError("No files received", 400);

    const validated = await validateStagedFiles(files);

    await sequelize.transaction(async (transaction) => {
      // Lock the row so two concurrent uploads can't both pass the per-message limit.
      const row = await AfterService.findByPk(id, { attributes: ["id"], transaction, lock: transaction.LOCK.UPDATE });
      if (!row) throw httpError(NOT_FOUND, 404);
      const existing = await AfterServiceFile.count({ where: { afterServiceId: id }, transaction });
      if (existing + validated.length > MAX_FILES_PER_ENTRY) {
        throw httpError(`A message can have at most ${MAX_FILES_PER_ENTRY} files (it already has ${existing})`, 400);
      }
      await persistFiles(id, validated, { transaction });
    });

    const detail = await loadDetail(id);
    return res.status(201).json({ success: true, message: "Files uploaded", data: serializeAfterService(detail) });
  } catch (err) {
    await removeStagedFiles(files);
    return errorResponse(res, err);
  }
};

const findEntryFile = async (idParam, fileIdParam) => {
  const id = parseId(idParam);
  const fileId = parseId(fileIdParam);
  if (!id || !fileId) return null;
  const entry = await AfterService.findByPk(id, { attributes: ["id"] });
  return entry ? AfterServiceFile.findOne({ where: { id: fileId, afterServiceId: id } }) : null;
};

// DELETE /after-services/:id/files/:fileId
exports.deleteFile = async (req, res) => {
  try {
    const file = await findEntryFile(req.params.id, req.params.fileId);
    if (!file) return res.status(404).json({ success: false, message: "File not found" });
    await file.destroy();
    await deleteStoredFile(file.afterServiceId, file.storedName);
    return res.status(200).json({ success: true, message: "File deleted" });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// GET /after-services/:id/files/:fileId/download — also what the WhatsApp Share button fetches.
exports.downloadFile = async (req, res) => {
  try {
    const file = await findEntryFile(req.params.id, req.params.fileId);
    if (!file) return res.status(404).json({ success: false, message: "File not found" });
    return streamFile(res, file);
  } catch (err) {
    return errorResponse(res, err);
  }
};

// GET /after-services/:id/share-links — one public download link per file, for the WhatsApp message.
// Links work without logging in (customers open them) and expire after SHARE_LINK_EXPIRY.
// `path` is relative to the API base: the dashboard prefixes it with the API address it already uses
// (a reverse proxy may mount this server under e.g. /api, which the server itself can't see).
// `url` is only filled in when PUBLIC_API_URL is configured, and then takes precedence.
exports.getShareLinks = async (req, res) => {
  try {
    const id = parseId(req.params.id);
    const entry = id ? await AfterService.findByPk(id, { attributes: ["id"], include: [FILE_INCLUDE], order: FILE_ORDER }) : null;
    if (!entry) return res.status(404).json({ success: false, message: NOT_FOUND });

    const data = entry.files.map((file) => {
      const token = generateFileShareToken({ e: entry.id, f: file.id }, SHARE_LINK_EXPIRY);
      const path = `/after-services/shared/${token}/${encodeURIComponent(file.originalName)}`;
      return { fileId: file.id, path, url: PUBLIC_API_URL ? `${PUBLIC_API_URL}${path}` : null };
    });
    return res.status(200).json({ success: true, data, meta: { expiresIn: SHARE_LINK_EXPIRY } });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// GET /after-services/shared/:token/:name — public (no login): the link a customer taps in WhatsApp.
// The trailing file name is only there so the link reads nicely; the signed token decides the file.
exports.downloadSharedFile = async (req, res) => {
  let payload;
  try {
    payload = verifyFileShareToken(req.params.token);
  } catch (err) {
    const expired = err && err.name === "TokenExpiredError";
    return res.status(expired ? 410 : 404).json({ success: false, message: expired ? "This download link has expired" : "File not found" });
  }
  try {
    const file = await findEntryFile(payload.e, payload.f);
    if (!file) return res.status(404).json({ success: false, message: "File not found" });
    return streamFile(res, file);
  } catch (err) {
    return errorResponse(res, err);
  }
};
