const { Courier, CourierAttempt, User, Sale, SaleItem, Product, SerialUnit, AccountEntry } = require("../models");
const { Op } = require("sequelize");
const dayjs = require("dayjs");
const sequelize = require("../config/db");
const { notify } = require("../services/notification.service");
const inventoryService = require("../services/inventory.service");
const { separateEntryKey } = require("../helper/courierEntry");
const { generateCourierExcel, generateCourierPdf } = require("../services/courierExport.service");
const { canViewAllRecords } = require("../helper/permissionScope");
const { hasDirectionPermission, requireCourierRecordAccess } = require("../helper/courierDirectionAuth");
const { recalculateDay } = require("../services/dailyBalance.service");
const { recalculateCourierChargeForDates } = require("../services/courierCharge.service");
const { createIncomeForCourier, syncIncomeForCourierUpdate, removeIncomeForCourier } = require("../services/incomeSync.service");

// Rows whose product was removed/swapped after dispatch (orderService.closeDispatchedLine): kept as
// history, they never go back to an earlier status, and their goods come back through
// "Mark as received", not "Delivery failed". Returns the Set of those saleItemIds.
const removedLineIds = async (rows, transaction) => {
  const ids = rows.map((c) => c.saleItemId).filter(Boolean);
  if (ids.length === 0) return new Set();
  const removed = await SaleItem.findAll({ where: { id: ids, fulfillmentStatus: "CANCELLED" }, attributes: ["id"], transaction });
  return new Set(removed.map((i) => i.id));
};
// Only the rows of one courier entry — see helper/courierEntry.js.
const rowsOfEntry = (rows, entryKey) => rows.filter((c) => separateEntryKey(c.shipmentGroupId) === (entryKey || null));

const COURIER_STATUSES = ["PENDING", "WAITING_FOR_STOCK", "IN_PROGRESS", "OUT_FOR_DELIVERY", "DONE"];
const STATUS_RANK = { PENDING: 0, WAITING_FOR_STOCK: 1, IN_PROGRESS: 2, OUT_FOR_DELIVERY: 3, DONE: 4 };
const DELIVERY_MODES = ["OFFICE_PICKUP", "COURIER"];

// Stock is deducted at Out for Delivery / Done (see inventoryService.dispatchCourierLines) and
// moving the status back does NOT put it back. Only Admin can move a status backward at all; from a
// dispatched status to an earlier one, Admin must also send confirmNoStockRestore: true (the status
// dialog's confirm), so the correction never passes silently.
const NO_STOCK_RESTORE_MESSAGE = "Stock won't be restored. Use Cancel or Return for that.";
const movesBackBeforeDispatch = (fromStatus, toStatus) =>
  STATUS_RANK[fromStatus] >= STATUS_RANK.OUT_FOR_DELIVERY && STATUS_RANK[toStatus] < STATUS_RANK.OUT_FOR_DELIVERY;

// A sale line's courier entry is the only way its reserved stock leaves (deducted at Out for
// Delivery / Done — see inventoryService.dispatchCourierLines), so the entry can't be deleted while
// the line still has stock reserved or awaited: the reservation would be stranded with nothing left
// to dispatch or release it. Cancelling the sale or the item is the way to drop such a line.
// A resend after "Delivery failed" is its own shipment: when it goes out again (Out for Delivery /
// Done) its entry date moves to that day, so the resend's charge counts in the resend's month in the
// Courier Charge total. Each failed attempt keeps its own month (courier_attempts.entryDate). Left
// alone when there was no failed attempt, or when someone already set an entry date after the last
// failure. Returns true if the date changed (the caller recalculates both months).
const stampResendEntryDate = async (courier, { transaction }) => {
  const last = await CourierAttempt.findOne({
    where: { courierId: courier.id },
    order: [["attemptNo", "DESC"]],
    attributes: ["failedAt"],
    transaction,
  });
  if (!last) return false;
  const failedOn = dayjs(last.failedAt).format("YYYY-MM-DD");
  if (courier.entryDate && String(courier.entryDate) > failedOn) return false;
  courier.entryDate = dayjs().format("YYYY-MM-DD");
  await courier.save({ transaction });
  return true;
};

const REMOVED_LINE_MESSAGE =
  "This product was removed from the sale after dispatch. When it's back in the office, use Mark as received.";
const UNDISPATCHED_DELETE_MESSAGE =
  "This courier entry still has stock waiting to go out. Cancel the sale (or the item) instead of deleting the courier entry.";
// Non-catalog lines ("Other" / Quick Add) never reserve stock (see
// inventoryService.isNonInventoryProduct), so deleting their courier entry strands nothing and
// they don't block the delete.
const UNDISPATCHED_WHERE = (ids) => ({
  id: ids,
  fulfillmentStatus: { [Op.ne]: "CANCELLED" },
  [Op.or]: [{ allocatedQuantity: { [Op.gt]: 0 } }, { backorderedQuantity: { [Op.gt]: 0 } }],
});
const hasUndispatchedStock = async (saleItemIds, transaction) => {
  const ids = (saleItemIds || []).filter(Boolean);
  if (ids.length === 0) return false;
  const items = await SaleItem.findAll({
    where: UNDISPATCHED_WHERE(ids),
    include: [{ model: Product, attributes: ["id", "isMasterProduct"] }],
    transaction,
  });
  return items.some((item) => !inventoryService.isNonInventoryProduct(item.Product));
};
// Once a non-catalog line's courier entry is deleted, the line is closed as handed over without a
// courier — fulfilled directly (bookkeeping only, no stock), the same as a Software line.
// Otherwise it would stay Pending forever and the next sale save would recreate the entry (see
// orderService.ensureCourierEntriesForSale). Call after the courier rows are destroyed.
const closeNonInventoryLines = async (saleItemIds, { userId, transaction }) => {
  const ids = (saleItemIds || []).filter(Boolean);
  if (ids.length === 0) return;
  const items = await SaleItem.findAll({
    where: UNDISPATCHED_WHERE(ids),
    include: [{ model: Product, attributes: ["id", "isMasterProduct"] }],
    transaction,
  });
  for (const item of items) {
    if (!inventoryService.isNonInventoryProduct(item.Product) || item.allocatedQuantity <= 0) continue;
    // Only when no other active courier row still covers the line.
    const stillShipping = await Courier.count({
      where: { saleItemId: item.id, status: { [Op.ne]: "CANCELLED" } },
      transaction,
    });
    if (stillShipping > 0) continue;
    await inventoryService.fulfillStock(
      { productId: item.productId, saleItemId: item.id, quantity: item.allocatedQuantity, userId },
      { transaction }
    );
  }
};
// "review" = rows of sales flagged needsSerialReview (auto-picked serial not yet confirmed, or a
// shipped unit with no serial at all — see inventory.service.js#refreshSerialReview).
const ASSIGNMENT_STATUSES = ["all", "assigned", "unassigned", "review"];

// Per-unit serial assignment of every serialized (catalog, non-cancelled) sale line, as one row
// per SaleItem with `required` and `assigned` unit counts. Mirrors getCourierSerials exactly so
// the filter can never disagree with what the serial picker shows for the same line:
//  - required: inventoryService.expectedSerialCount (allocated + fulfilled - returned)
//  - assigned: held units of the line's own product — RESERVED, else SOLD — and 0 when they
//              were only FIFO auto-held (serialsManuallySelected = false; the user must still pick).
// Evaluated per SaleItem (not per sale), so one multi-product sale can have some serialized
// lines fully assigned and others still waiting for serials.
const SERIAL_ASSIGNMENT_SQL = `
  SELECT si.id AS saleItemId,
         GREATEST(si.allocatedQuantity + si.fulfilledQuantity - si.returnedQuantity, 0) AS required,
         CASE
           WHEN si.serialsManuallySelected = 0 THEN 0
           WHEN COALESCE(h.reserved, 0) > 0 THEN h.reserved
           ELSE COALESCE(h.sold, 0)
         END AS assigned
    FROM sells_items si
    JOIN products p ON p.id = si.productId AND p.productType = 'SERIALIZED' AND p.isMasterProduct = 1
    LEFT JOIN (
      SELECT saleItemId, productId, SUM(status = 'RESERVED') AS reserved, SUM(status = 'SOLD') AS sold
        FROM serial_units
       WHERE saleItemId IS NOT NULL AND status IN ('RESERVED', 'SOLD')
       GROUP BY saleItemId, productId
    ) h ON h.saleItemId = si.id AND h.productId = si.productId
   WHERE si.fulfillmentStatus <> 'CANCELLED'`;

