const { Op } = require("sequelize");
const sequelize = require("../config/db");
const { Complaint, ComplaintAssignee, ComplaintLog, Customer, Product, ProductMedia, User, Role, ActivityLog } = require("../models");
const richTextService = require("../services/productDescription.service");
const { canViewAllRecords } = require("../helper/permissionScope");
const { notify } = require("../services/notification.service");
const { logActivity } = require("../services/activityLog.service");

const ROUTE_PATH = "/complaints";

const CATEGORIES = ["SOFTWARE_INSTALLATION", "DEVICE_NOT_WORKING", "COURIER", "PAYMENT", "OTHER"];
const PRIORITIES = ["LOW", "MEDIUM", "HIGH", "URGENT"];
const STATUSES = ["OPEN", "IN_PROGRESS", "RESOLVED", "CLOSED"];

const STATUS_LABELS = { OPEN: "Open", IN_PROGRESS: "In Progress", RESOLVED: "Resolved", CLOSED: "Closed" };
const CATEGORY_LABELS = {
  SOFTWARE_INSTALLATION: "Software Installation",
  DEVICE_NOT_WORKING: "Device Not Working",
  COURIER: "Courier",
  PAYMENT: "Payment",
  OTHER: "Other",
};

const MAX_REASON_LENGTH = 2000;
const MAX_NOTE_LENGTH = 1000;
const MAX_ASSIGNEES = 10;
const MAX_LOG_LENGTH = 2000;
const MAX_ISSUE_NOTE_LENGTH = 1000;

// Work-log types (complaintLog.model.js). ISSUE = a blocker for Admin to solve.
const LOG_TYPES = ["WORK_UPDATE", "NOTE", "ISSUE"];

const errorResponse = (res, err) => res.status(err.statusCode || 500).json({ success: false, message: err.message });

const isAdmin = (user) => user && user.roleName === "Admin";
const complaintRef = (id) => `CMP-${String(id).padStart(4, "0")}`;
const namesOf = (users) => users.map((u) => u.name).join(", ");

// Complaint ids with an ISSUE log Admin hasn't solved yet — a subquery, same reason as allocatedToSql.
const OPEN_ISSUE_COMPLAINTS_SQL = sequelize.literal(
  "(SELECT complaintId FROM complaint_logs WHERE type = 'ISSUE' AND resolvedAt IS NULL)"
);

// Unsolved-issue count per complaint, as a computed column on every complaint read.
const COMPLAINT_ATTRIBUTES = {
  include: [
    [
      sequelize.literal(
        "(SELECT COUNT(*) FROM complaint_logs cl WHERE cl.complaintId = `Complaint`.`id` AND cl.type = 'ISSUE' AND cl.resolvedAt IS NULL)"
      ),
      "openIssueCount",
    ],
  ],
};

const COMPLAINT_INCLUDE = [
  { model: Customer, as: "customer", attributes: ["id", "name", "phone", "city"] },
  { model: Product, as: "product", attributes: ["id", "name"] },
  { model: User, as: "creator", attributes: ["id", "name"] },
  { model: User, as: "closer", attributes: ["id", "name"] },
];

// Complaint ids allocated to a user — a subquery, so scope/filters stay a single SQL statement
// (and the paginated list never needs a hasMany include, which would break LIMIT).
const allocatedToSql = (userId) =>
  sequelize.literal(`(SELECT complaintId FROM complaint_assignees WHERE userId = ${sequelize.escape(Number(userId))})`);