// Inner condition (over SERIAL_ASSIGNMENT_SQL's columns) for each assignmentStatus. A line with
// some units picked and some not matches both — each bucket is about individual units.
const ASSIGNMENT_CONDITION = {
  assigned: "x.assigned > 0",
  unassigned: "x.required > x.assigned",
};

// Attaches `serialAssignment: { required, assigned, unassigned }` to each serialized row so the
// list can show how many of a line's units still need a serial. Rows on non-serialized lines are
// left untouched.
const attachSerialAssignment = async (couriers) => {
  const saleItemIds = [...new Set(couriers.map((c) => c.saleItemId).filter(Boolean))];
  if (!saleItemIds.length) return;
  const rows = await sequelize.query(
    `SELECT x.* FROM (${SERIAL_ASSIGNMENT_SQL}) x WHERE x.saleItemId IN (:saleItemIds)`,
    { replacements: { saleItemIds }, type: sequelize.QueryTypes.SELECT }
  );
  const byItem = new Map(rows.map((r) => [r.saleItemId, r]));
  for (const courier of couriers) {
    const row = byItem.get(courier.saleItemId);
    if (!row) continue;
    const required = parseInt(row.required, 10) || 0;
    const assigned = parseInt(row.assigned, 10) || 0;
    courier.setDataValue("serialAssignment", {
      required,
      assigned,
      unassigned: Math.max(0, required - assigned),
    });
  }
};

// Included on list/detail reads so the frontend can show per-product availability
// (allocated/fulfilled/backordered) and derive shipment/product status without a second call.
const SALE_ITEM_INCLUDE = {
  model: SaleItem,
  attributes: ["id", "quantity", "allocatedQuantity", "fulfilledQuantity", "backorderedQuantity", "fulfillmentStatus", "returnPendingQuantity"],
};
const SALE_INCLUDE = { model: Sale, attributes: ["id", "invoiceNumber", "customerName", "needsSerialReview"] };

// Export-only include: pulls serial numbers via the linked SaleItem for the export's Serial
// Number column. Kept separate from SALE_ITEM_INCLUDE so the regular list fetch (used on every
// page load) isn't paying for a join it doesn't need.
const EXPORT_SALE_ITEM_INCLUDE = {
  model: SaleItem,
  attributes: ["id"],
  include: [{ model: SerialUnit, attributes: ["serialNumber"] }],
};

/**
 * Applies the Outgoing Courier filter set (search / date-range / deliveryMode, plus the
 * legacy productName/saleId/direction params) on top of an already scope-restricted where
 * clause. Used identically by getCouriers (list) and exportCouriers (export) so the table and
 * the exported file can never diverge.
 */
const applyCourierFilters = async (scopeWhere, query) => {
  const where = { ...scopeWhere };
  // A Cancelled row belongs to a removed sale line or a cancelled sale — never shown in the
  // courier screens (list, export, sibling view), and never counted in a sale's product list.
  where[Op.and] = [...(where[Op.and] || []), { status: { [Op.ne]: "CANCELLED" } }];

  if (query.direction === "IN" || query.direction === "OUT") {
    where.direction = query.direction;
  }
  if (query.productName) {
    where.productName = { [Op.like]: `%${query.productName}%` };
  }
  if (query.saleId) {
    where.saleId = query.saleId;
  }

  if (query.status && query.status !== "ALL") {
    // NOT_DONE is a synthetic bucket (not a real Courier status) used by the Outgoing Pending
    // table to independently paginate every unfinished shipment — mirrors the `pending` flag
    // (status !== "DONE") getCouriers/updateCourier already attach to each row, so a shipment
    // sitting in WAITING_FOR_STOCK/IN_PROGRESS/OUT_FOR_DELIVERY still counts as pending, not
    // just literal PENDING. Left as a separate sentinel rather than overloading "PENDING" so
    // Incoming Courier's exact-status filter (status=PENDING meaning only that one status) is
    // unaffected.
    if (query.status === "NOT_DONE") {
      where.status = { [Op.ne]: "DONE" };
    } else {
      if (!COURIER_STATUSES.includes(query.status)) {
        const err = new Error(`status must be one of: ${COURIER_STATUSES.join(", ")}, NOT_DONE, or ALL`);
        err.statusCode = 400;
        throw err;
      }
      where.status = query.status;
    }
  }

  if (query.deliveryMode) {
    if (!DELIVERY_MODES.includes(query.deliveryMode)) {
      const err = new Error(`deliveryMode must be one of: ${DELIVERY_MODES.join(", ")}`);
      err.statusCode = 400;
      throw err;
    }
    where.deliveryMode = query.deliveryMode;
  }

  // Courier Assignment Status — narrows to serialized lines with at least one unit in the
  // requested state. Applied in SQL (not post-fetch) so pagination counts/offsets stay exact.
  // Cancelled courier rows are excluded: there's nothing left to assign on them.
  if (query.assignmentStatus && query.assignmentStatus !== "all") {
    if (!ASSIGNMENT_STATUSES.includes(query.assignmentStatus)) {
      const err = new Error(`assignmentStatus must be one of: ${ASSIGNMENT_STATUSES.join(", ")}`);
      err.statusCode = 400;
      throw err;
    }
    if (query.assignmentStatus === "review") {
      where.saleId = { [Op.in]: sequelize.literal("(SELECT s.id FROM sells s WHERE s.needsSerialReview = 1)") };
    } else {
      where.saleItemId = {
        [Op.in]: sequelize.literal(
          `(SELECT x.saleItemId FROM (${SERIAL_ASSIGNMENT_SQL}) x WHERE ${ASSIGNMENT_CONDITION[query.assignmentStatus]})`
        ),
      };
    }
  }

  // entryDate is DATEONLY — plain 'YYYY-MM-DD' string comparison is sufficient, no
  // end-of-day adjustment needed (unlike a DATETIME column).
  if (query.startDate || query.endDate) {
    where.entryDate = {};
    if (query.startDate) where.entryDate[Op.gte] = query.startDate;
    if (query.endDate) where.entryDate[Op.lte] = query.endDate;
  }

  if (query.search && query.search.trim()) {
    const like = `%${query.search.trim()}%`;

    // Serial number search joins through SaleItem — resolved as a separate lookup (rather
    // than a Sequelize include + top-level Op.or) since combining include with OR across
    // associations is fragile.
    const matchingSerials = await SerialUnit.findAll({
      where: { serialNumber: { [Op.like]: like } },
      attributes: ["saleItemId"],
      raw: true,
    });
    const saleItemIds = [...new Set(matchingSerials.map((s) => s.saleItemId).filter(Boolean))];

    const orConditions = [
      { customerName: { [Op.like]: like } },
      { name: { [Op.like]: like } },
      { mobileNo: { [Op.like]: like } },
      { phone: { [Op.like]: like } },
      { productName: { [Op.like]: like } },
      { serialNumber: { [Op.like]: like } },
    ];
    if (saleItemIds.length) {
      orConditions.push({ saleItemId: { [Op.in]: saleItemIds } });
    }
    where[Op.or] = orConditions;
  }

  return where;
};

/**
 * Build a where-clause for city-scoped access.
 * - Admin, or a role/user granted "view all" on /couriers: no restriction (returns {})
 * - Non-Admin with allowedCity: filter courier.city = allowedCity
 * - Non-Admin without allowedCity: fall back to userId ownership filter
 */
const buildScopeWhere = async (jwtUser) => {
  if (jwtUser.roleName === "Admin" || (await canViewAllRecords(jwtUser, "/couriers"))) {
    return {};
  }

  // Load the full user record to get allowedCity
  const userRecord = await User.findByPk(jwtUser.id, {
    attributes: ["id", "allowedCity"],
  });

  if (userRecord && userRecord.allowedCity) {
    return { city: userRecord.allowedCity };
  }

  // Fallback: scope by userId (original behaviour)
  return { userId: jwtUser.id };
};

/**
 * Verify that a given courier record is within the authenticated user's allowed scope.
 * Returns true if access is allowed.
 */