const serializeComplaint = (row, assignees = []) => ({
  id: row.id,
  customerId: row.customerId,
  customer: row.customer || null,
  customerName: row.customerName,
  customerPhone: row.customerPhone,
  productId: row.productId,
  product: row.product || null,
  productName: row.product ? row.product.name : row.productName,
  category: row.category,
  priority: row.priority,
  reason: row.reason,
  reasonHtml: row.reasonHtml ?? null,
  assigneeIds: assignees.map((a) => a.id),
  assignees,
  status: row.status,
  resolutionNote: row.resolutionNote,
  openIssueCount: Number((row.get && row.get("openIssueCount")) || 0),
  startedAt: row.startedAt,
  resolvedAt: row.resolvedAt,
  closedAt: row.closedAt,
  closedBy: row.closedBy,
  closer: row.closer || null,
  createdBy: row.createdBy,
  creator: row.creator || null,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

/** complaintId -> [{ id, name }] for the given complaints, in allocation order. */
const loadAssigneeMap = async (complaintIds, transaction) => {
  const map = new Map(complaintIds.map((id) => [id, []]));
  if (complaintIds.length === 0) return map;
  const links = await ComplaintAssignee.findAll({
    where: { complaintId: { [Op.in]: complaintIds } },
    include: [{ model: User, as: "user", attributes: ["id", "name"] }],
    order: [["id", "ASC"]],
    transaction,
  });
  for (const link of links) {
    if (link.user) map.get(link.complaintId)?.push({ id: link.user.id, name: link.user.name });
  }
  return map;
};

const assigneeIdsOf = async (complaintId, transaction) =>
  (await ComplaintAssignee.findAll({ where: { complaintId }, attributes: ["userId"], transaction })).map((l) => l.userId);

// Without viewAllRecords a user sees only complaints they logged or that are allocated to them.
const buildScopeWhere = async (user) => {
  if (await canViewAllRecords(user, ROUTE_PATH)) return {};
  return { [Op.or]: [{ createdBy: user.id }, { id: { [Op.in]: allocatedToSql(user.id) } }] };
};

const canViewComplaint = async (complaint, assigneeIds, user) =>
  complaint.createdBy === user.id || assigneeIds.includes(user.id) || (await canViewAllRecords(user, ROUTE_PATH));

const buildListWhere = async (user, query) => {
  const { search, status, category, priority, assignedTo, createdBy, view, startDate, endDate } = query;
  const conditions = [await buildScopeWhere(user)];

  if (status && STATUSES.includes(status)) conditions.push({ status });
  // "ACTIVE" = everything still needing work.
  if (status === "ACTIVE") conditions.push({ status: { [Op.in]: ["OPEN", "IN_PROGRESS"] } });
  if (category && CATEGORIES.includes(category)) conditions.push({ category });
  if (priority && PRIORITIES.includes(priority)) conditions.push({ priority });
  if (assignedTo && /^\d+$/.test(String(assignedTo))) conditions.push({ id: { [Op.in]: allocatedToSql(assignedTo) } });
  if (createdBy && /^\d+$/.test(String(createdBy))) conditions.push({ createdBy: Number(createdBy) });
  if (view === "assigned") conditions.push({ id: { [Op.in]: allocatedToSql(user.id) } });
  if (view === "created") conditions.push({ createdBy: user.id });
  if (String(query.hasOpenIssue) === "true") conditions.push({ id: { [Op.in]: OPEN_ISSUE_COMPLAINTS_SQL } });

  if (search && String(search).trim()) {
    const raw = String(search).trim();
    const term = `%${raw}%`;
    const idMatch = raw.replace(/^cmp-?/i, "");
    const idAsNumber = /^\d+$/.test(idMatch) ? parseInt(idMatch, 10) : NaN;
    conditions.push({
      [Op.or]: [
        { customerName: { [Op.like]: term } },
        { customerPhone: { [Op.like]: term } },
        { reason: { [Op.like]: term } },
        { productName: { [Op.like]: term } },
        ...(Number.isNaN(idAsNumber) ? [] : [{ id: idAsNumber }]),
      ],
    });
  }

  if (startDate || endDate) {
    const range = {};
    // Server-local day bounds, inclusive of the whole end day (same as lead.controller.js).
    if (startDate) range[Op.gte] = new Date(`${startDate}T00:00:00`);
    if (endDate) range[Op.lte] = new Date(`${endDate}T23:59:59.999`);
    conditions.push({ createdAt: range });
  }

  return { [Op.and]: conditions };
};

const fetchActivity = async (complaintId) => {
  const rows = await ActivityLog.findAll({
    where: { entityType: "COMPLAINT", entityId: complaintId },
    include: [{ model: User, as: "actor", attributes: ["id", "name"] }],
    order: [["createdAt", "ASC"], ["id", "ASC"]],
  });
  return rows.map((r) => ({
    id: r.id,
    action: r.action,
    oldValue: r.oldValue,
    newValue: r.newValue,
    note: r.note,
    actor: r.actor || null,
    createdAt: r.createdAt,
  }));
};

const serializeLog = (l) => ({
  id: l.id,
  type: l.type,
  message: l.message,
  author: l.author || null,
  createdAt: l.createdAt,
  resolvedAt: l.resolvedAt,
  resolver: l.resolver || null,
  resolutionNote: l.resolutionNote,
});

const LOG_INCLUDE = [
  { model: User, as: "author", attributes: ["id", "name"] },
  { model: User, as: "resolver", attributes: ["id", "name"] },
];

// Newest first — the drawer shows the latest work at the top.
const fetchLogs = async (complaintId) => {
  const rows = await ComplaintLog.findAll({
    where: { complaintId },
    include: LOG_INCLUDE,
    order: [["createdAt", "DESC"], ["id", "DESC"]],
  });
  return rows.map(serializeLog);
};

const loadSerialized = async (id) => {
  const complaint = await Complaint.findByPk(id, { attributes: COMPLAINT_ATTRIBUTES, include: COMPLAINT_INCLUDE });
  if (!complaint) return null;
  const map = await loadAssigneeMap([complaint.id]);
  return serializeComplaint(complaint, map.get(complaint.id));
};

const trimOrNull = (value) => (value === undefined || value === null || !String(value).trim() ? null : String(value).trim());

// Accepts assigneeIds: number[] (or a legacy single assignedTo) → unique positive ints.
const readAssigneeIds = (body) => {
  const raw = Array.isArray(body.assigneeIds) ? body.assigneeIds : body.assignedTo ? [body.assignedTo] : [];
  return [...new Set(raw.map((v) => Number(v)).filter((n) => Number.isInteger(n) && n > 0))];
};

// Validates and normalizes the client-settable fields. Returns { error } or { data, assignees, reasonMediaKeys }.
const parsePayload = async (body) => {
  const { customerId, customerName, customerPhone, productId, productName, category, priority, reason } = body || {};

  let customer = null;
  if (customerId) {
    customer = await Customer.findByPk(customerId, { attributes: ["id", "name", "phone"] });
    if (!customer) return { error: "Selected customer does not exist" };
  }

  // A typed (unsaved) customer is stored on the complaint only — no Customer row is created.
  const name = trimOrNull(customerName) || (customer && customer.name);
  if (!name) return { error: "Customer name is required" };
  if (name.length > 150) return { error: "Customer name must be under 150 characters" };

  const phone = trimOrNull(customerPhone) || (customer && customer.phone) || null;
  if (phone && !/^[0-9+\-\s]{6,15}$/.test(phone)) return { error: "Customer phone is not valid" };

  // A catalogue product, or free text ("Other") — a typed name is stored on the complaint only.
  let product = null;
  if (productId) {
    product = await Product.findByPk(productId, { attributes: ["id", "name"] });
    if (!product) return { error: "Selected product does not exist" };
  }
  const freeProductName = product ? null : trimOrNull(productName);
  if (freeProductName && freeProductName.length > 150) return { error: "Product name must be under 150 characters" };

  if (category && !CATEGORIES.includes(category)) return { error: `category must be one of ${CATEGORIES.join(", ")}` };
  if (priority && !PRIORITIES.includes(priority)) return { error: `priority must be one of ${PRIORITIES.join(", ")}` };

  // Rich reason (reasonHtml, sanitized — throws a 400 on bad input) → plain `reason` derived from it.
  // Older callers send only plain `reason`, which clears the rich copy.
  let reasonText;
  let reasonHtml = null;
  let reasonMediaKeys = [];
  if (body && body.reasonHtml !== undefined) {
    const rich = richTextService.sanitizeDescriptionHtml(body.reasonHtml);
    reasonText = rich.text;
    reasonHtml = rich.html;
    reasonMediaKeys = rich.mediaKeys;
  } else {
    reasonText = trimOrNull(reason);
  }
  if (!reasonText) return { error: "Reason is required" };
  if (reasonText.length > MAX_REASON_LENGTH) return { error: `Reason must be under ${MAX_REASON_LENGTH} characters` };

  const assigneeIds = readAssigneeIds(body || {});
  if (assigneeIds.length === 0) return { error: "Please allocate the complaint to at least one employee" };
  if (assigneeIds.length > MAX_ASSIGNEES) return { error: `A complaint can be allocated to at most ${MAX_ASSIGNEES} employees` };

  const assignees = await User.findAll({
    where: { id: { [Op.in]: assigneeIds }, isActive: true, deletedAt: null },
    attributes: ["id", "name"],
    include: [{ model: Role, attributes: ["name"] }],
  });
  if (assignees.length !== assigneeIds.length) return { error: "One or more selected employees do not exist or are inactive" };
  // Keep the order the user picked them in.
  assignees.sort((a, b) => assigneeIds.indexOf(a.id) - assigneeIds.indexOf(b.id));

  // Legacy single-assignee column = the first allocated employee (see complaint.model.js).
  return {
    data: {
      assignedTo: assigneeIds[0],
      customerId: customer ? customer.id : null,
      customerName: name,
      customerPhone: phone,
      productId: product ? product.id : null,
      productName: product ? product.name : freeProductName,
      category: category || "OTHER",
      priority: priority || "MEDIUM",
      reason: reasonText,
      reasonHtml,
    },
    assignees,
    reasonMediaKeys,
  };
};

const assignedEvent = (complaint, assigneeId, actorName) => ({
  recipientModule: "complaints",
  recipientUserId: assigneeId,
  type: "COMPLAINT_ASSIGNED",
  title: "New Complaint Assigned",
  message: `${actorName || "Someone"} allocated ${complaintRef(complaint.id)} (${CATEGORY_LABELS[complaint.category]}) for ${complaint.customerName} to you.`,
  referenceType: "complaint",
  referenceId: complaint.id,
  event: "complaint_assigned",
  payload: { complaintId: complaint.id },
});

// GET /complaints
exports.getComplaints = async (req, res) => {
  try {
    const where = await buildListWhere(req.user, req.query);
    const pageNum = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const limitNum = Math.min(Math.max(parseInt(req.query.limit, 10) || 10, 1), 100);

    const { rows, count } = await Complaint.findAndCountAll({
      where,
      attributes: COMPLAINT_ATTRIBUTES,
      include: COMPLAINT_INCLUDE,
      // Unfinished work first, then most urgent, then newest.
      order: [
        [sequelize.literal("FIELD(`Complaint`.`status`, 'OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED')"), "ASC"],
        [sequelize.literal("FIELD(`Complaint`.`priority`, 'URGENT', 'HIGH', 'MEDIUM', 'LOW')"), "ASC"],
        ["createdAt", "DESC"],
      ],
      limit: limitNum,
      offset: (pageNum - 1) * limitNum,
      distinct: true,
    });

    const assigneeMap = await loadAssigneeMap(rows.map((r) => r.id));
    return res.status(200).json({
      success: true,
      data: rows.map((r) => serializeComplaint(r, assigneeMap.get(r.id))),
      meta: { page: pageNum, limit: limitNum, total: count, totalPages: Math.ceil(count / limitNum) || 1 },
    });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// GET /complaints/stats — KPI cards, same scope as the list.
exports.getComplaintStats = async (req, res) => {
  try {
    const scope = await buildScopeWhere(req.user);
    const countWhere = (extra) => Complaint.count({ where: { [Op.and]: [scope, extra] } });
    const active = { status: { [Op.in]: ["OPEN", "IN_PROGRESS"] } };

    const [total, open, inProgress, resolved, closed, assignedToMe, urgent, openIssues] = await Promise.all([
      countWhere({}),
      countWhere({ status: "OPEN" }),
      countWhere({ status: "IN_PROGRESS" }),
      countWhere({ status: "RESOLVED" }),
      countWhere({ status: "CLOSED" }),
      countWhere({ ...active, id: { [Op.in]: allocatedToSql(req.user.id) } }),
      countWhere({ ...active, priority: "URGENT" }),
      countWhere({ id: { [Op.in]: OPEN_ISSUE_COMPLAINTS_SQL } }),
    ]);

    return res.status(200).json({ success: true, data: { total, open, inProgress, resolved, closed, assignedToMe, urgent, openIssues } });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// GET /complaints/lookups/users — employees a complaint can be allocated to. Served from this
// module (gated by /complaints read) so logging a complaint doesn't require /users access.
exports.getAssignableUsers = async (req, res) => {
  try {
    const users = await User.findAll({
      where: { isActive: true, deletedAt: null },
      attributes: ["id", "name"],
      include: [{ model: Role, attributes: ["name"] }],
      order: [["name", "ASC"]],
    });
    return res.status(200).json({
      success: true,
      data: users.map((u) => ({ id: u.id, name: u.name, role: u.Role ? u.Role.name : null })),
    });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// GET /complaints/lookups/customers?search= — same reasoning as getAssignableUsers.
exports.searchCustomers = async (req, res) => {
  try {
    const term = String(req.query.search || "").trim();
    if (!term) return res.status(200).json({ success: true, data: [] });
    const like = `%${term}%`;
    const customers = await Customer.findAll({
      where: { [Op.or]: [{ name: { [Op.like]: like } }, { phone: { [Op.like]: like } }] },
      attributes: ["id", "name", "phone", "city"],
      order: [["name", "ASC"]],
      limit: 10,
    });
    return res.status(200).json({ success: true, data: customers });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// GET /complaints/lookups/products?search=
exports.searchProducts = async (req, res) => {
  try {
    const term = String(req.query.search || "").trim();
    if (!term) return res.status(200).json({ success: true, data: [] });
    const products = await Product.findAll({
      where: { name: { [Op.like]: `%${term}%` }, isMasterProduct: true },
      attributes: ["id", "name", "productType"],
      order: [["name", "ASC"]],
      limit: 10,
    });
    return res.status(200).json({ success: true, data: products });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// POST /complaints/description-media — raw JPEG/PNG body (see routes: rawImageBody). An image inserted
// into the rich reason editor; returns its public path (/public/product-media/<key>), which the editor
// embeds. Not tied to a complaint yet — linked when the complaint is saved (unlinked ones expire in a day).
exports.uploadReasonMedia = async (req, res) => {
  try {
    const data = await richTextService.addDescriptionMedia(req.body, req.user && req.user.id);
    return res.status(201).json({ success: true, message: "Image uploaded", data });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// GET /complaints/:id — includes the activity timeline.
exports.getComplaintById = async (req, res) => {
  try {
    const complaint = await Complaint.findByPk(req.params.id, { attributes: COMPLAINT_ATTRIBUTES, include: COMPLAINT_INCLUDE });
    if (!complaint) return res.status(404).json({ success: false, message: "Complaint not found" });
    const assignees = (await loadAssigneeMap([complaint.id])).get(complaint.id);
    if (!(await canViewComplaint(complaint, assignees.map((a) => a.id), req.user))) {
      return res.status(403).json({ success: false, message: "Forbidden: this complaint is outside your scope" });
    }
    const [activity, logs] = await Promise.all([fetchActivity(complaint.id), fetchLogs(complaint.id)]);
    return res.status(200).json({ success: true, data: { ...serializeComplaint(complaint, assignees), activity, logs } });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// POST /complaints
exports.createComplaint = async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const parsed = await parsePayload(req.body);
    if (parsed.error) {
      await t.rollback();
      return res.status(400).json({ success: false, message: parsed.error });
    }

    const complaint = await Complaint.create({ ...parsed.data, status: "OPEN", createdBy: req.user.id }, { transaction: t });
    await ComplaintAssignee.bulkCreate(
      parsed.assignees.map((u) => ({ complaintId: complaint.id, userId: u.id })),
      { transaction: t }
    );
    await richTextService.linkComplaintMedia(complaint.id, parsed.reasonMediaKeys, { transaction: t });
    await logActivity(
      { entityType: "COMPLAINT", entityId: complaint.id, action: "COMPLAINT_CREATED", actorId: req.user.id, newValue: namesOf(parsed.assignees) },
      t
    );
    await t.commit();

    const events = parsed.assignees.filter((u) => u.id !== req.user.id).map((u) => assignedEvent(complaint, u.id, req.user.name));
    // Keep Admin in the loop for complaints neither raised by nor allocated to an Admin (an
    // allocated Admin already gets their own personal notification above).
    const anyAdminAssignee = parsed.assignees.some((u) => u.Role && u.Role.name === "Admin");
    if (!isAdmin(req.user) && !anyAdminAssignee) {
      events.push({
        recipientModule: "admin",
        type: "COMPLAINT_ASSIGNED",
        title: "New Complaint Logged",
        message: `${req.user.name || "An employee"} logged ${complaintRef(complaint.id)} for ${complaint.customerName}, allocated to ${namesOf(parsed.assignees)}.`,
        referenceType: "complaint",
        referenceId: complaint.id,
        event: "complaint_assigned",
        payload: { complaintId: complaint.id },
      });
    }
    if (events.length) await notify(events);

    return res.status(201).json({ success: true, message: "Complaint logged successfully", data: await loadSerialized(complaint.id) });
  } catch (err) {
    if (!t.finished) await t.rollback();
    return errorResponse(res, err);
  }
};

// PUT /complaints/:id — details + (re)allocation. Admin can edit any complaint, in any status —
// e.g. one a user allocated to Admin, which Admin then forwards to the right employee. The
// creator can edit their own complaint until it is CLOSED.
exports.updateComplaint = async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const complaint = await Complaint.findByPk(req.params.id, { transaction: t, lock: t.LOCK.UPDATE });
    if (!complaint) {
      await t.rollback();
      return res.status(404).json({ success: false, message: "Complaint not found" });
    }
    if (!isAdmin(req.user)) {
      if (complaint.createdBy !== req.user.id) {
        await t.rollback();
        return res.status(403).json({ success: false, message: "Forbidden: only the creator or Admin can edit this complaint" });
      }
      if (complaint.status === "CLOSED") {
        await t.rollback();
        return res.status(400).json({ success: false, message: "A closed complaint can only be edited by Admin" });
      }
    }

    const parsed = await parsePayload(req.body);
    if (parsed.error) {
      await t.rollback();
      return res.status(400).json({ success: false, message: parsed.error });
    }

    const previousIds = await assigneeIdsOf(complaint.id, t);
    const nextIds = parsed.assignees.map((u) => u.id);
    const addedIds = nextIds.filter((id) => !previousIds.includes(id));
    const removedIds = previousIds.filter((id) => !nextIds.includes(id));
    const reallocated = addedIds.length > 0 || removedIds.length > 0;

    let previousNames = "";
    if (reallocated) {
      const prevUsers = await User.findAll({ where: { id: { [Op.in]: previousIds } }, attributes: ["id", "name"], transaction: t });
      prevUsers.sort((a, b) => previousIds.indexOf(a.id) - previousIds.indexOf(b.id));
      previousNames = namesOf(prevUsers);
    }

    await complaint.update(parsed.data, { transaction: t });
    await richTextService.linkComplaintMedia(complaint.id, parsed.reasonMediaKeys, { transaction: t });
    if (removedIds.length) {
      await ComplaintAssignee.destroy({ where: { complaintId: complaint.id, userId: { [Op.in]: removedIds } }, transaction: t });
    }
    if (addedIds.length) {
      await ComplaintAssignee.bulkCreate(addedIds.map((userId) => ({ complaintId: complaint.id, userId })), { transaction: t });
    }

    await logActivity({ entityType: "COMPLAINT", entityId: complaint.id, action: "COMPLAINT_UPDATED", actorId: req.user.id }, t);
    if (reallocated) {
      await logActivity(
        {
          entityType: "COMPLAINT",
          entityId: complaint.id,
          action: "COMPLAINT_REASSIGNED",
          actorId: req.user.id,
          oldValue: previousNames || null,
          newValue: namesOf(parsed.assignees),
        },
        t
      );
    }
    await t.commit();

    const events = addedIds.filter((id) => id !== req.user.id).map((id) => assignedEvent(complaint, id, req.user.name));
    if (events.length) await notify(events);

    return res.status(200).json({ success: true, message: "Complaint updated successfully", data: await loadSerialized(complaint.id) });
  } catch (err) {
    if (!t.finished) await t.rollback();
    return errorResponse(res, err);
  }
};

// Who may move a complaint from → to. Admin: anything. Any allocated employee: work it through
// to RESOLVED (and pick it back up). Creator: reopen a RESOLVED complaint they aren't satisfied
// with. CLOSED is Admin-only, in both directions.
const canTransition = (complaint, assigneeIds, user, from, to) => {
  if (from === to) return false;
  if (isAdmin(user)) return true;
  if (from === "CLOSED" || to === "CLOSED") return false;

  if (assigneeIds.includes(user.id)) {
    const allowed = { OPEN: ["IN_PROGRESS", "RESOLVED"], IN_PROGRESS: ["RESOLVED", "OPEN"], RESOLVED: ["IN_PROGRESS"] };
    if ((allowed[from] || []).includes(to)) return true;
  }
  if (complaint.createdBy === user.id && from === "RESOLVED" && to === "IN_PROGRESS") return true;
  return false;
};

// PATCH /complaints/:id/status — { status, note? }. Gated by /complaints read only: the real
// rule is relationship-based (assignee/creator/Admin — see canTransition), so an employee who
// was simply allocated the complaint can work it without needing canUpdate.
exports.updateComplaintStatus = async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const { status, note } = req.body || {};
    if (!STATUSES.includes(status)) {
      await t.rollback();
      return res.status(400).json({ success: false, message: `status must be one of ${STATUSES.join(", ")}` });
    }
    const noteText = trimOrNull(note);
    if (noteText && noteText.length > MAX_NOTE_LENGTH) {
      await t.rollback();
      return res.status(400).json({ success: false, message: `Note must be under ${MAX_NOTE_LENGTH} characters` });
    }

    const complaint = await Complaint.findByPk(req.params.id, { transaction: t, lock: t.LOCK.UPDATE });
    if (!complaint) {
      await t.rollback();
      return res.status(404).json({ success: false, message: "Complaint not found" });
    }
    const assigneeIds = await assigneeIdsOf(complaint.id, t);

    const from = complaint.status;
    if (!canTransition(complaint, assigneeIds, req.user, from, status)) {
      await t.rollback();
      const message =
        status === "CLOSED" || from === "CLOSED"
          ? "Only Admin can close or reopen a closed complaint"
          : `You cannot move this complaint from ${STATUS_LABELS[from]} to ${STATUS_LABELS[status]}`;
      return res.status(403).json({ success: false, message });
    }

    const now = new Date();
    const changes = { status };
    if (status === "IN_PROGRESS" && !complaint.startedAt) changes.startedAt = now;
    if (status === "RESOLVED") {
      changes.resolvedAt = now;
      changes.closedAt = null;
      changes.closedBy = null;
      if (noteText) changes.resolutionNote = noteText;
    }
    if (status === "CLOSED") {
      changes.closedAt = now;
      changes.closedBy = req.user.id;
      if (!complaint.resolvedAt) changes.resolvedAt = now;
    }
    // Moving backwards (reopen) clears the timestamps of the stages being undone.
    if (status === "OPEN" || status === "IN_PROGRESS") {
      changes.resolvedAt = null;
      changes.closedAt = null;
      changes.closedBy = null;
    }

    await complaint.update(changes, { transaction: t });
    await logActivity(
      { entityType: "COMPLAINT", entityId: complaint.id, action: "STATUS_CHANGED", actorId: req.user.id, oldValue: from, newValue: status, note: noteText },
      t
    );
    await t.commit();

    // Tell everyone involved (creator + every allocated employee), never the person who made the change.
    const ref = complaintRef(complaint.id);
    const message = `${req.user.name || "Someone"} moved ${ref} (${complaint.customerName}) to ${STATUS_LABELS[status]}${noteText ? `: ${noteText}` : "."}`;
    const recipients = new Set([complaint.createdBy, ...assigneeIds]);
    recipients.delete(req.user.id);
    const events = [...recipients].map((userId) => ({
      recipientModule: "complaints",
      recipientUserId: userId,
      type: "COMPLAINT_STATUS_CHANGED",
      title: status === "RESOLVED" ? "Complaint Resolved" : status === "CLOSED" ? "Complaint Closed" : "Complaint Status Updated",
      message,
      referenceType: "complaint",
      referenceId: complaint.id,
      event: "complaint_status_changed",
      payload: { complaintId: complaint.id },
    }));
    // A resolved complaint awaits Admin's final close.
    if (status === "RESOLVED" && !isAdmin(req.user)) {
      events.push({
        recipientModule: "admin",
        type: "COMPLAINT_STATUS_CHANGED",
        title: "Complaint Ready to Close",
        message,
        referenceType: "complaint",
        referenceId: complaint.id,
        event: "complaint_status_changed",
        payload: { complaintId: complaint.id },
      });
    }
    if (events.length) await notify(events);

    return res.status(200).json({ success: true, message: `Complaint marked ${STATUS_LABELS[status]}`, data: await loadSerialized(complaint.id) });
  } catch (err) {
    if (!t.finished) await t.rollback();
    return errorResponse(res, err);
  }
};

// POST /complaints/:id/logs — { type, message }. A work log entry by an allocated employee, the
// creator, or Admin. type ISSUE (e.g. "product itself is not working") notifies Admin to solve it.
// Gated by /complaints read only — relationship-based, same as updateComplaintStatus.
exports.addComplaintLog = async (req, res) => {
  try {
    const { type } = req.body || {};
    if (!LOG_TYPES.includes(type)) {
      return res.status(400).json({ success: false, message: `type must be one of ${LOG_TYPES.join(", ")}` });
    }
    const message = trimOrNull(req.body && req.body.message);
    if (!message) return res.status(400).json({ success: false, message: "Please write what happened" });
    if (message.length > MAX_LOG_LENGTH) {
      return res.status(400).json({ success: false, message: `Log must be under ${MAX_LOG_LENGTH} characters` });
    }

    const complaint = await Complaint.findByPk(req.params.id);
    if (!complaint) return res.status(404).json({ success: false, message: "Complaint not found" });
    const assigneeIds = await assigneeIdsOf(complaint.id);
    if (!isAdmin(req.user) && complaint.createdBy !== req.user.id && !assigneeIds.includes(req.user.id)) {
      return res.status(403).json({ success: false, message: "Forbidden: only allocated employees, the creator or Admin can add logs" });
    }
    if (complaint.status === "CLOSED" && !isAdmin(req.user)) {
      return res.status(400).json({ success: false, message: "This complaint is closed — ask Admin to reopen it first" });
    }

    const log = await ComplaintLog.create({ complaintId: complaint.id, type, message, createdBy: req.user.id });

    if (type === "ISSUE" && !isAdmin(req.user)) {
      await notify([
        {
          recipientModule: "admin",
          type: "COMPLAINT_ISSUE_REPORTED",
          title: "Complaint Issue Reported",
          message: `${req.user.name || "An employee"} reported an issue on ${complaintRef(complaint.id)} (${complaint.customerName}): ${message.slice(0, 200)}`,
          referenceType: "complaint",
          referenceId: complaint.id,
          event: "complaint_issue_reported",
          payload: { complaintId: complaint.id, logId: log.id },
        },
      ]);
    }

    const created = await ComplaintLog.findByPk(log.id, { include: LOG_INCLUDE });
    return res.status(201).json({
      success: true,
      message: type === "ISSUE" ? "Issue reported to Admin" : "Log added",
      data: serializeLog(created),
    });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// PATCH /complaints/:id/logs/:logId/resolve — { note? }. Admin only: marks an ISSUE log solved.
exports.resolveComplaintLog = async (req, res) => {
  try {
    if (!isAdmin(req.user)) {
      return res.status(403).json({ success: false, message: "Forbidden: only Admin can mark an issue solved" });
    }
    const note = trimOrNull(req.body && req.body.note);
    if (note && note.length > MAX_ISSUE_NOTE_LENGTH) {
      return res.status(400).json({ success: false, message: `Note must be under ${MAX_ISSUE_NOTE_LENGTH} characters` });
    }

    const log = await ComplaintLog.findOne({ where: { id: req.params.logId, complaintId: req.params.id } });
    if (!log) return res.status(404).json({ success: false, message: "Log not found" });
    if (log.type !== "ISSUE") return res.status(400).json({ success: false, message: "Only an issue can be marked solved" });
    if (log.resolvedAt) return res.status(400).json({ success: false, message: "This issue is already solved" });

    await log.update({ resolvedAt: new Date(), resolvedBy: req.user.id, resolutionNote: note });

    // Tell the reporter and everyone allocated, never Admin themself.
    const complaint = await Complaint.findByPk(log.complaintId, { attributes: ["id", "customerName"] });
    const recipients = new Set([log.createdBy, ...(await assigneeIdsOf(log.complaintId))]);
    recipients.delete(req.user.id);
    const events = [...recipients].map((userId) => ({
      recipientModule: "complaints",
      recipientUserId: userId,
      type: "COMPLAINT_ISSUE_RESOLVED",
      title: "Complaint Issue Solved",
      message: `${req.user.name || "Admin"} solved the issue on ${complaintRef(log.complaintId)}${complaint ? ` (${complaint.customerName})` : ""}${note ? `: ${note}` : "."}`,
      referenceType: "complaint",
      referenceId: log.complaintId,
      event: "complaint_issue_resolved",
      payload: { complaintId: log.complaintId, logId: log.id },
    }));
    if (events.length) await notify(events);

    const updated = await ComplaintLog.findByPk(log.id, { include: LOG_INCLUDE });
    return res.status(200).json({ success: true, message: "Issue marked solved", data: serializeLog(updated) });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// DELETE /complaints/:id — Admin only, enforced here as well as by canDelete.
exports.deleteComplaint = async (req, res) => {
  try {
    if (!isAdmin(req.user)) {
      return res.status(403).json({ success: false, message: "Forbidden: only Admin can delete a complaint" });
    }
    const complaint = await Complaint.findByPk(req.params.id);
    if (!complaint) return res.status(404).json({ success: false, message: "Complaint not found" });

    await sequelize.transaction(async (t) => {
      await ActivityLog.destroy({ where: { entityType: "COMPLAINT", entityId: complaint.id }, transaction: t });
      await ComplaintLog.destroy({ where: { complaintId: complaint.id }, transaction: t });
      await ComplaintAssignee.destroy({ where: { complaintId: complaint.id }, transaction: t });
      await ProductMedia.destroy({ where: { complaintId: complaint.id }, transaction: t });
      await complaint.destroy({ transaction: t });
    });
    return res.status(200).json({ success: true, message: "Complaint deleted successfully" });
  } catch (err) {
    return errorResponse(res, err);
  }
};