const verifyScope = async (courier, jwtUser) => {
  if (jwtUser.roleName === "Admin" || (await canViewAllRecords(jwtUser, "/couriers"))) return true;

  const userRecord = await User.findByPk(jwtUser.id, {
    attributes: ["id", "allowedCity"],
  });

  if (userRecord && userRecord.allowedCity) {
    return courier.city === userRecord.allowedCity;
  }

  // Fallback: ownership check
  return courier.userId === jwtUser.id;
};

// GET /couriers — page/limit are optional; when omitted the full (unpaginated) list is
// returned exactly as before, so the existing Outgoing Pending/Completed tables (which never
// send them) are unaffected. Passing either one switches to a paginated response with meta.
exports.getCouriers = async (req, res) => {
  try {
    const user = req.user;
    const scopeWhere = await buildScopeWhere(user);
    const where = await applyCourierFilters(scopeWhere, req.query);

    const include = [
      { model: User, attributes: ["id", "name", "email"] },
      SALE_ITEM_INCLUDE,
      SALE_INCLUDE,
    ];

    if (req.query.page !== undefined || req.query.limit !== undefined) {
      const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
      const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 10, 1), 100);

      // `id` tiebreaker keeps offset pages stable — rows created in one transaction (a
      // multi-product sale) share a createdAt, so without it MySQL may return them in a
      // different order per query and infinite-scroll batches could repeat or skip rows.
      const { rows, count } = await Courier.findAndCountAll({
        where,
        include,
        order: [["createdAt", "DESC"], ["id", "DESC"]],
        limit,
        offset: (page - 1) * limit,
      });
      if (req.query.assignmentStatus && req.query.assignmentStatus !== "all") {
        await attachSerialAssignment(rows);
      }

      return res.status(200).json({
        success: true,
        data: rows,
        meta: { page, limit, total: count, totalPages: Math.ceil(count / limit) || 1 },
      });
    }

    const couriers = await Courier.findAll({
      where,
      include,
      order: [["createdAt", "DESC"], ["id", "DESC"]],
    });
    if (req.query.assignmentStatus && req.query.assignmentStatus !== "all") {
      await attachSerialAssignment(couriers);
    }

    return res.status(200).json({
      success: true,
      data: couriers,
    });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

// GET /couriers/totals — Courier dashboard KPIs. Same city/ownership scope as getCouriers
// (buildScopeWhere), Outgoing-only (direction: "OUT" — a "deliveries" dashboard has no
// meaning for Incoming records). Two queries: a status-grouped count (bucketed into the
// pipeline stages vs DONE vs CANCELLED) plus a same-day count keyed on entryDate, mirroring
// the two-query shape customerLedger.service.js#getDebtors already uses for this kind of
// bucket-then-sum aggregation.
exports.getCourierTotals = async (req, res) => {
  try {
    const scopeWhere = await buildScopeWhere(req.user);

    const statusRows = await Courier.findAll({
      where: { ...scopeWhere, direction: "OUT" },
      attributes: ["status", [sequelize.fn("COUNT", sequelize.col("id")), "count"]],
      group: ["status"],
      raw: true,
    });

    let pendingDeliveries = 0;
    let deliveredCount = 0;
    let cancelledCount = 0;
    let totalDeliveries = 0;
    for (const row of statusRows) {
      const count = parseInt(row.count, 10) || 0;
      totalDeliveries += count;
      if (row.status === "DONE") deliveredCount += count;
      else if (row.status === "CANCELLED") cancelledCount += count;
      else pendingDeliveries += count;
    }

    const todayCount = await Courier.count({
      where: { ...scopeWhere, direction: "OUT", entryDate: dayjs().format("YYYY-MM-DD") },
    });

    return res.status(200).json({
      success: true,
      data: { totalDeliveries, pendingDeliveries, deliveredCount, cancelledCount, todayCount },
    });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

// GET /couriers/daily-trend?startDate=&endDate= — Courier dashboard trend chart. Same scope
// as getCourierTotals. Grouped by entryDate (already DATEONLY, no date-math needed) — counts
// shipments dispatched per day. Deliberately not mixed with completedDate (delivery date):
// the two are different axes and charting both together would misrepresent the data.
exports.getCourierDailyTrend = async (req, res) => {
  try {
    const scopeWhere = await buildScopeWhere(req.user);
    const { startDate, endDate } = req.query;
    const where = { ...scopeWhere, direction: "OUT" };

    if (startDate || endDate) {
      where.entryDate = {};
      if (startDate) where.entryDate[Op.gte] = startDate;
      if (endDate) where.entryDate[Op.lte] = endDate;
    }

    const rows = await Courier.findAll({
      where,
      attributes: ["entryDate", [sequelize.fn("COUNT", sequelize.col("id")), "shipments"]],
      group: ["entryDate"],
      order: [["entryDate", "ASC"]],
      raw: true,
    });

    return res.status(200).json({
      success: true,
      data: rows.map((row) => ({ date: row.entryDate, shipments: parseInt(row.shipments, 10) || 0 })),
    });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

// GET /couriers/export?format=pdf|excel — exports the exact same filtered dataset the
// Outgoing Courier list would show. If no filters are present, defaults to the current
// calendar month's entryDate range instead of exporting everything.
exports.exportCouriers = async (req, res) => {
  try {
    const user = req.user;
    const scopeWhere = await buildScopeWhere(user);

    const query = { ...req.query };
    if (query.direction === undefined) query.direction = "OUT";

    const hasFilters = !!(
      query.search ||
      query.startDate ||
      query.endDate ||
      query.deliveryMode ||
      (query.assignmentStatus && query.assignmentStatus !== "all")
    );
    if (!hasFilters) {
      query.startDate = dayjs().startOf("month").format("YYYY-MM-DD");
      query.endDate = dayjs().endOf("month").format("YYYY-MM-DD");
    }

    const where = await applyCourierFilters(scopeWhere, query);

    const couriers = await Courier.findAll({
      where,
      include: [
        { model: User, attributes: ["id", "name", "email"] },
        EXPORT_SALE_ITEM_INCLUDE,
        SALE_INCLUDE,
      ],
      order: [["entryDate", "DESC"], ["createdAt", "DESC"]],
    });

    const format = req.query.format === "pdf" ? "pdf" : "excel";
    if (format === "pdf") {
      return generateCourierPdf(couriers, res);
    }
    return await generateCourierExcel(couriers, res);
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

// GET /couriers/:id
exports.getCourierById = async (req, res) => {
  try {
    const { id } = req.params;
    const user = req.user;

    const courier = await Courier.findByPk(id, {
      include: [
        { model: User, attributes: ["id", "name", "email"] },
        SALE_ITEM_INCLUDE,
        SALE_INCLUDE,
      ],
    });

    if (!courier) {
      return res.status(404).json({ success: false, message: "Courier not found" });
    }

    // Backend enforces scope — frontend cannot bypass this
    const allowed = await verifyScope(courier, user);
    if (!allowed) {
      return res.status(403).json({ success: false, message: "Access denied: courier is outside your allowed scope" });
    }

    // Outgoing/Incoming Courier are independently permissioned — the record's own direction
    // decides which one applies (unknown until after the fetch above).
    if (!(await requireCourierRecordAccess(req, res, courier, "read"))) return;

    return res.status(200).json({ success: true, data: courier });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// GET /couriers/:id/serials — the serial-number picker/viewer data for this courier's whole
// shipment (every non-cancelled Courier row sharing its saleId, or just this row if it isn't
// sale-linked). Served from the Courier module itself, gated by the same courier scope and
// direction permission as getCourierById, so a Courier Employee never needs Sells/Products
// access just to see or pick serials. Per line:
//  - assigned:  units currently held for that SaleItem (RESERVED, else SOLD — same precedence
//               reassignSerials uses); requiredCount is how many the line must hold (its
//               quantity) — assigned can be shorter, in which case the picker asks for the rest.
//  - available: AVAILABLE units of that product only (never RESERVED/SOLD/RETURNED/DAMAGED/LOST,
//               so a unit held by another sale/line can't be offered). Assigned units are not
//               repeated here; the picker merges the two.
exports.getCourierSerials = async (req, res) => {
  try {
    const courier = await Courier.findByPk(req.params.id);
    if (!courier) {
      return res.status(404).json({ success: false, message: "Courier not found" });
    }

    const allowed = await verifyScope(courier, req.user);
    if (!allowed) {
      return res.status(403).json({ success: false, message: "Access denied: courier is outside your allowed scope" });
    }
    if (!(await requireCourierRecordAccess(req, res, courier, "read"))) return;

    const rows = courier.saleId
      ? rowsOfEntry(
          await Courier.findAll({
            where: { saleId: courier.saleId, status: { [Op.ne]: "CANCELLED" } },
            order: [["id", "ASC"]],
          }),
          separateEntryKey(courier.shipmentGroupId)
        )
      : [courier];
    const lineRows = rows.filter((c) => c.saleItemId);
    const saleItemIds = [...new Set(lineRows.map((c) => c.saleItemId))];

    const items = saleItemIds.length
      ? await SaleItem.findAll({
          where: { id: saleItemIds },
          include: [{ model: Product, attributes: ["id", "name", "productType", "isMasterProduct"] }],
        })
      : [];
    const itemsById = new Map(items.map((i) => [i.id, i]));

    const held = saleItemIds.length
      ? await SerialUnit.findAll({
          where: { saleItemId: saleItemIds, status: { [Op.in]: ["RESERVED", "SOLD"] } },
          attributes: ["id", "serialNumber", "status", "saleItemId", "productId", "autoPicked"],
          order: [["id", "ASC"]],
        })
      : [];

    const serializedProductIds = [
      ...new Set(items.filter((i) => i.Product?.productType === "SERIALIZED" && i.Product?.isMasterProduct !== false).map((i) => i.productId)),
    ];
    const availableUnits = serializedProductIds.length
      ? await SerialUnit.findAll({
          where: { productId: serializedProductIds, status: "AVAILABLE" },
          attributes: ["id", "serialNumber", "productId"],
          order: [["id", "ASC"]],
        })
      : [];

    const data = lineRows
      .map((c) => {
        const item = itemsById.get(c.saleItemId);
        if (!item) return null;
        // Quick Add / Other products are never serial-tracked, and a line removed after dispatch
        // has no serials left to pick.
        const isSerialized =
          item.Product?.productType === "SERIALIZED" && item.Product?.isMasterProduct !== false && item.fulfillmentStatus !== "CANCELLED";
        const heldForItem = held.filter((u) => u.saleItemId === item.id && u.productId === item.productId);
        const reserved = heldForItem.filter((u) => u.status === "RESERVED");
        const heldUnits = reserved.length > 0 ? reserved : heldForItem.filter((u) => u.status === "SOLD");
        // Units FIFO-held by older sale-creation code (SaleItem.serialsManuallySelected === false)
        // are offered as ordinary choices, not reported as assigned — the user picks manually,
        // and saving releases whichever of them weren't picked (see reassignSerials).
        const autoHeld = item.serialsManuallySelected === false;
        const assigned = (autoHeld ? [] : heldUnits).map((u) => ({
          id: u.id,
          serialNumber: u.serialNumber,
          status: u.status,
          autoPicked: !!u.autoPicked,
        }));
        const availableForItem = [
          ...(autoHeld ? heldUnits : []),
          ...availableUnits.filter((u) => u.productId === item.productId),
        ]
          .sort((a, b) => a.id - b.id)
          .map((u) => ({ id: u.id, serialNumber: u.serialNumber }));
        return {
          courierId: c.id,
          saleItemId: item.id,
          productId: item.productId,
          productName: item.Product?.name || c.productName || null,
          isSerialized,
          // Other / Quick Add line — not inventory, so it has no serial units to pick from; its
          // optional free-text serial number lives on the Courier row itself instead.
          isNonInventory: inventoryService.isNonInventoryProduct(item.Product),
          serialNumber: c.serialNumber || null,
          quantity: item.quantity,
          allocatedQuantity: item.allocatedQuantity,
          fulfilledQuantity: item.fulfilledQuantity,
          backorderedQuantity: item.backorderedQuantity,
          // The line's quantity (see inventoryService.expectedSerialCount), not assigned.length —
          // a line that's short of serials must ask for the full count so the missing ones get
          // picked, instead of treating the shortfall as the requirement.
          requiredCount: isSerialized ? inventoryService.expectedSerialCount(item) || heldUnits.length : 0,
          assigned: isSerialized ? assigned : [],
          available: isSerialized ? availableForItem : [],
          saleId: item.saleId,
          serialShortfall: isSerialized ? item.serialShortfall || 0 : 0,
          isRemoved: item.fulfillmentStatus === "CANCELLED",
          returnPendingQuantity: item.returnPendingQuantity,
        };
      })
      .filter(Boolean);

    return res.status(200).json({ success: true, data });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

// POST /couriers — manual (non-sale) entries only; sale-linked rows are always created by
// orderService.createOrder, never through this endpoint.
exports.createCourier = async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const user = req.user;
    const {
      name, email, phone,
      customerName, address, city, mobileNo, pincode,
      productName, charge, freePickup,
      courierName, trackId, kg, note, reason, entryDate, quantity,
      direction, deliveryMode, to, serialNumber,
    } = req.body || {};

    if (direction !== undefined && direction !== "IN" && direction !== "OUT") {
      await t.rollback();
      return res.status(400).json({ success: false, message: "direction must be either \"IN\" or \"OUT\"" });
    }

    if (!(await hasDirectionPermission(user, direction || "OUT", "create"))) {
      await t.rollback();
      return res.status(403).json({ success: false, message: "Insufficient permissions" });
    }

    if (deliveryMode && !DELIVERY_MODES.includes(deliveryMode)) {
      await t.rollback();
      return res.status(400).json({ success: false, message: `deliveryMode must be one of: ${DELIVERY_MODES.join(", ")}` });
    }

    const courier = await Courier.create(
      {
        name: name || customerName || null,
        email: email || null,
        phone: phone || mobileNo || null,
        customerName: customerName || name || null,
        address: address || null,
        city: city || null,
        pincode: pincode || null,
        mobileNo: mobileNo || phone || null,
        productName: productName || null,
        charge: charge !== undefined ? charge : null,
        freePickup: freePickup !== undefined ? freePickup : false,
        courierName: courierName || null,
        trackId: trackId || null,
        kg: kg !== undefined ? kg : null,
        // Initial status is always Pending — never trust a client-supplied status here.
        status: "PENDING",
        pending: true,
        note: note || null,
        reason: reason || null,
        completedDate: null,
        entryDate: entryDate || null,
        quantity: quantity !== undefined && quantity !== "" ? quantity : null,
        // Optional — never required; blank/whitespace is stored as null.
        serialNumber: serialNumber ? String(serialNumber).trim() || null : null,
        direction: direction || "OUT",
        // Defaults to "Courier" (a courier company handles delivery) — user-editable, and
        // "Office Pickup" is the only other option (customer collects in person).
        deliveryMode: deliveryMode || "COURIER",
        to: to || "Madhuram Motor",
        // Owner is always the creator — there's no manual "assign owner" path any more.
        userId: user.id,
      },
      { transaction: t }
    );

    // A manually-created Outgoing courier charge is Income — see
    // incomeSync.service.js#createIncomeForCourier (no-ops for Incoming/free/zero-charge rows).
    const incomeEntryDate = await createIncomeForCourier(courier, { transaction: t, userId: user.id });

    await t.commit();

    // Keep the monthly "Courier Charge" total (see Header.tsx) in sync — it's a live sum of
    // Outgoing, non-free, non-cancelled charges, not a hand-typed figure.
    await recalculateCourierChargeForDates([courier.entryDate]);
    if (incomeEntryDate) await recalculateDay(incomeEntryDate);

    return res.status(201).json({
      success: true,
      message: "Courier created successfully",
      data: courier,
    });
  } catch (err) {
    if (!t.finished) await t.rollback();
    return res.status(500).json({ success: false, message: err.message });
  }
};

// PUT /couriers/:id
exports.updateCourier = async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const { id } = req.params;
    const user = req.user;
    const {
      name, email, phone,
      customerName, address, city, mobileNo, pincode,
      productName, charge, freePickup,
      courierName, trackId, kg, note, reason, entryDate, quantity,
      status, serialNumbers, serialNumber, direction, deliveryMode, to,
      confirmNoStockRestore,
    } = req.body || {};

    if (direction !== undefined && direction !== "IN" && direction !== "OUT") {
      await t.rollback();
      return res.status(400).json({ success: false, message: "direction must be either \"IN\" or \"OUT\"" });
    }

    if (deliveryMode !== undefined && deliveryMode !== null && deliveryMode !== "" && !DELIVERY_MODES.includes(deliveryMode)) {
      await t.rollback();
      return res.status(400).json({ success: false, message: `deliveryMode must be one of: ${DELIVERY_MODES.join(", ")}` });
    }

    if (status !== undefined && !COURIER_STATUSES.includes(status)) {
      await t.rollback();
      return res.status(400).json({ success: false, message: `status must be one of: ${COURIER_STATUSES.join(", ")}` });
    }
    if (status === "WAITING_FOR_STOCK") {
      await t.rollback();
      return res
        .status(400)
        .json({ success: false, message: "status \"WAITING_FOR_STOCK\" is system-managed and cannot be set directly" });
    }

    const courier = await Courier.findByPk(id, { transaction: t, lock: true });
    if (!courier) {
      await t.rollback();
      return res.status(404).json({ success: false, message: "Courier not found" });
    }
    if (courier.status === "CANCELLED") {
      await t.rollback();
      return res.status(409).json({ success: false, message: "This courier entry was cancelled with its sale line and can't be edited" });
    }

    // Backend enforces scope
    const allowed = await verifyScope(courier, user);
    if (!allowed) {
      await t.rollback();
      return res.status(403).json({ success: false, message: "Access denied: courier is outside your allowed scope" });
    }

    // Outgoing/Incoming Courier are independently permissioned — gate on the record's current
    // direction (not the transaction-response helper, since this path needs to roll back first).
    if (!(await hasDirectionPermission(user, courier.direction, "update"))) {
      await t.rollback();
      return res.status(403).json({ success: false, message: "Insufficient permissions" });
    }

    // Captured before any field is mutated below — needed to also recalculate the OLD month's
    // Courier Charge total if this edit moves the entryDate across a month boundary.
    const originalEntryDate = courier.entryDate;

    // Update fields — only override if provided
    if (customerName !== undefined) courier.customerName = customerName;
    if (name !== undefined) courier.name = name;
    if (email !== undefined) courier.email = email;
    if (phone !== undefined) courier.phone = phone;
    if (address !== undefined) courier.address = address;
    if (mobileNo !== undefined) courier.mobileNo = mobileNo;
    if (pincode !== undefined) courier.pincode = pincode;
    if (productName !== undefined) courier.productName = productName;
    if (charge !== undefined) courier.charge = charge;
    if (freePickup !== undefined) courier.freePickup = freePickup;
    if (courierName !== undefined) courier.courierName = courierName;
    if (trackId !== undefined) courier.trackId = trackId;
    if (kg !== undefined) courier.kg = kg;
    if (note !== undefined) courier.note = note;
    if (reason !== undefined) courier.reason = reason;
    if (entryDate !== undefined) courier.entryDate = entryDate;
    // Optional free-text serial — an explicit empty value clears it.
    if (serialNumber !== undefined) courier.serialNumber = serialNumber ? String(serialNumber).trim() || null : null;
    // A sale-linked row's quantity is owned by its SaleItem (which the reserved/sold serial
    // units are tied to) — editing it here would desync Product -> Quantity -> Serial Numbers.
    if (quantity !== undefined && !courier.saleItemId) courier.quantity = quantity !== "" ? quantity : null;
    if (direction !== undefined) courier.direction = direction;
    if (deliveryMode !== undefined) courier.deliveryMode = deliveryMode || "COURIER";
    if (to !== undefined) courier.to = to || "Madhuram Motor";

    // City is editable by any user, regardless of role or entry source.
    if (city !== undefined) courier.city = city;

    // Status pipeline: Pending -> Waiting for Stock -> In Progress -> Out for Delivery -> Done.
    // Waiting for Stock is only ever entered/left automatically (see inventory.service.js's
    // tryFulfillReadyGroup) — a courier stuck there can't be manually advanced until the whole
    // shipment group is ready, and non-Admin cannot move a courier backward (only Admin can
    // correct mistakes).
    const previousStatus = courier.status;
    if (status !== undefined && status !== previousStatus) {
      if (previousStatus === "WAITING_FOR_STOCK") {
        await t.rollback();
        return res.status(400).json({
          success: false,
          message: "This shipment is waiting for stock and will become available for processing automatically once every product in it is in stock.",
        });
      }
      if (user.roleName !== "Admin" && STATUS_RANK[status] < STATUS_RANK[previousStatus]) {
        await t.rollback();
        return res.status(400).json({ success: false, message: "Cannot move a courier status backward" });
      }
      if (STATUS_RANK[status] < STATUS_RANK[previousStatus] && (await removedLineIds([courier], t)).size > 0) {
        await t.rollback();
        return res.status(409).json({ success: false, message: REMOVED_LINE_MESSAGE });
      }
      if (movesBackBeforeDispatch(previousStatus, status) && confirmNoStockRestore !== true) {
        await t.rollback();
        return res.status(409).json({ success: false, code: "CONFIRM_NO_STOCK_RESTORE", message: NO_STOCK_RESTORE_MESSAGE });
      }
      courier.status = status;
    }
    courier.pending = courier.status !== "DONE";

    // Auto-stamp the delivered date the moment a courier reaches Done — there's no manual
    // "Delivered Date" field on the edit form any more.
    if (previousStatus !== "DONE" && courier.status === "DONE" && !courier.completedDate) {
      courier.completedDate = new Date().toISOString().slice(0, 10);
    }

    // The only place serial numbers are assigned to a sale line (the Sells module never picks
    // them). Sets this line's serials to exactly the submitted selection — reserved (not yet
    // fulfilled) or already sold — inside this save's transaction, so a failed save assigns
    // nothing (see inventoryService.reassignSerials). An empty array leaves it "Not Selected".
    if (Array.isArray(serialNumbers) && courier.saleItemId) {
      const saleItem = await SaleItem.findByPk(courier.saleItemId, { transaction: t, lock: true });
      if (saleItem && saleItem.fulfillmentStatus !== "CANCELLED") {
        await inventoryService.reassignSerials(
          { saleItemId: saleItem.id, productId: saleItem.productId, serialNumbers, userId: user.id },
          { transaction: t }
        );
      }
    }

    await courier.save({ transaction: t });

    // Out for Delivery, or Done (Office Pickup handover): the goods leave now, so the line's
    // reserved stock is deducted. Runs after reassignSerials above, so serials picked in this same
    // save count; a serialized line without all its serials picked fails the whole save
    // (see inventoryService.dispatchCourierLines).
    if (courier.saleItemId && courier.status !== previousStatus && STATUS_RANK[courier.status] >= STATUS_RANK.OUT_FOR_DELIVERY) {
      await inventoryService.dispatchCourierLines([courier.saleItemId], { userId: user.id, transaction: t });
    }
    // A resend going out: its charge counts in today's month (the Courier Charge recalculation
    // below covers both the original and the new entry date).
    if (courier.status !== previousStatus && STATUS_RANK[courier.status] >= STATUS_RANK.OUT_FOR_DELIVERY) {
      await stampResendEntryDate(courier, { transaction: t });
    }

    // charge/freePickup/entryDate/direction/status(CANCELLED via order cancellation) can all
    // move this record in or out of the current Courier Charge sum — recalc both the old and
    // new entryDate's month to be safe.
    await recalculateCourierChargeForDates([originalEntryDate, courier.entryDate], { transaction: t });

    // Keep the linked Account -> Income entry (if any) in sync with this edit — see
    // incomeSync.service.js#syncIncomeForCourierUpdate.
    const incomeEntryDate = await syncIncomeForCourierUpdate(courier, { transaction: t });

    await t.commit();

    if (incomeEntryDate) await recalculateDay(incomeEntryDate);

    // Notify the salesperson who created the linked sale when it's marked Done.
    if (previousStatus !== "DONE" && courier.status === "DONE" && courier.saleId) {
      const sale = await Sale.findByPk(courier.saleId, { attributes: ["id", "invoiceNumber", "customerName", "createdBy"] });
      if (sale && sale.createdBy) {
        await notify([
          {
            recipientModule: "account", // Notification.recipientModule is required; ignored once recipientUserId targets a specific user
            recipientUserId: sale.createdBy,
            type: "ORDER_FULFILLED",
            title: "Order Delivered",
            message: `Invoice ${sale.invoiceNumber}: ${courier.productName || "order"} for ${sale.customerName} marked Done by the courier team.`,
            referenceType: "sale",
            referenceId: sale.id,
            event: "order_delivered",
            payload: { sale: { id: sale.id, invoiceNumber: sale.invoiceNumber }, courierId: courier.id },
          },
        ]);
      }
    }

    return res.status(200).json({
      success: true,
      message: "Courier updated successfully",
      data: courier,
    });
  } catch (err) {
    if (!t.finished) await t.rollback();
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

// PUT /couriers/sale/:saleId — updates the status across every Courier row created for one sale
// at once. One sales entry produces one Courier row per product line (see
// order.service.js#createOrder) — the frontend groups them into a single entry keyed on saleId
// (utils/groupCouriers.ts) and this is that entry's Truck/status action, so a status set here is
// consistent across every product in the sale instead of drifting per-row (which previously left
// siblings showing "Mixed"). Scoped to saleId rather than shipmentGroupId so a "Ship Available
// Products" split (which moves some rows to a second shipmentGroupId — see updateShipmentType
// below) still lands on the same one Courier entry instead of splitting it in the UI.
exports.updateCourierBySale = async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const { saleId } = req.params;
    const user = req.user;
    // entryKey: set for a separately sent product's own entry, omitted for the original parcel.
    const { status, confirmNoStockRestore, entryKey } = req.body || {};

    if (status !== undefined && !COURIER_STATUSES.includes(status)) {
      await t.rollback();
      return res.status(400).json({ success: false, message: `status must be one of: ${COURIER_STATUSES.join(", ")}` });
    }
    if (status === "WAITING_FOR_STOCK") {
      await t.rollback();
      return res
        .status(400)
        .json({ success: false, message: "status \"WAITING_FOR_STOCK\" is system-managed and cannot be set directly" });
    }

    // Cancelled rows (removed sale lines) are left alone — a sale-wide status change used to set
    // them back to the new status, bringing a removed product back into the shipment.
    const groupRows = rowsOfEntry(
      await Courier.findAll({ where: { saleId, status: { [Op.ne]: "CANCELLED" } }, order: [["id", "ASC"]], transaction: t, lock: true }),
      entryKey
    );
    if (groupRows.length === 0) {
      await t.rollback();
      return res.status(404).json({ success: false, message: "No courier records found for this sale" });
    }

    const allowed = await verifyScope(groupRows[0], user);
    if (!allowed) {
      await t.rollback();
      return res.status(403).json({ success: false, message: "Access denied: shipment is outside your allowed scope" });
    }
    if (!(await hasDirectionPermission(user, groupRows[0].direction, "update"))) {
      await t.rollback();
      return res.status(403).json({ success: false, message: "Insufficient permissions" });
    }

    // The shipment's current status comes from a product still on the sale, not from a removed one.
    const removedIds = await removedLineIds(groupRows, t);
    const previousStatus = (groupRows.find((c) => !removedIds.has(c.saleItemId)) || groupRows[0]).status;
    if (status !== undefined && status !== previousStatus) {
      if (previousStatus === "WAITING_FOR_STOCK") {
        await t.rollback();
        return res.status(400).json({
          success: false,
          message: "This shipment is waiting for stock and will become available for processing automatically once every product in it is in stock.",
        });
      }
      if (user.roleName !== "Admin" && STATUS_RANK[status] < STATUS_RANK[previousStatus]) {
        await t.rollback();
        return res.status(400).json({ success: false, message: "Cannot move a courier status backward" });
      }
      if (movesBackBeforeDispatch(previousStatus, status) && confirmNoStockRestore !== true) {
        await t.rollback();
        return res.status(409).json({ success: false, code: "CONFIRM_NO_STOCK_RESTORE", message: NO_STOCK_RESTORE_MESSAGE });
      }
    }

    const entryDates = groupRows.map((c) => c.entryDate);
    const today = new Date().toISOString().slice(0, 10);

    // Rows still Waiting for Stock can't move (their product isn't in stock yet) — they're left
    // behind and named in the response, so the status change is never silently partial.
    const skippedWaiting = [];
    for (const courier of groupRows) {
      // A removed product's row only ever moves forward (its parcel arriving), never back.
      if (status !== undefined && removedIds.has(courier.saleItemId) && STATUS_RANK[status] < STATUS_RANK[courier.status]) continue;
      if (status !== undefined && status !== courier.status && courier.status === "WAITING_FOR_STOCK") {
        skippedWaiting.push(courier.productName || `item #${courier.saleItemId}`);
      }
      if (status !== undefined && status !== courier.status && courier.status !== "WAITING_FOR_STOCK") {
        courier.status = status;
        courier.pending = courier.status !== "DONE";
        if (courier.status === "DONE" && !courier.completedDate) {
          courier.completedDate = today;
        }
        await courier.save({ transaction: t });
        // Same stock deduction at Out for Delivery / Done as updateCourier.
        if (courier.saleItemId && STATUS_RANK[courier.status] >= STATUS_RANK.OUT_FOR_DELIVERY) {
          await inventoryService.dispatchCourierLines([courier.saleItemId], { userId: user.id, transaction: t });
        }
        // Same resend entry date as updateCourier; the new date's month is recalculated too.
        if (STATUS_RANK[courier.status] >= STATUS_RANK.OUT_FOR_DELIVERY && (await stampResendEntryDate(courier, { transaction: t }))) {
          entryDates.push(courier.entryDate);
        }
      }
    }

    await recalculateCourierChargeForDates(entryDates, { transaction: t });

    await t.commit();

    // Notify the salesperson who created the linked sale when the shipment is marked Done —
    // once per sale, not once per product row.
    if (previousStatus !== "DONE" && status === "DONE") {
      const sale = await Sale.findByPk(saleId, { attributes: ["id", "invoiceNumber", "customerName", "createdBy"] });
      if (sale && sale.createdBy) {
        const productNames = groupRows.map((c) => c.productName).filter(Boolean).join(", ");
        await notify([
          {
            recipientModule: "account",
            recipientUserId: sale.createdBy,
            type: "ORDER_FULFILLED",
            title: "Order Delivered",
            message: `Invoice ${sale.invoiceNumber}: ${productNames || "order"} for ${sale.customerName} marked Done by the courier team.`,
            referenceType: "sale",
            referenceId: sale.id,
            event: "order_delivered",
            payload: { sale: { id: sale.id, invoiceNumber: sale.invoiceNumber } },
          },
        ]);
      }
    }

    const updated = await Courier.findAll({
      where: { saleId, status: { [Op.ne]: "CANCELLED" } },
      include: [{ model: User, attributes: ["id", "name", "email"] }, SALE_ITEM_INCLUDE, SALE_INCLUDE],
    });

    return res.status(200).json({
      success: true,
      message: skippedWaiting.length
        ? `Status updated, except ${skippedWaiting.join(", ")} — still Waiting for Stock`
        : "Courier shipment updated successfully",
      skippedWaiting,
      data: updated,
    });
  } catch (err) {
    if (!t.finished) await t.rollback();
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

// POST /couriers/:id/delivery-failed — the courier came back undelivered after Out for Delivery.
// Acts on the whole shipment: every Out for Delivery row of the same sale (just this row for a
// manual entry). The stock comes back and is reserved again for the same sale and the same serials
// (inventoryService.reverseDispatch), and the rows go back to Pending so they can be sent again.
// This is the sanctioned way back from Out for Delivery — unlike moving the status back, it
// restores stock. Admin and Courier roles only.
const DELIVERY_FAILED_ROLES = ["Admin", "Courier"];
exports.markDeliveryFailed = async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const user = req.user;
    const reason = req.body && req.body.reason ? String(req.body.reason).trim().slice(0, 500) : "";

    if (!DELIVERY_FAILED_ROLES.includes(user.roleName)) {
      await t.rollback();
      return res.status(403).json({ success: false, message: "Only Admin or Courier staff can mark a delivery as failed" });
    }

    const courier = await Courier.findByPk(req.params.id, { transaction: t, lock: true });
    if (!courier) {
      await t.rollback();
      return res.status(404).json({ success: false, message: "Courier not found" });
    }
    if (!(await verifyScope(courier, user))) {
      await t.rollback();
      return res.status(403).json({ success: false, message: "Access denied: courier is outside your allowed scope" });
    }
    if (!(await hasDirectionPermission(user, courier.direction, "update"))) {
      await t.rollback();
      return res.status(403).json({ success: false, message: "Insufficient permissions" });
    }

    const outRows = courier.saleId
      ? rowsOfEntry(
          await Courier.findAll({ where: { saleId: courier.saleId, status: "OUT_FOR_DELIVERY" }, order: [["id", "ASC"]], transaction: t, lock: true }),
          separateEntryKey(courier.shipmentGroupId)
        )
      : courier.status === "OUT_FOR_DELIVERY"
        ? [courier]
        : [];
    const removedIds = await removedLineIds(outRows, t);
    const rows = outRows.filter((c) => !removedIds.has(c.saleItemId));
    if (rows.length === 0 && outRows.length > 0) {
      await t.rollback();
      return res.status(409).json({ success: false, message: REMOVED_LINE_MESSAGE });
    }
    if (rows.length === 0) {
      await t.rollback();
      return res.status(400).json({ success: false, message: "Only a shipment that is Out for Delivery can be marked as delivery failed" });
    }

    const reversed = await inventoryService.reverseDispatch(
      rows.map((r) => r.saleItemId).filter(Boolean),
      { userId: user.id, reason, transaction: t }
    );

    // Keep this attempt's charge and tracking number (courierAttempt.model.js), then clear them on
    // the row so the resend's own charge/tracking are entered fresh instead of overwriting these.
    // The monthly Courier Charge total counts both (courierCharge.service.js).
    const stamp = dayjs().format("DD/MM/YYYY");
    for (const row of rows) {
      const previousAttempts = await CourierAttempt.count({ where: { courierId: row.id }, transaction: t });
      await CourierAttempt.create(
        {
          courierId: row.id,
          attemptNo: previousAttempts + 1,
          courierName: row.courierName,
          trackId: row.trackId,
          charge: row.charge,
          freePickup: !!row.freePickup,
          entryDate: row.entryDate,
          reason: reason || null,
          createdBy: user.id,
        },
        { transaction: t }
      );
      row.charge = null;
      row.trackId = null;
      row.status = "PENDING";
      row.pending = true;
      row.note = [row.note, `Delivery failed ${stamp}${reason ? `: ${reason}` : ""}`].filter(Boolean).join("\n");
      await row.save({ transaction: t });
    }
    // Total is unchanged (the charge moved from the row to its attempt) — recalculated anyway so it
    // can never drift.
    await recalculateCourierChargeForDates(rows.map((r) => r.entryDate), { transaction: t });

    await t.commit();

    return res.status(200).json({
      success: true,
      message: "Delivery marked as failed — stock is back and reserved for this sale; the shipment is Pending again",
      data: { courierIds: rows.map((r) => r.id), reversed },
    });
  } catch (err) {
    if (!t.finished) await t.rollback();
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

// DELETE /couriers/sale/:saleId — deletes every Courier row created for one sale at
// once (the grouped entry's Delete action — see Couriers.tsx#renderGroupRow). Deleting rows
// individually would orphan siblings still sharing the group's shared fields, so this always
// removes the whole shipment together, same scope/permission checks as the single-row delete.
exports.deleteCourierBySale = async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const { saleId } = req.params;
    const user = req.user;

    const groupRows = rowsOfEntry(await Courier.findAll({ where: { saleId }, transaction: t, lock: true }), req.query.entryKey);
    if (groupRows.length === 0) {
      await t.rollback();
      return res.status(404).json({ success: false, message: "No courier records found for this sale" });
    }

    const allowed = await verifyScope(groupRows[0], user);
    if (!allowed) {
      await t.rollback();
      return res.status(403).json({ success: false, message: "Access denied: shipment is outside your allowed scope" });
    }
    if (!(await hasDirectionPermission(user, groupRows[0].direction, "delete"))) {
      await t.rollback();
      return res.status(403).json({ success: false, message: "Insufficient permissions" });
    }

    if (await hasUndispatchedStock(groupRows.map((c) => c.saleItemId), t)) {
      await t.rollback();
      return res.status(409).json({ success: false, message: UNDISPATCHED_DELETE_MESSAGE });
    }

    const entryDates = groupRows.map((c) => c.entryDate);
    await Courier.destroy({ where: { id: groupRows.map((c) => c.id) }, transaction: t, force: true });
    await closeNonInventoryLines(groupRows.map((c) => c.saleItemId), { userId: user.id, transaction: t });
    await recalculateCourierChargeForDates(entryDates, { transaction: t });

    await t.commit();

    return res.status(200).json({
      success: true,
      message: "Courier shipment deleted successfully",
    });
  } catch (err) {
    if (!t.finished) await t.rollback();
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

// PUT /couriers/:id/shipment-type — Ship Complete Order vs Ship Available Products. Acts on the
// whole shipment group the given courier belongs to, not just the one row.
exports.updateShipmentType = async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const { id } = req.params;
    const user = req.user;
    const { shipmentType } = req.body || {};

    if (shipmentType !== "SHIP_COMPLETE" && shipmentType !== "SHIP_AVAILABLE") {
      await t.rollback();
      return res
        .status(400)
        .json({ success: false, message: "shipmentType must be either \"SHIP_COMPLETE\" or \"SHIP_AVAILABLE\"" });
    }

    const courier = await Courier.findByPk(id, { transaction: t, lock: true });
    if (!courier) {
      await t.rollback();
      return res.status(404).json({ success: false, message: "Courier not found" });
    }

    const allowed = await verifyScope(courier, user);
    if (!allowed) {
      await t.rollback();
      return res.status(403).json({ success: false, message: "Access denied: courier is outside your allowed scope" });
    }

    if (!courier.shipmentGroupId) {
      await t.rollback();
      return res.status(400).json({ success: false, message: "This courier record has no shipment group to change" });
    }

    if (courier.shipmentType === shipmentType) {
      await t.commit();
      return res.status(200).json({ success: true, message: "Shipment type unchanged", data: [courier] });
    }

    const groupRows = await Courier.findAll({
      where: { shipmentGroupId: courier.shipmentGroupId, status: { [Op.ne]: "CANCELLED" } },
      transaction: t,
      lock: true,
    });

    const waitingRank = STATUS_RANK.WAITING_FOR_STOCK;
    const alreadyProgressed = groupRows.some((c) => STATUS_RANK[c.status] > waitingRank);
    if (alreadyProgressed) {
      await t.rollback();
      return res
        .status(400)
        .json({ success: false, message: "Cannot change shipment type — this shipment has already started processing" });
    }

    const saleItemIds = groupRows.map((c) => c.saleItemId).filter(Boolean);
    const saleItems = saleItemIds.length
      ? await SaleItem.findAll({ where: { id: saleItemIds }, transaction: t, lock: true })
      : [];
    const itemsById = new Map(saleItems.map((i) => [i.id, i]));

    if (shipmentType === "SHIP_COMPLETE") {
      // Merging back to "wait for everything" — just relabel the group, no row movement needed.
      for (const c of groupRows) {
        c.shipmentType = "SHIP_COMPLETE";
        await c.save({ transaction: t });
      }
      await t.commit();
      const updated = await Courier.findAll({ where: { shipmentGroupId: courier.shipmentGroupId } });
      return res.status(200).json({ success: true, message: "Shipment type updated", data: updated });
    }

    // shipmentType === "SHIP_AVAILABLE"
    const isRowReady = (c) => {
      const item = c.saleItemId ? itemsById.get(c.saleItemId) : null;
      return !item || item.backorderedQuantity === 0;
    };
    const allReady = groupRows.every(isRowReady);

    if (allReady) {
      for (const c of groupRows) {
        c.shipmentType = "SHIP_AVAILABLE";
        await c.save({ transaction: t });
      }
      await inventoryService.tryFulfillReadyGroup(courier.shipmentGroupId, { userId: user.id, transaction: t });
      await t.commit();
      const updated = await Courier.findAll({ where: { shipmentGroupId: courier.shipmentGroupId } });
      return res.status(200).json({ success: true, message: "Shipment type updated", data: updated });
    }

    // Mixed availability — split into two new groups, computing the next unused letter suffix
    // per saleId so re-splitting a remainder later can't collide with an earlier split.
    const existingGroups = await Courier.findAll({
      where: { saleId: courier.saleId },
      attributes: ["shipmentGroupId"],
      transaction: t,
    });
    const basePrefix = separateEntryKey(courier.shipmentGroupId) || `SALE-${courier.saleId}`;
    const usedSuffixes = new Set(
      existingGroups.map((c) => c.shipmentGroupId).filter((g) => g && g.startsWith(basePrefix)).map((g) => g.slice(basePrefix.length))
    );
    const nextSuffix = () => {
      for (let i = 0; i < 26; i++) {
        const suffix = `-${String.fromCharCode(65 + i)}`;
        if (!usedSuffixes.has(suffix)) {
          usedSuffixes.add(suffix);
          return suffix;
        }
      }
      throw new Error("Ran out of shipment group letters for this sale");
    };

    const availableGroupId = `${basePrefix}${nextSuffix()}`;
    const waitingGroupId = `${basePrefix}${nextSuffix()}`;

    for (const c of groupRows) {
      const ready = isRowReady(c);
      c.shipmentGroupId = ready ? availableGroupId : waitingGroupId;
      c.shipmentType = ready ? "SHIP_AVAILABLE" : "SHIP_COMPLETE";
      c.status = ready ? "PENDING" : "WAITING_FOR_STOCK";
      c.pending = true;
      await c.save({ transaction: t });
    }

    await inventoryService.tryFulfillReadyGroup(availableGroupId, { userId: user.id, transaction: t });

    await t.commit();

    const updated = await Courier.findAll({ where: { shipmentGroupId: { [Op.in]: [availableGroupId, waitingGroupId] } } });
    return res.status(200).json({ success: true, message: "Shipment split into available and waiting entries", data: updated });
  } catch (err) {
    if (!t.finished) await t.rollback();
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

// PUT /couriers/:id/done — Incoming-only workflow. In one transaction: marks the Incoming
// courier Done, creates the mirrored Outgoing Courier record, and creates the Accounts
// (Expense) entry for the courier charge. Row-locked so a repeated click can never create a
// second Outgoing/Accounts pair — a concurrent second request blocks on the lock, then sees
// status already DONE and is rejected before it writes anything.
exports.completeIncomingCourier = async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const { id } = req.params;
    const user = req.user;

    const courier = await Courier.findByPk(id, { transaction: t, lock: true });
    if (!courier) {
      await t.rollback();
      return res.status(404).json({ success: false, message: "Courier not found" });
    }

    if (courier.direction !== "IN") {
      await t.rollback();
      return res.status(400).json({ success: false, message: "Only Incoming Courier entries can be completed this way" });
    }

    const allowed = await verifyScope(courier, user);
    if (!allowed) {
      await t.rollback();
      return res.status(403).json({ success: false, message: "Access denied: courier is outside your allowed scope" });
    }

    if (courier.status === "DONE") {
      await t.rollback();
      return res.status(400).json({ success: false, message: "This incoming courier has already been completed" });
    }

    const today = dayjs().format("YYYY-MM-DD");

    const outgoing = await Courier.create(
      {
        name: courier.customerName || courier.name || null,
        customerName: courier.customerName || courier.name || null,
        address: courier.address,
        city: courier.city,
        pincode: courier.pincode,
        mobileNo: courier.mobileNo,
        phone: courier.phone,
        productName: courier.productName,
        charge: courier.charge,
        freePickup: courier.freePickup,
        // Not copied: the customer's incoming courier company has no bearing on which company
        // our team picks to ship it back out — left null for them to set via the normal edit flow.
        courierName: null,
        kg: courier.kg,
        quantity: courier.quantity,
        note: `Auto-created from Incoming Courier #${courier.id}`,
        entryDate: today,
        status: "PENDING",
        pending: true,
        direction: "OUT",
        userId: courier.userId,
        linkedCourierId: courier.id,
      },
      { transaction: t }
    );

    const accountEntry = await AccountEntry.create(
      {
        entryType: "EXPENSE",
        category: "Courier",
        customerName: courier.customerName || courier.name || null,
        customerPhone: courier.mobileNo || courier.phone || null,
        productName: courier.productName || null,
        description: `Incoming courier charge — ${courier.customerName || courier.name || "Unknown customer"}${courier.productName ? ` (${courier.productName})` : ""}`,
        amount: courier.charge || 0,
        entryDate: today,
        referenceType: "courier",
        referenceId: courier.id,
        courierId: courier.id,
        // Auto-created expenses go through the same approval workflow as manually-added ones —
        // an Admin must approve before it counts toward the Total Out balance.
        status: "PENDING",
        createdBy: user.id,
      },
      { transaction: t }
    );

    courier.status = "DONE";
    courier.pending = false;
    courier.completedDate = courier.completedDate || today;
    courier.linkedCourierId = outgoing.id;
    await courier.save({ transaction: t });

    // The auto-created Outgoing record carries over `charge`/`freePickup` — count it in this
    // month's Courier Charge total same as any other Outgoing courier.
    await recalculateCourierChargeForDates([outgoing.entryDate], { transaction: t });

    await t.commit();

    // Feed the Account daily balance rollup (runs its own transaction — see
    // services/dailyBalance.service.js).
    await recalculateDay(today);

    const notifyMessage = `Incoming Courier completed for ${courier.customerName || courier.name || "Unknown customer"} – ${courier.productName || "item"}.`;
    await notify([
      {
        recipientModule: "admin",
        type: "INCOMING_COURIER_COMPLETED",
        title: "Incoming Courier Completed",
        message: notifyMessage,
        referenceType: "courier",
        referenceId: courier.id,
        event: "incoming_courier_done",
        payload: { courierId: courier.id, outgoingCourierId: outgoing.id, accountEntryId: accountEntry.id },
      },
      {
        recipientModule: "couriers",
        recipientUserId: courier.userId,
        type: "INCOMING_COURIER_COMPLETED",
        title: "Incoming Courier Completed",
        message: notifyMessage,
        referenceType: "courier",
        referenceId: courier.id,
        event: "incoming_courier_done",
        payload: { courierId: courier.id, outgoingCourierId: outgoing.id, accountEntryId: accountEntry.id },
      },
      {
        recipientModule: "admin",
        type: "EXPENSE_PENDING_APPROVAL",
        title: "New Expense Pending Approval",
        message: `₹${Number(accountEntry.amount).toLocaleString("en-IN")} expense requires your approval.`,
        referenceType: "accountEntry",
        referenceId: accountEntry.id,
        event: "expense_pending_approval",
        payload: { expenseId: accountEntry.id },
      },
    ]);

    return res.status(200).json({
      success: true,
      message: "Incoming courier marked Done — Outgoing Courier and Accounts entries created",
      data: { courier, outgoingCourier: outgoing, accountEntry },
    });
  } catch (err) {
    if (!t.finished) await t.rollback();
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

// DELETE /couriers/:id
exports.deleteCourier = async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const { id } = req.params;
    const user = req.user;

    const courier = await Courier.findByPk(id, { transaction: t, lock: true });
    if (!courier) {
      await t.rollback();
      return res.status(404).json({ success: false, message: "Courier not found" });
    }

    // Backend enforces scope
    const allowed = await verifyScope(courier, user);
    if (!allowed) {
      await t.rollback();
      return res.status(403).json({ success: false, message: "Access denied: courier is outside your allowed scope" });
    }

    if (!(await requireCourierRecordAccess(req, res, courier, "delete"))) {
      await t.rollback();
      return;
    }

    if (await hasUndispatchedStock([courier.saleItemId], t)) {
      await t.rollback();
      return res.status(409).json({ success: false, message: UNDISPATCHED_DELETE_MESSAGE });
    }

    const { entryDate } = courier;
    // Remove the linked Income entry (if any) before the courier itself is gone — see
    // incomeSync.service.js#removeIncomeForCourier.
    const removedIncomeDate = await removeIncomeForCourier(courier.id, { transaction: t });
    const { saleItemId, shipmentGroupId } = courier;
    await courier.destroy({ transaction: t, force: true });
    await closeNonInventoryLines([saleItemId], { userId: user.id, transaction: t });
    await recalculateCourierChargeForDates([entryDate], { transaction: t });
    if (saleItemId && shipmentGroupId) {
      // The group may have been waiting only on the deleted row — release the rest for processing.
      await inventoryService.tryFulfillReadyGroup(shipmentGroupId, { userId: user.id, transaction: t });
    }

    await t.commit();

    if (removedIncomeDate) await recalculateDay(removedIncomeDate);

    return res.status(200).json({
      success: true,
      message: "Courier deleted successfully",
    });
  } catch (err) {
    if (!t.finished) await t.rollback();
    return res.status(500).json({ success: false, message: err.message });
  }
};
