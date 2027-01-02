const { Op } = require("sequelize");
const sequelize = require("../config/db");
const { Product, Stock, StockMovement, SerialUnit, SaleItem, Sale, Courier, SerialHistory, User } = require("../models");

// No per-product threshold field exists yet — a single constant is enough for now,
// trivial to promote to a Product column later if the business wants it configurable.
const LOW_STOCK_THRESHOLD = 5;

// Product types that carry a Stock row and go through the exact same reserve/fulfill/receive
// mechanics. HARDWARE_ORDER_BASED is stock-tracked identically to NON_SERIAL — it just always
// starts at quantity 0 and is expected to sit backordered until "Receive Stock" is used against
// it once the hardware has been arranged/purchased for a specific order. SOFTWARE and SERIALIZED
// are each handled by their own dedicated branch wherever this constant is checked.
const STOCK_TRACKED_TYPES = ["NON_SERIAL", "HARDWARE_ORDER_BASED"];

// Every exported function accepts an optional { transaction }. If omitted, the function
// opens and commits/rolls back its own transaction (self-contained, callable directly from
// a controller). If passed, it participates in the caller's transaction and never
// commits/rolls back itself (composable — lets order.service run several of these atomically).
const withTransaction = async (transaction, fn) => {
  if (transaction) return fn(transaction);
  const t = await sequelize.transaction();
  try {
    const result = await fn(t);
    await t.commit();
    return result;
  } catch (err) {
    if (!t.finished) await t.rollback();
    throw err;
  }
};

const assertProduct = (product) => {
  if (!product) {
    const err = new Error("Product not found");
    err.statusCode = 404;
    throw err;
  }
};

// Stock (quantity/reserved) only exists for stock-tracked products (NON_SERIAL and
// HARDWARE_ORDER_BASED) — SERIALIZED availability is always derived from serial_units, never
// from a stored counter, and SOFTWARE has no stock concept at all. Callers that only make sense
// against a Stock row (manual quantity adjustment) must use this instead of assertProduct.
const assertNonSerial = (product) => {
  assertProduct(product);
  if (!STOCK_TRACKED_TYPES.includes(product.productType)) {
    const err = new Error(
      "This operation is only available for stock-tracked products — use serial unit receive/inspect operations instead"
    );
    err.statusCode = 400;
    throw err;
  }
};

// A SERIALIZED sale line claims stock by count: its allocated + fulfilled - returned quantity, of
// which only the part already backed by an assigned (RESERVED/SOLD) unit is visible in
// serial_units. The rest is this "unassigned demand", AVAILABLE units spoken for by a sale that
// has no serial on record for them. Free stock for a new sale is AVAILABLE minus this demand.
// Two kinds of line have such demand:
//  - allocated but not yet shipped, with no serial picked yet (the Courier Worker's picker
//    assigns one before dispatch);
//  - shipped with a serial shortfall: it went out with no unit on record (lines shipped by older
//    code, or fulfilled outside courier dispatch).
//    It keeps counting against stock until someone fills it, and the sale is flagged
//    needsSerialReview so it can't be missed.
// Every active line counts, whatever its courier status. When the count depended on courier status,
// shipped units went back into stock whenever a serial wasn't picked. Returns one row per claiming line.
const getUnassignedSerialLines = async (productIds, { transaction } = {}) => {
  const ids = (Array.isArray(productIds) ? productIds : [productIds]).map(Number).filter(Boolean);
  if (ids.length === 0) return [];
  const rows = await sequelize.query(
    `SELECT si.productId AS productId, si.id AS saleItemId, s.id AS saleId,
            s.invoiceNumber AS invoiceNumber, s.customerName AS customerName,
            GREATEST(si.allocatedQuantity + si.fulfilledQuantity - si.returnedQuantity - COALESCE(h.held, 0), 0) AS unassigned
       FROM sells_items si
       JOIN sells s ON s.id = si.saleId AND s.status <> 'CANCELLED'
       LEFT JOIN (
         SELECT saleItemId, COUNT(*) AS held
           FROM serial_units
          WHERE saleItemId IS NOT NULL AND status IN ('RESERVED', 'SOLD')
          GROUP BY saleItemId
       ) h ON h.saleItemId = si.id
      WHERE si.productId IN (:ids) AND si.fulfillmentStatus <> 'CANCELLED'
      ORDER BY si.id ASC`,
    { replacements: { ids }, type: sequelize.QueryTypes.SELECT, transaction }
  );
  return rows
    .map((r) => ({ ...r, unassigned: parseInt(r.unassigned, 10) || 0 }))
    .filter((r) => r.unassigned > 0);
};

// Per-product total of getUnassignedSerialLines. Returns { [productId]: count }.
const getUnassignedSerialDemand = async (productIds, { transaction } = {}) => {
  const byProduct = {};
  for (const row of await getUnassignedSerialLines(productIds, { transaction })) {
    byProduct[row.productId] = (byProduct[row.productId] || 0) + row.unassigned;
  }
  return byProduct;
};

// SERIALIZED availability/reserved/sold, derived on read from serial_units — the sole
// source of truth for SERIALIZED products. No counter to keep in sync, nothing to drift.
// `available` excludes AVAILABLE units already claimed by a sale awaiting serial selection.
const getSerialAvailability = async (productId, { transaction } = {}) => {
  const rows = await SerialUnit.findAll({
    where: { productId },
    attributes: ["status", [sequelize.fn("COUNT", sequelize.col("id")), "count"]],
    group: ["status"],
    raw: true,
    transaction,
  });
  const counts = { AVAILABLE: 0, RESERVED: 0, SOLD: 0, RETURNED: 0, DAMAGED: 0, LOST: 0 };
  for (const row of rows) counts[row.status] = parseInt(row.count, 10) || 0;
  const unassigned = (await getUnassignedSerialDemand(productId, { transaction }))[productId] || 0;
  return {
    available: Math.max(0, counts.AVAILABLE - unassigned),
    reserved: counts.RESERVED,
    sold: counts.SOLD,
    unassigned,
    total: Object.values(counts).reduce((a, b) => a + b, 0),
  };
};

// Non-catalog products (isMasterProduct: false) — the Sells form's pinned "Other" placeholder and
// any Quick Add Product — are never stocked, so they bypass every stock/backorder/restock step:
// nothing is checked, reserved, deducted, released or restocked, and no Stock row is created for
// them. They're always fully "allocated" and go straight to the normal Courier flow.
const isNonInventoryProduct = (product) => !!product && product.isMasterProduct === false;

const computeItemFulfillmentStatus = (item) => {
  if (item.fulfillmentStatus === "CANCELLED") return "CANCELLED";
  if (item.fulfilledQuantity >= item.quantity) return "FULFILLED";
  if (item.fulfilledQuantity > 0) return "PARTIALLY_FULFILLED";
  if (item.backorderedQuantity > 0) return "BACKORDERED";
  return "PENDING";
};

// Aggregates child SaleItem.fulfillmentStatus into the parent Sale.fulfillmentStatus.
// Internal helper — not exposed as a route.
const recomputeSaleFulfillmentStatus = async (saleId, { transaction } = {}) => {
  return withTransaction(transaction, async (t) => {
    const sale = await Sale.findByPk(saleId, { transaction: t, lock: true });
    if (!sale) return null;

    const items = await SaleItem.findAll({ where: { saleId }, transaction: t });
    if (items.length === 0) return sale;

    const active = items.filter((i) => i.fulfillmentStatus !== "CANCELLED");

    let status;
    if (active.length === 0) {
      status = "CANCELLED";
    } else if (active.every((i) => i.fulfillmentStatus === "FULFILLED")) {
      status = "FULFILLED";
    } else if (active.some((i) => i.fulfilledQuantity > 0)) {
      status = "PARTIALLY_FULFILLED";
    } else if (active.some((i) => i.backorderedQuantity > 0)) {
      status = "BACKORDERED";
    } else {
      status = "PENDING";
    }

    if (sale.fulfillmentStatus !== status) {
      sale.fulfillmentStatus = status;
      await sale.save({ transaction: t });
    }
    return sale;
  });
};

// Recomputes a single item's derived fulfillmentStatus, then rolls that up to the Sale.
const recomputeItemAndSaleStatus = async (item, { transaction }) => {
  const newStatus = computeItemFulfillmentStatus(item);
  if (item.fulfillmentStatus !== newStatus) {
    item.fulfillmentStatus = newStatus;
    await item.save({ transaction });
  }
  await recomputeSaleFulfillmentStatus(item.saleId, { transaction });
};

const getOrCreateStock = async (productId, { transaction } = {}) => {
  return withTransaction(transaction, async (t) => {
    const product = await Product.findByPk(productId, { transaction: t });
    assertNonSerial(product);
    const [stock] = await Stock.findOrCreate({
      where: { productId },
      defaults: { productId, quantity: 0, reserved: 0 },
      transaction: t,
      lock: true,
    });
    return stock;
  });
};

// Reserves up to `quantity` units for a SaleItem. Never over-reserves: allocates as much as
// is currently available and reports the rest as backordered. Caller is responsible for
// writing the resulting allocated/backordered split onto the SaleItem.
// For SERIALIZED products this is a count-only claim: no serial unit is selected, reserved or
// otherwise touched — serial numbers are assigned exclusively from the Courier module (see
// reassignSerials). The Product row lock serializes concurrent claims on the same product; it
// must be taken before the transaction's first non-locking read so the free-stock count below
// sees every claim committed before this one (see createOrder, which locks its products first).
const reserveStock = async ({ productId, saleItemId, quantity, userId }, { transaction } = {}) => {
  return withTransaction(transaction, async (t) => {
    const product = await Product.findByPk(productId, { transaction: t, lock: true });
    assertProduct(product);

    // Non-inventory (Other / Quick Add): no stock check at all — always fully allocated, never
    // backordered, no Stock row read or written.
    if (isNonInventoryProduct(product)) {
      return { allocated: quantity, backordered: 0, serialUnitIds: [], available: null };
    }

    // SOFTWARE: no Stock/SerialUnit row ever exists — nothing physical to run out of, so every
    // request is always fully allocated immediately, no backorder possible.
    if (product.productType === "SOFTWARE") {
      return { allocated: quantity, backordered: 0, serialUnitIds: [], available: null };
    }

    if (STOCK_TRACKED_TYPES.includes(product.productType)) {
      const [stock] = await Stock.findOrCreate({
        where: { productId },
        defaults: { productId, quantity: 0, reserved: 0 },
        transaction: t,
        lock: true,
      });

      const available = stock.quantity - stock.reserved;
      const allocated = Math.max(0, Math.min(available, quantity));
      const backordered = quantity - allocated;

      if (allocated > 0) {
        stock.reserved += allocated;
        await stock.save({ transaction: t });

        await StockMovement.create(
          {
            productId,
            type: "RESERVATION",
            quantity: 0,
            reservedDelta: allocated,
            referenceType: "saleItem",
            referenceId: saleItemId,
            createdBy: userId,
            notes: `Reserved ${allocated} unit(s) for sale item #${saleItemId}`,
          },
          { transaction: t }
        );
      }

      return { allocated, backordered, serialUnitIds: [], available: stock.quantity - stock.reserved };
    }

    // SERIALIZED — claim by count against free stock (AVAILABLE units not already spoken for by
    // another sale line); serial_units rows are left exactly as they are.
    const { available: free } = await getSerialAvailability(productId, { transaction: t });
    const allocated = Math.max(0, Math.min(free, quantity));
    const backordered = quantity - allocated;

    if (allocated > 0) {
      await StockMovement.create(
        {
          productId,
          type: "RESERVATION",
          quantity: 0,
          reservedDelta: allocated,
          referenceType: "saleItem",
          referenceId: saleItemId,
          createdBy: userId,
          notes: `Reserved ${allocated} unit(s) for sale item #${saleItemId} — serial numbers to be selected in Courier`,
        },
        { transaction: t }
      );
    }

    return { allocated, backordered, serialUnitIds: [], available: free - allocated };
  });
};

// Releases a previously-reserved (not yet fulfilled) quantity back to available stock.
// `clearSerials`: free EVERY unit the line has picked (not just the surplus), so the Courier Worker
// picks again from scratch — used when a line's quantity is lowered before dispatch.
const releaseReservation = async ({ productId, saleItemId, quantity, userId, reason, clearSerials = false }, { transaction } = {}) => {
  return withTransaction(transaction, async (t) => {
    if (!quantity || quantity <= 0) return;
    const product = await Product.findByPk(productId, { transaction: t });
    assertProduct(product);

    // SOFTWARE and non-inventory (Other / Quick Add) lines never reserve against a Stock row (see
    // reserveStock) — nothing to release.
    if (product.productType === "SOFTWARE" || isNonInventoryProduct(product)) return;

    if (STOCK_TRACKED_TYPES.includes(product.productType)) {
      const stock = await Stock.findOne({ where: { productId }, transaction: t, lock: true });
      if (!stock) return;

      stock.reserved = Math.max(0, stock.reserved - quantity);
      await stock.save({ transaction: t });

      await StockMovement.create(
        {
          productId,
          type: "RELEASE",
          quantity: 0,
          reservedDelta: -quantity,
          referenceType: "saleItem",
          referenceId: saleItemId,
          createdBy: userId,
          notes: reason || `Released ${quantity} unit(s) reserved for sale item #${saleItemId}`,
        },
        { transaction: t }
      );
      return;
    }

    // SERIALIZED — the claim itself is just the line's allocatedQuantity (the caller lowers it).
    // Assigned units are only released when the line would otherwise hold more units than it
    // still needs; a line without serials picked yet has nothing to release.
    const item = await SaleItem.findByPk(saleItemId, { transaction: t, lock: true });
    const reservedUnits = await SerialUnit.findAll({
      where: { saleItemId, status: "RESERVED" },
      order: [["id", "DESC"]],
      transaction: t,
      lock: true,
    });
    const heldCount = await SerialUnit.count({
      where: { saleItemId, status: { [Op.in]: ["RESERVED", "SOLD"] } },
      transaction: t,
    });
    const stillNeeded = item ? Math.max(0, expectedSerialCount(item) - quantity) : 0;
    const units = clearSerials ? reservedUnits : reservedUnits.slice(0, Math.max(0, Math.min(quantity, heldCount - stillNeeded)));
    for (const unit of units) {
      unit.status = "AVAILABLE";
      unit.saleItemId = null;
      Object.assign(unit, CLEAR_PICK_FIELDS);
      await unit.save({ transaction: t });
    }
    await logSerialHistory(
      units.map((u) => ({
        serialId: u.id,
        productId,
        saleId: item ? item.saleId : null,
        saleItemId,
        action: "RELEASE",
        fromSerial: u.serialNumber,
        userId: userId || null,
      })),
      { transaction: t }
    );

    await StockMovement.create(
      {
        productId,
        type: "RELEASE",
        quantity: 0,
        reservedDelta: -quantity,
        referenceType: "saleItem",
        referenceId: saleItemId,
        createdBy: userId,
        notes:
          reason ||
          `Released ${quantity} unit(s) reserved for sale item #${saleItemId}${units.length ? ` (serials returned to stock: ${units.map((u) => u.serialNumber).join(", ")})` : ""}`,
      },
      { transaction: t }
    );
  });
};

// Un-picks every serial a line holds (RESERVED -> AVAILABLE) without changing how many units it
// has reserved — the Courier Worker picks again. Logs RELEASE serial history and a zero-count
// RELEASE stock movement. No-op when nothing is picked.
const clearPickedSerials = async ({ saleItemId, userId, reason }, { transaction } = {}) => {
  return withTransaction(transaction, async (t) => {
    const units = await SerialUnit.findAll({ where: { saleItemId, status: "RESERVED" }, transaction: t, lock: true });
    if (units.length === 0) return 0;
    const item = await SaleItem.findByPk(saleItemId, { attributes: ["id", "saleId", "productId"], transaction: t });
    for (const unit of units) {
      unit.status = "AVAILABLE";
      unit.saleItemId = null;
      Object.assign(unit, CLEAR_PICK_FIELDS);
      await unit.save({ transaction: t });
    }
    await logSerialHistory(
      units.map((u) => ({
        serialId: u.id,
        productId: u.productId,
        saleId: item ? item.saleId : null,
        saleItemId,
        action: "RELEASE",
        fromSerial: u.serialNumber,
        userId: userId || null,
      })),
      { transaction: t }
    );
    await StockMovement.create(
      {
        productId: units[0].productId,
        type: "RELEASE",
        quantity: 0,
        reservedDelta: 0,
        referenceType: "saleItem",
        referenceId: saleItemId,
        createdBy: userId,
        notes: `${reason || "Serial selection cleared"} — serials returned to stock: ${units.map((u) => u.serialNumber).join(", ")}`,
      },
      { transaction: t }
    );
    return units.length;
  });
};

// Same intent as releaseReservation, but for a reservation that turned out to be defective —
// permanently removes the unit(s) from stock (write-off) instead of returning them to
// available. NON_SERIAL: decrements on-hand quantity, not just reserved. SERIALIZED: marks
// the unit DAMAGED instead of AVAILABLE, keeping saleItemId for audit lineage.
const writeOffReservation = async ({ productId, saleItemId, quantity, userId, reason }, { transaction } = {}) => {
  return withTransaction(transaction, async (t) => {
    if (!quantity || quantity <= 0) return;
    const product = await Product.findByPk(productId, { transaction: t });
    assertProduct(product);

    // SOFTWARE and non-inventory (Other / Quick Add) lines never reserve against a Stock row (see
    // reserveStock) — nothing to write off.
    if (product.productType === "SOFTWARE" || isNonInventoryProduct(product)) return;

    if (STOCK_TRACKED_TYPES.includes(product.productType)) {
      const stock = await Stock.findOne({ where: { productId }, transaction: t, lock: true });
      if (!stock) return;

      stock.reserved = Math.max(0, stock.reserved - quantity);
      stock.quantity = Math.max(0, stock.quantity - quantity);
      await stock.save({ transaction: t });

      await StockMovement.create(
        {
          productId,
          type: "DAMAGE",
          quantity: -quantity,
          reservedDelta: -quantity,
          referenceType: "saleItem",
          referenceId: saleItemId,
          createdBy: userId,
          notes: reason || `Wrote off ${quantity} defective unit(s) reserved for sale item #${saleItemId}`,
        },
        { transaction: t }
      );
      return;
    }

    const units = await SerialUnit.findAll({
      where: { saleItemId, status: "RESERVED" },
      order: [["id", "ASC"]],
      limit: quantity,
      transaction: t,
      lock: true,
    });
    for (const unit of units) {
      unit.status = "DAMAGED";
      unit.notes = reason || unit.notes;
      await unit.save({ transaction: t });
    }
    const owner = units.length ? await SaleItem.findByPk(saleItemId, { attributes: ["saleId"], transaction: t }) : null;
    await logSerialHistory(
      units.map((u) => ({
        serialId: u.id,
        productId,
        saleId: owner ? owner.saleId : null,
        saleItemId,
        action: "CANCEL_WRITEOFF",
        fromSerial: u.serialNumber,
        userId: userId || null,
      })),
      { transaction: t }
    );

    await StockMovement.create(
      {
        productId,
        type: "DAMAGE",
        quantity: 0,
        reservedDelta: -units.length,
        referenceType: "saleItem",
        referenceId: saleItemId,
        createdBy: userId,
        notes: reason || `Wrote off ${units.length} defective serial unit(s) reserved for sale item #${saleItemId}`,
      },
      { transaction: t }
    );
  });
};

// Converts previously-reserved quantity into an actual shipment/fulfillment. On-hand
// quantity only decreases here, not at reservation time.
const fulfillStock = async ({ productId, saleItemId, quantity, userId, serialNumbers }, { transaction } = {}) => {
  return withTransaction(transaction, async (t) => {
    if (!quantity || quantity <= 0) {
      throw new Error("quantity must be positive");
    }
    const product = await Product.findByPk(productId, { transaction: t });
    assertProduct(product);

    let available;
    let serialUnitIds = [];

    if (product.productType === "SOFTWARE" || isNonInventoryProduct(product)) {
      // No Stock/SerialUnit row to touch — "fulfilling" a software or non-inventory (Other /
      // Quick Add) line is purely the shared SaleItem bookkeeping below
      // (fulfilledQuantity/allocatedQuantity/fulfillmentStatus).
      available = null;
    } else if (STOCK_TRACKED_TYPES.includes(product.productType)) {
      const stock = await Stock.findOne({ where: { productId }, transaction: t, lock: true });
      if (!stock || stock.reserved < quantity) {
        throw new Error("Cannot fulfill more than is currently reserved for this order line");
      }

      stock.quantity -= quantity;
      stock.reserved -= quantity;
      await stock.save({ transaction: t });

      await StockMovement.create(
        {
          productId,
          type: "SALE",
          quantity: -quantity,
          reservedDelta: -quantity,
          referenceType: "saleItem",
          referenceId: saleItemId,
          createdBy: userId,
          notes: `Fulfilled ${quantity} unit(s) for sale item #${saleItemId}`,
        },
        { transaction: t }
      );

      available = stock.quantity - stock.reserved;
    } else {
      let units;
      if (serialNumbers && serialNumbers.length) {
        units = await SerialUnit.findAll({
          where: { productId, saleItemId, status: "RESERVED", serialNumber: { [Op.in]: serialNumbers } },
          transaction: t,
          lock: true,
        });
        if (units.length !== quantity) {
          throw new Error("Provided serial numbers do not match the reserved units for this order line");
        }
      } else {
        units = await SerialUnit.findAll({
          where: { productId, saleItemId, status: "RESERVED" },
          order: [["id", "ASC"]],
          limit: quantity,
          transaction: t,
          lock: true,
        });
        // Only the units the Courier Worker picked go out — a serial is never chosen by the system.
        // Courier dispatch refuses to get here short (see dispatchCourierLines); any other caller
        // that does leaves the gap as the line's serialShortfall, flagged for review.
      }
      for (const unit of units) {
        unit.status = "SOLD";
        unit.soldAt = new Date();
        await unit.save({ transaction: t });
      }
      serialUnitIds = units.map((u) => u.id);
      const shortBy = quantity - units.length;

      await StockMovement.create(
        {
          productId,
          type: "SALE",
          quantity: 0,
          reservedDelta: -units.length,
          referenceType: "saleItem",
          referenceId: saleItemId,
          createdBy: userId,
          notes:
            `Fulfilled ${quantity} serial unit(s) for sale item #${saleItemId}` +
            (units.length ? ` — serials: ${units.map((u) => u.serialNumber).join(", ")}` : "") +
            (shortBy > 0 ? ` — ${shortBy} without a serial (shortfall)` : ""),
        },
        { transaction: t }
      );

      available = (await getSerialAvailability(productId, { transaction: t })).available;
    }

    const item = await SaleItem.findByPk(saleItemId, { transaction: t, lock: true });
    if (item) {
      item.fulfilledQuantity += quantity;
      item.allocatedQuantity = Math.max(0, item.allocatedQuantity - quantity);
      await item.save({ transaction: t });
      await recomputeItemAndSaleStatus(item, { transaction: t });
      if (product.productType === "SERIALIZED" && !isNonInventoryProduct(product)) {
        await refreshSerialReview([item.id], { transaction: t });
      }
    }

    return {
      fulfilled: quantity,
      serialUnitIds,
      available,
      lowStock: available !== null && available <= LOW_STOCK_THRESHOLD,
    };
  });
};

// Units a sale line should hold right now: everything allocated (reserved) or fulfilled (sold),
// less what was already returned. The single definition shared by reassignSerials and the courier
// serials API so the picker's required count and the save-time check can never disagree.
const expectedSerialCount = (item) =>
  Math.max(0, (item.allocatedQuantity || 0) + (item.fulfilledQuantity || 0) - (item.returnedQuantity || 0));

// The only place serial numbers get assigned to a sale line — called from the Courier module's
// save (courier.controller.js#updateCourier), inside that save's transaction, so a failed save
// leaves every unit as it was. Sets the line's assigned units to exactly `serialNumbers`, either
// before fulfillment (units RESERVED) or after (units SOLD, e.g. correcting which physical unit
// actually went out): units dropped from the selection go back to AVAILABLE, newly picked ones
// must be AVAILABLE (row-locked, so a unit can never be assigned to two lines). An empty
// selection unassigns every unit. Assigning or swapping units doesn't change free stock — the
// line's claim is by count (see getUnassignedSerialDemand), so only which unit backs it changes.
const reassignSerials = async ({ saleItemId, productId, serialNumbers, userId }, { transaction } = {}) => {
  return withTransaction(transaction, async (t) => {
    // Trim and reject duplicates up front — the same physical unit picked twice would otherwise
    // pass the count check below but only match one row, silently dropping a unit from the line.
    serialNumbers = serialNumbers.map((s) => String(s).trim());
    if (serialNumbers.some((s) => !s) || new Set(serialNumbers).size !== serialNumbers.length) {
      const err = new Error("serialNumbers must be unique, non-empty values");
      err.statusCode = 400;
      throw err;
    }

    const item = await SaleItem.findByPk(saleItemId, { transaction: t, lock: true });
    if (!item) {
      const err = new Error("Order item not found");
      err.statusCode = 404;
      throw err;
    }

    let currentUnits = await SerialUnit.findAll({
      where: { productId, saleItemId, status: "RESERVED" },
      transaction: t,
      lock: true,
    });
    let targetStatus = "RESERVED";
    if (currentUnits.length === 0) {
      currentUnits = await SerialUnit.findAll({
        where: { productId, saleItemId, status: "SOLD" },
        transaction: t,
        lock: true,
      });
      targetStatus = "SOLD";
    }

    const currentNumbers = currentUnits.map((u) => u.serialNumber);
    const unchanged =
      serialNumbers.length === currentNumbers.length && serialNumbers.every((s) => currentNumbers.includes(s));

    // Serial selection is optional: an empty pick means "nothing assigned". Units still linked to
    // the line are released back to AVAILABLE — the line's stock claim is by count, so this never
    // leaves it short. Lines whose units were FIFO-held by older code (serialsManuallySelected
    // === false) already show as "Not Selected" in the picker, so this is what makes the saved
    // state match what the user saw.
    if (serialNumbers.length === 0) {
      // A shipped line keeps its units: clearing the picker never puts a sold unit back on the
      // shelf (it went to the customer). Use Change serial to correct a wrong one.
      if (targetStatus === "SOLD" && currentUnits.length > 0) return { serialUnitIds: currentUnits.map((u) => u.id) };
      if (item.serialsManuallySelected !== false) {
        item.serialsManuallySelected = false;
        await item.save({ transaction: t });
      }
      if (currentUnits.length === 0) return { serialUnitIds: [] };
    } else {
      // A line can hold at most as many serials as it has units allocated or shipped (never its
      // still-backordered part) — anything more would take a unit another sale is counting on.
      const required = expectedSerialCount(item);
      if (required === 0) {
        const err = new Error("This product has no units allocated yet — serial numbers can be picked once it is in stock");
        err.statusCode = 400;
        throw err;
      }
      if (serialNumbers.length > required) {
        const err = new Error(
          `Too many serial numbers selected (${serialNumbers.length}) — this product needs at most ${required}`
        );
        err.statusCode = 400;
        throw err;
      }
      if (currentUnits.length === 0) {
        // Nothing linked at all — new units take on whatever state the line itself is in.
        targetStatus = item.allocatedQuantity > 0 ? "RESERVED" : "SOLD";
      }

      // Any non-empty submission is an explicit user pick, even one matching the held units.
      if (item.serialsManuallySelected !== true) {
        item.serialsManuallySelected = true;
        await item.save({ transaction: t });
      }

      // Saving a selection that keeps a unit older code auto-picked is the Courier Worker
      // confirming it: the picker shows it pre-filled with its Auto-picked badge, so one Save
      // confirms it. Dispatch refuses a line that still has an unconfirmed one.
      const confirming = currentUnits.filter((u) => u.autoPicked && serialNumbers.includes(u.serialNumber));
      if (confirming.length > 0) {
        const confirmedAt = new Date();
        for (const unit of confirming) {
          Object.assign(unit, { autoPicked: false, confirmedBy: userId || null, confirmedAt });
          await unit.save({ transaction: t });
        }
        await logSerialHistory(
          confirming.map((u) => ({
            serialId: u.id,
            productId,
            saleId: item.saleId,
            saleItemId,
            action: "CONFIRM",
            toSerial: u.serialNumber,
            userId: userId || null,
          })),
          { transaction: t }
        );
      }
      if (unchanged) {
        if (confirming.length > 0) await refreshSerialReview([saleItemId], { transaction: t });
        return { serialUnitIds: currentUnits.map((u) => u.id) };
      }
    }

    const candidates = serialNumbers.length
      ? await SerialUnit.findAll({
          where: { productId, serialNumber: { [Op.in]: serialNumbers } },
          transaction: t,
          lock: true,
        })
      : [];

    const foundNumbers = candidates.map((u) => u.serialNumber);
    const missing = serialNumbers.filter((s) => !foundNumbers.includes(s));
    if (missing.length > 0) {
      const err = new Error(`Serial number(s) not found for this product: ${missing.join(", ")}`);
      err.statusCode = 404;
      throw err;
    }

    // A candidate is fine if it's AVAILABLE, or if it's already ours (part of currentUnits,
    // re-selected as-is) — anything else (reserved/sold for a different line) is a conflict.
    // "Ours" is judged by membership in currentUnits, not by saleItemId alone: a RETURNED/DAMAGED
    // unit keeps its saleItemId for audit lineage but is no longer part of this line.
    const currentIds = new Set(currentUnits.map((u) => u.id));
    const unavailable = candidates.filter((u) => u.status !== "AVAILABLE" && !currentIds.has(u.id));
    if (unavailable.length > 0) {
      const err = new Error(
        `Serial number(s) already reserved/sold, pick a different unit: ${unavailable.map((u) => u.serialNumber).join(", ")}`
      );
      err.statusCode = 409;
      throw err;
    }

    // Only touch the units that actually change hands: release the ones dropped from the
    // selection, claim the ones newly added. Units kept as-is must be left alone — releasing
    // every current unit and then "re-assigning" the kept ones doesn't work, because the
    // candidate instances were loaded before the release and already hold the target
    // status/saleItemId in memory, so Sequelize sees no change and skips the save, leaving the
    // kept units released (AVAILABLE) in the DB and the line short of its serials.
    const keep = new Set(serialNumbers);
    const toRelease = currentUnits.filter((u) => !keep.has(u.serialNumber));
    const toAdd = candidates.filter((u) => !currentIds.has(u.id));
    // A shipped (SOLD) line can't drop below the units it shipped: an unpicked sold unit only goes
    // back on the shelf when another unit replaces it, otherwise it would show as in stock while
    // it's with the customer. Kept auto-picked units were confirmed above.
    const releasing = targetStatus === "SOLD" ? toRelease.slice(0, toAdd.length) : toRelease;
    const now = new Date();
    for (const unit of releasing) {
      unit.status = "AVAILABLE";
      unit.saleItemId = null;
      if (targetStatus === "SOLD") unit.soldAt = null;
      Object.assign(unit, CLEAR_PICK_FIELDS);
      await unit.save({ transaction: t });
    }
    // Claim each new unit with a conditional UPDATE ... WHERE status = 'AVAILABLE', on top of the
    // FOR UPDATE row lock taken when the candidates were read. The lock makes a second save for the
    // same serial wait and then see it taken (409 above); the condition guarantees that even if a
    // read ever ran without the lock, only one save can move the unit off AVAILABLE. A unit row has
    // a single saleItemId, so a serial can never hold two active reservations at once.
    for (const unit of toAdd) {
      const claim = {
        ...CLEAR_PICK_FIELDS,
        status: targetStatus,
        saleItemId,
        soldAt: targetStatus === "SOLD" ? now : unit.soldAt,
        confirmedBy: userId || null,
        confirmedAt: now,
      };
      const [claimed] = await SerialUnit.update(claim, {
        where: { id: unit.id, productId, status: "AVAILABLE" },
        transaction: t,
      });
      if (claimed !== 1) {
        const err = new Error(`Serial number ${unit.serialNumber} was just taken by another sale, pick a different unit`);
        err.statusCode = 409;
        throw err;
      }
      Object.assign(unit, claim);
    }

    const history = [];
    const paired = Math.min(releasing.length, toAdd.length);
    for (let i = 0; i < Math.max(releasing.length, toAdd.length); i++) {
      const from = releasing[i];
      const to = toAdd[i];
      history.push({
        serialId: (to || from).id,
        productId,
        saleId: item.saleId,
        saleItemId,
        action: i < paired ? "SWAP" : to ? (targetStatus === "SOLD" ? "FILL" : "ASSIGN") : "RELEASE",
        fromSerial: from ? from.serialNumber : null,
        toSerial: to ? to.serialNumber : null,
        userId: userId || null,
      });
    }
    await logSerialHistory(history, { transaction: t });

    await StockMovement.create(
      {
        productId,
        type: targetStatus === "SOLD" ? "SALE" : "RESERVATION",
        quantity: 0,
        reservedDelta: 0,
        referenceType: "saleItem",
        referenceId: saleItemId,
        createdBy: userId,
        notes: candidates.length
          ? `Assigned ${targetStatus === "SOLD" ? "sold" : "reserved"} serial numbers for sale item #${saleItemId}: ${candidates.map((u) => u.serialNumber).join(", ")}`
          : `Unassigned serial numbers from sale item #${saleItemId}: ${currentNumbers.join(", ")}`,
      },
      { transaction: t }
    );

    await refreshSerialReview([saleItemId], { transaction: t });
    return { serialUnitIds: candidates.map((u) => u.id) };
  });
};

// ---------------------------------------------------------------------------------------------
// Serial review
//
// Serials are only ever chosen by the Courier Worker (reassignSerials), and dispatch refuses a
// SERIALIZED line until every unit going out has one (dispatchCourierLines). Older code auto-picked
// the oldest AVAILABLE unit instead (units flagged autoPicked); those still need confirming or
// changing (confirmSerial / swapSerial). A line that went out with no unit on record has a
// serialShortfall (fillSerialShortfall). Sale.needsSerialReview is true while any of this is
// outstanding.
// ---------------------------------------------------------------------------------------------

// How a unit came to be on a sale. Cleared whenever the unit leaves a sale.
const CLEAR_PICK_FIELDS = Object.freeze({
  autoPicked: false,
  autoPickedAt: null,
  autoPickedBy: null,
  confirmedBy: null,
  confirmedAt: null,
});

const logSerialHistory = async (rows, { transaction }) => {
  if (!rows || rows.length === 0) return;
  const at = new Date();
  await SerialHistory.bulkCreate(rows.map((row) => ({ at, ...row })), { transaction });
};

// Oldest stock first: purchase date (falls back to when the unit was entered), then entry order.
const FIFO_SERIAL_ORDER = [
  [sequelize.literal("COALESCE(`SerialUnit`.`purchaseDate`, `SerialUnit`.`createdAt`)"), "ASC"],
  ["createdAt", "ASC"],
  ["id", "ASC"],
];

const httpError = (message, statusCode) => Object.assign(new Error(message), { statusCode });

// Recomputes serialShortfall for the given lines and needsSerialReview for their sales. Call in
// the same transaction after anything that changes which units a line holds or how many it shipped.
const refreshSerialReview = async (saleItemIds, { transaction: t } = {}) => {
  const ids = [...new Set((saleItemIds || []).map(Number).filter(Boolean))];
  if (ids.length === 0) return;

  const items = await SaleItem.findAll({
    where: { id: ids },
    include: [{ model: Product, attributes: ["id", "productType", "isMasterProduct"] }],
    transaction: t,
  });
  const soldRows = await SerialUnit.findAll({
    where: { saleItemId: ids, status: "SOLD" },
    attributes: ["saleItemId", [sequelize.fn("COUNT", sequelize.col("id")), "count"]],
    group: ["saleItemId"],
    raw: true,
    transaction: t,
  });
  const soldByItem = new Map(soldRows.map((r) => [r.saleItemId, parseInt(r.count, 10) || 0]));

  for (const item of items) {
    const tracked =
      item.Product &&
      item.Product.productType === "SERIALIZED" &&
      !isNonInventoryProduct(item.Product) &&
      item.fulfillmentStatus !== "CANCELLED";
    const shortfall = tracked
      ? Math.max(0, (item.fulfilledQuantity || 0) - (item.returnedQuantity || 0) - (soldByItem.get(item.id) || 0))
      : 0;
    if (item.serialShortfall !== shortfall) {
      await SaleItem.update({ serialShortfall: shortfall }, { where: { id: item.id }, transaction: t });
    }
  }

  for (const saleId of new Set(items.map((i) => i.saleId))) {
    const [row] = await sequelize.query(
      `SELECT s.status,
              EXISTS (SELECT 1 FROM sells_items si
                       WHERE si.saleId = s.id AND si.fulfillmentStatus <> 'CANCELLED' AND si.serialShortfall > 0) AS shortfall,
              EXISTS (SELECT 1 FROM serial_units u JOIN sells_items si ON si.id = u.saleItemId
                       WHERE si.saleId = s.id AND si.fulfillmentStatus <> 'CANCELLED'
                         AND u.status = 'SOLD' AND u.autoPicked = 1) AS unconfirmed
         FROM sells s WHERE s.id = :saleId`,
      { replacements: { saleId }, type: sequelize.QueryTypes.SELECT, transaction: t }
    );
    if (!row) continue;
    const needs = row.status !== "CANCELLED" && (Number(row.shortfall) > 0 || Number(row.unconfirmed) > 0);
    await Sale.update({ needsSerialReview: needs }, { where: { id: saleId, needsSerialReview: !needs }, transaction: t });
  }
};

// Every SERIALIZED line of a sale with its assigned units (auto-picked or confirmed), shortfall,
// and the AVAILABLE units of that product that Change serial / Fill can choose from.
const getSaleSerialLines = async (saleId, { transaction } = {}) => {
  const items = await SaleItem.findAll({
    where: { saleId },
    include: [{ model: Product, attributes: ["id", "name", "productType", "isMasterProduct"] }],
    order: [["id", "ASC"]],
    transaction,
  });
  const lines = items.filter(
    // A line removed after dispatch isn't part of the sale any more (its units show under returns).
    (i) => i.Product && i.Product.productType === "SERIALIZED" && !isNonInventoryProduct(i.Product) && !i.removedAt
  );
  if (lines.length === 0) return [];

  const units = await SerialUnit.findAll({
    where: { saleItemId: lines.map((l) => l.id), status: { [Op.in]: ["RESERVED", "SOLD"] } },
    attributes: ["id", "serialNumber", "status", "saleItemId", "autoPicked", "autoPickedAt", "autoPickedBy", "confirmedBy", "confirmedAt"],
    order: [["id", "ASC"]],
    transaction,
  });
  const available = await SerialUnit.findAll({
    where: { productId: [...new Set(lines.map((l) => l.productId))], status: "AVAILABLE" },
    attributes: ["id", "serialNumber", "productId", "purchaseDate"],
    order: FIFO_SERIAL_ORDER,
    transaction,
  });
  const userIds = [...new Set(units.flatMap((u) => [u.autoPickedBy, u.confirmedBy]).filter(Boolean))];
  const users = userIds.length ? await User.findAll({ where: { id: userIds }, attributes: ["id", "name"], transaction }) : [];
  const userName = (id) => (id ? users.find((u) => u.id === id)?.name || null : null);

  return lines.map((line) => ({
    saleItemId: line.id,
    productId: line.productId,
    productName: line.Product.name,
    quantity: line.quantity,
    allocatedQuantity: line.allocatedQuantity,
    fulfilledQuantity: line.fulfilledQuantity,
    returnedQuantity: line.returnedQuantity,
    fulfillmentStatus: line.fulfillmentStatus,
    serialShortfall: line.serialShortfall,
    units: units
      .filter((u) => u.saleItemId === line.id)
      .map((u) => ({
        id: u.id,
        serialNumber: u.serialNumber,
        status: u.status,
        autoPicked: u.autoPicked,
        autoPickedAt: u.autoPickedAt,
        autoPickedBy: u.autoPickedBy ? { id: u.autoPickedBy, name: userName(u.autoPickedBy) } : null,
        confirmedAt: u.confirmedAt,
        confirmedBy: u.confirmedBy ? { id: u.confirmedBy, name: userName(u.confirmedBy) } : null,
      })),
    available: available
      .filter((u) => u.productId === line.productId)
      .map((u) => ({ id: u.id, serialNumber: u.serialNumber, purchaseDate: u.purchaseDate })),
  }));
};

// Loads a line for a serial correction: must exist, belong to the sale, and not be cancelled.
const loadLineForSerialChange = async ({ saleId, saleItemId }, t) => {
  const item = await SaleItem.findOne({ where: { id: saleItemId, saleId }, transaction: t, lock: true });
  if (!item) throw httpError("Sale item not found", 404);
  if (item.fulfillmentStatus === "CANCELLED") throw httpError("This sale item is cancelled", 400);
  return item;
};

// "Confirm serial": the auto-picked unit is the one that actually went out.
const confirmSerial = async ({ saleId, saleItemId, serialUnitId, userId }, { transaction } = {}) => {
  return withTransaction(transaction, async (t) => {
    const item = await loadLineForSerialChange({ saleId, saleItemId }, t);
    const unit = await SerialUnit.findOne({
      where: { id: serialUnitId, saleItemId: item.id, status: { [Op.in]: ["RESERVED", "SOLD"] } },
      transaction: t,
      lock: true,
    });
    if (!unit) throw httpError("That serial is not on this sale item", 404);

    const now = new Date();
    Object.assign(unit, { autoPicked: false, confirmedBy: userId || null, confirmedAt: now });
    await unit.save({ transaction: t });
    await logSerialHistory(
      [{ serialId: unit.id, productId: unit.productId, saleId: item.saleId, saleItemId: item.id, action: "CONFIRM", toSerial: unit.serialNumber, userId: userId || null }],
      { transaction: t }
    );
    await refreshSerialReview([item.id], { transaction: t });
    return { saleId: item.saleId, saleItemId: item.id, serialUnitId: unit.id };
  });
};

// "Change serial": replace a unit on the line with an AVAILABLE unit of the same product. The old
// unit goes back on the shelf, the new one takes its status (SOLD/RESERVED) and is confirmed.
const swapSerial = async ({ saleId, saleItemId, serialUnitId, newSerialUnitId, userId }, { transaction } = {}) => {
  return withTransaction(transaction, async (t) => {
    if (Number(serialUnitId) === Number(newSerialUnitId)) throw httpError("Pick a different serial", 400);
    const item = await loadLineForSerialChange({ saleId, saleItemId }, t);
    // Both rows locked together, in id order (deadlock-safe).
    const rows = await SerialUnit.findAll({
      where: { id: [Number(serialUnitId), Number(newSerialUnitId)] },
      order: [["id", "ASC"]],
      transaction: t,
      lock: true,
    });
    const oldUnit = rows.find((u) => u.id === Number(serialUnitId));
    const newUnit = rows.find((u) => u.id === Number(newSerialUnitId));
    if (!oldUnit || oldUnit.saleItemId !== item.id || !["RESERVED", "SOLD"].includes(oldUnit.status)) {
      throw httpError("That serial is not on this sale item", 404);
    }
    if (!newUnit || newUnit.productId !== item.productId) throw httpError("Pick a serial of the same product", 400);
    if (newUnit.status !== "AVAILABLE") {
      throw httpError(`Serial ${newUnit.serialNumber} is no longer available — pick another one`, 409);
    }

    const now = new Date();
    const status = oldUnit.status;
    const soldAt = oldUnit.soldAt;
    Object.assign(oldUnit, { status: "AVAILABLE", saleItemId: null, soldAt: null }, CLEAR_PICK_FIELDS);
    await oldUnit.save({ transaction: t });
    Object.assign(newUnit, CLEAR_PICK_FIELDS, {
      status,
      saleItemId: item.id,
      soldAt: status === "SOLD" ? soldAt || now : null,
      returnedAt: null,
      confirmedBy: userId || null,
      confirmedAt: now,
    });
    await newUnit.save({ transaction: t });

    await logSerialHistory(
      [{ serialId: newUnit.id, productId: item.productId, saleId: item.saleId, saleItemId: item.id, action: "SWAP", fromSerial: oldUnit.serialNumber, toSerial: newUnit.serialNumber, userId: userId || null }],
      { transaction: t }
    );
    await StockMovement.create(
      {
        productId: item.productId,
        type: "ADJUSTMENT",
        quantity: 0,
        reservedDelta: 0,
        referenceType: "saleItem",
        referenceId: item.id,
        createdBy: userId || null,
        notes: `Serial changed on sale item #${item.id}: ${oldUnit.serialNumber} -> ${newUnit.serialNumber}`,
      },
      { transaction: t }
    );
    await refreshSerialReview([item.id], { transaction: t });
    return { saleId: item.saleId, saleItemId: item.id, serialUnitId: newUnit.id };
  });
};

// "Fill shortfall": put AVAILABLE units on shipped units that had no serial. Net stock is
// unchanged: the shortfall already counted against stock, and each filled unit stops counting as
// AVAILABLE.
const fillSerialShortfall = async ({ saleId, saleItemId, serialUnitIds, userId }, { transaction } = {}) => {
  return withTransaction(transaction, async (t) => {
    const ids = [...new Set((serialUnitIds || []).map(Number).filter(Boolean))];
    if (ids.length === 0) throw httpError("Pick at least one serial", 400);
    const item = await loadLineForSerialChange({ saleId, saleItemId }, t);
    await refreshSerialReview([item.id], { transaction: t });
    await item.reload({ transaction: t });
    if (item.serialShortfall <= 0) throw httpError("This sale item has no missing serials", 400);
    if (ids.length > item.serialShortfall) {
      throw httpError(`Only ${item.serialShortfall} serial(s) are missing on this sale item`, 400);
    }

    const units = await SerialUnit.findAll({ where: { id: ids }, order: [["id", "ASC"]], transaction: t, lock: true });
    if (units.length !== ids.length) throw httpError("Serial not found", 404);
    const wrong = units.find((u) => u.productId !== item.productId);
    if (wrong) throw httpError(`Serial ${wrong.serialNumber} belongs to a different product`, 400);
    const taken = units.filter((u) => u.status !== "AVAILABLE");
    if (taken.length) {
      throw httpError(`Serial(s) no longer available — pick others: ${taken.map((u) => u.serialNumber).join(", ")}`, 409);
    }

    const now = new Date();
    for (const unit of units) {
      Object.assign(unit, CLEAR_PICK_FIELDS, {
        status: "SOLD",
        saleItemId: item.id,
        soldAt: now,
        returnedAt: null,
        confirmedBy: userId || null,
        confirmedAt: now,
      });
      await unit.save({ transaction: t });
    }
    await logSerialHistory(
      units.map((u) => ({ serialId: u.id, productId: item.productId, saleId: item.saleId, saleItemId: item.id, action: "FILL", toSerial: u.serialNumber, userId: userId || null })),
      { transaction: t }
    );
    await refreshSerialReview([item.id], { transaction: t });
    return { saleId: item.saleId, saleItemId: item.id, serialUnitIds: units.map((u) => u.id) };
  });
};

// Loads every Courier row sharing a shipmentGroupId together with each row's linked SaleItem.
const loadShipmentGroupRows = async (shipmentGroupId, { transaction } = {}) => {
  const couriers = await Courier.findAll({ where: { shipmentGroupId }, transaction, lock: true });
  const saleItemIds = couriers.map((c) => c.saleItemId).filter(Boolean);
  const items = saleItemIds.length
    ? await SaleItem.findAll({ where: { id: saleItemIds }, transaction, lock: true })
    : [];
  const itemsById = new Map(items.map((i) => [i.id, i]));
  return couriers.map((courier) => ({
    courier,
    item: courier.saleItemId ? itemsById.get(courier.saleItemId) : null,
  }));
};

// A shipment group is "ready" once every member row's underlying SaleItem has nothing left
// backordered — i.e. every product in the group is now fully allocated.
const isShipmentGroupReady = async (shipmentGroupId, { transaction } = {}) => {
  if (!shipmentGroupId) return false;
  const rows = await loadShipmentGroupRows(shipmentGroupId, { transaction });
  if (rows.length === 0) return false;
  return rows.every(({ item }) => item && item.backorderedQuantity === 0);
};

// If every product in the shipment group is now fully allocated (reserved), moves any
// WAITING_FOR_STOCK row back to PENDING so the Courier Worker can process it. Stock is NOT
// deducted here: the reservation stays until the courier goes Out for Delivery / Done (see
// dispatchCourierLines). Idempotent — safe to call speculatively from order creation, the
// backorder sweep, and a shipment-type split. (Name kept from when this also fulfilled stock.)
const tryFulfillReadyGroup = async (shipmentGroupId, { transaction } = {}) => {
  return withTransaction(transaction, async (t) => {
    if (!shipmentGroupId) return { becameReady: false, courierIds: [] };

    const rows = await loadShipmentGroupRows(shipmentGroupId, { transaction: t });
    if (rows.length === 0 || !rows.every(({ item }) => item && item.backorderedQuantity === 0)) {
      return { becameReady: false, courierIds: [] };
    }

    const courierIds = [];
    for (const { courier } of rows) {
      if (courier.status === "WAITING_FOR_STOCK") {
        courier.status = "PENDING";
        courier.pending = true;
        await courier.save({ transaction: t });
      }
      courierIds.push(courier.id);
    }

    return { becameReady: true, courierIds };
  });
};

// New stock arriving. NON_SERIAL takes a quantity + this batch's purchase price/dealer/date.
// SERIALIZED takes an array of individual units, each with its own purchase price/dealer/date.
// Always finishes by sweeping pending backorders for the same product (FIFO by SaleItem
// createdAt/id) so older orders get first claim on newly received stock.
const receiveStock = async (
  { productId, quantity, purchasePrice, dealerId, purchaseDate, notes, units, userId },
  { transaction } = {}
) => {
  return withTransaction(transaction, async (t) => {
    // Locked first (before any non-locking read) — see reserveStock/allocateBackorders.
    const product = await Product.findByPk(productId, { transaction: t, lock: true });
    assertProduct(product);

    if (product.productType === "SOFTWARE") {
      const err = new Error("Receive Stock is not applicable to Software products");
      err.statusCode = 400;
      throw err;
    }

    if (STOCK_TRACKED_TYPES.includes(product.productType)) {
      if (!quantity || quantity <= 0) {
        throw new Error("quantity must be positive");
      }

      const [stock] = await Stock.findOrCreate({
        where: { productId },
        defaults: { productId, quantity: 0, reserved: 0 },
        transaction: t,
        lock: true,
      });

      stock.quantity += quantity;
      if (purchasePrice !== undefined && purchasePrice !== null) stock.purchasePrice = purchasePrice;
      if (dealerId !== undefined && dealerId !== null) stock.dealerId = dealerId;
      await stock.save({ transaction: t });

      await StockMovement.create(
        {
          productId,
          type: "PURCHASE",
          quantity,
          reservedDelta: 0,
          purchasePrice: purchasePrice ?? null,
          dealerId: dealerId ?? null,
          purchaseDate: purchaseDate ?? null,
          referenceType: "manual",
          referenceId: null,
          createdBy: userId,
          notes: notes || `Received ${quantity} unit(s)`,
        },
        { transaction: t }
      );

      const { allocations, readyShipmentGroupIds } = await allocateBackorders(productId, { transaction: t });
      const available = stock.quantity - stock.reserved;

      return { stock, allocations, readyShipmentGroupIds, available, lowStock: available <= LOW_STOCK_THRESHOLD };
    }

    // SERIALIZED
    if (!units || !Array.isArray(units) || units.length === 0) {
      throw new Error("units must be a non-empty array of { serialNumber, purchasePrice, purchaseDate, dealerId }");
    }

    const created = [];
    for (const u of units) {
      if (!u.serialNumber || !String(u.serialNumber).trim()) {
        throw new Error("Each unit requires a serialNumber");
      }
      const unit = await SerialUnit.create(
        {
          productId,
          serialNumber: String(u.serialNumber).trim(),
          status: "AVAILABLE",
          purchasePrice: u.purchasePrice ?? null,
          sellingPrice: u.sellingPrice ?? null,
          purchaseDate: u.purchaseDate ?? new Date(),
          dealerId: u.dealerId ?? null,
          receivedAt: new Date(),
          createdBy: userId,
        },
        { transaction: t }
      );
      created.push(unit);
    }

    await StockMovement.create(
      {
        productId,
        type: "PURCHASE",
        quantity: 0,
        reservedDelta: 0,
        referenceType: "manual",
        referenceId: null,
        createdBy: userId,
        notes: notes || `Received ${created.length} serial unit(s)`,
      },
      { transaction: t }
    );

    const { allocations, readyShipmentGroupIds } = await allocateBackorders(productId, { transaction: t });
    const { available } = await getSerialAvailability(productId, { transaction: t });

    return { units: created, allocations, readyShipmentGroupIds, available, lowStock: available <= LOW_STOCK_THRESHOLD };
  });
};

// After an item's allocation changes, re-check whether its linked courier shipment (and the
// whole shipment group it belongs to, for SHIP_COMPLETE orders) is now ready to process.
// Returns the shipmentGroupId if that group just became ready, else null. A line with no active
// courier yet (a sale auto-created from a Lead, before its first save in Sells) just keeps its
// reservation — its courier entry is created on that save and stock leaves at dispatch.
const recheckCourierForAllocatedItem = async (item, { userId, transaction: t }) => {
  const courier = await Courier.findOne({
    where: { saleItemId: item.id, status: { [Op.ne]: "CANCELLED" } },
    transaction: t,
    lock: true,
  });
  if (!courier || !courier.shipmentGroupId) return null;
  const result = await tryFulfillReadyGroup(courier.shipmentGroupId, { userId, transaction: t });
  return result.becameReady ? courier.shipmentGroupId : null;
};

// Physical products go out through a Courier entry (Courier or Office Pickup), where stock is
// deducted at dispatch. SOFTWARE never ships — it's fulfilled directly when sold. A non-catalog
// line ("Other" / Quick Add) ships unless its product was quick-added as Software
// (createsCourierEntry: false).
const shipsViaCourier = (product) =>
  isNonInventoryProduct(product) ? product.createsCourierEntry !== false : product.productType !== "SOFTWARE";

// Courier status reached Out for Delivery, or Done (Office Pickup handover, or a courier closed
// without the Out for Delivery step): the goods leave now, so each line's reservation becomes a
// sale — stock-tracked on-hand quantity drops, and the SERIALIZED units the Courier Worker picked
// (RESERVED) become SOLD. Refused (nothing changes) when:
//  - a SERIALIZED line doesn't have a serial picked for every unit going out (nothing is ever
//    auto-picked);
//  - a line still has a unit older code auto-picked that nobody confirmed (re-saving the Courier
//    picker confirms it — see reassignSerials), so nothing ships on a guess;
//  - a stock-tracked line would take on-hand stock below zero.
// Idempotent: an already-dispatched line (allocatedQuantity 0) is skipped. Must run after the same
// save's serial selection (reassignSerials).
const dispatchCourierLines = async (saleItemIds, { userId, transaction } = {}) => {
  const ids = [...new Set((saleItemIds || []).map(Number).filter(Boolean))];
  if (ids.length === 0) return;
  return withTransaction(transaction, async (t) => {
    const unconfirmed = await SerialUnit.findAll({
      where: { saleItemId: ids, status: "SOLD", autoPicked: true },
      include: [{ model: Product, attributes: ["name"] }],
      transaction: t,
    });
    if (unconfirmed.length > 0) {
      const names = [...new Set(unconfirmed.map((u) => u.Product?.name).filter(Boolean))].join(", ");
      throw httpError(
        `Confirm the auto-picked serial number(s) ${unconfirmed.map((u) => u.serialNumber).join(", ")}` +
          `${names ? ` for ${names}` : ""} before marking it Out for Delivery — open the courier entry and Save`,
        400
      );
    }

    // Lines older code already deducted at sale time with no serial on record (shortfall) while the
    // courier is still open: the Courier Worker picks the missing serial in the courier entry
    // (reassignSerials accepts SOLD units for such a line) before it can go out.
    const shortLines = await sequelize.query(
      `SELECT si.id, p.name,
              si.fulfilledQuantity - si.returnedQuantity - COALESCE(SUM(u.status = 'SOLD'), 0) AS missing
         FROM sells_items si
         JOIN products p ON p.id = si.productId AND p.productType = 'SERIALIZED' AND p.isMasterProduct = 1
         LEFT JOIN serial_units u ON u.saleItemId = si.id
        WHERE si.id IN (:ids) AND si.fulfillmentStatus <> 'CANCELLED'
        GROUP BY si.id, p.name, si.fulfilledQuantity, si.returnedQuantity
       HAVING missing > 0`,
      { replacements: { ids }, type: sequelize.QueryTypes.SELECT, transaction: t }
    );
    if (shortLines.length > 0) {
      throw httpError(
        shortLines.map((l) => `Select ${l.missing} serial number(s) for ${l.name}`).join("; ") + " before marking it Out for Delivery",
        400
      );
    }

    const items = await SaleItem.findAll({
      where: { id: ids, allocatedQuantity: { [Op.gt]: 0 }, fulfillmentStatus: { [Op.ne]: "CANCELLED" } },
      order: [["productId", "ASC"], ["id", "ASC"]],
      transaction: t,
      lock: true,
    });
    for (const item of items) {
      const product = await Product.findByPk(item.productId, { transaction: t });
      // Quick Add / Other lines aren't inventory (bought from the supplier after the sale and sent
      // on): no stock check, no serials — fulfillStock only does the line's bookkeeping for them.
      const inventoried = !!product && !isNonInventoryProduct(product);
      if (inventoried && product.productType === "SERIALIZED") {
        const picked = await SerialUnit.count({ where: { saleItemId: item.id, status: "RESERVED" }, transaction: t });
        if (picked < item.allocatedQuantity) {
          throw httpError(
            `Select ${item.allocatedQuantity - picked} more serial number(s) for ${product.name} before marking it Out for Delivery`,
            400
          );
        }
      } else if (inventoried && STOCK_TRACKED_TYPES.includes(product.productType)) {
        // Row-locked here (fulfillStock re-locks the same row in this transaction), so a concurrent
        // dispatch of the same product waits and then sees the lower quantity.
        const stock = await Stock.findOne({ where: { productId: item.productId }, transaction: t, lock: true });
        const onHand = stock ? stock.quantity : 0;
        if (onHand < item.allocatedQuantity) {
          throw httpError(
            `Not enough stock of ${product.name} to dispatch: ${onHand} in stock, ${item.allocatedQuantity} needed`,
            400
          );
        }
      }
      await fulfillStock(
        { productId: item.productId, saleItemId: item.id, quantity: item.allocatedQuantity, userId },
        { transaction: t }
      );
    }
  });
};

// "Delivery failed": the courier came back with the goods after Out for Delivery. Undoes
// dispatchCourierLines for each line, keeping the same sale and the same serials:
//  - stock-tracked: on-hand quantity goes back up and is reserved again (quantity += n, reserved += n);
//  - SERIALIZED: the line's SOLD units go back to RESERVED (still picked for this sale);
//  - the line moves n units from fulfilled back to allocated (n = fulfilled - returned).
// Logged as DISPATCH_REVERSAL stock movements and DELIVERY_FAILED serial history rows. Lines with
// nothing dispatched are skipped. The caller moves the courier back to Pending.
const reverseDispatch = async (saleItemIds, { userId, reason, transaction } = {}) => {
  const ids = [...new Set((saleItemIds || []).map(Number).filter(Boolean))];
  if (ids.length === 0) return [];
  return withTransaction(transaction, async (t) => {
    const items = await SaleItem.findAll({
      where: { id: ids, fulfillmentStatus: { [Op.ne]: "CANCELLED" } },
      order: [["productId", "ASC"], ["id", "ASC"]],
      transaction: t,
      lock: true,
    });
    const note = (text) => (reason ? `${text} — ${reason}` : text);
    const reversed = [];
    for (const item of items) {
      const n = (item.fulfilledQuantity || 0) - (item.returnedQuantity || 0);
      if (n <= 0) continue;
      const product = await Product.findByPk(item.productId, { transaction: t });
      const physical = product && !isNonInventoryProduct(product) && product.productType !== "SOFTWARE";
      let serialNumbers = [];

      if (physical && STOCK_TRACKED_TYPES.includes(product.productType)) {
        const stock = await getOrCreateStock(item.productId, { transaction: t });
        await stock.increment({ quantity: n, reserved: n }, { transaction: t });
        await StockMovement.create(
          {
            productId: item.productId,
            type: "DISPATCH_REVERSAL",
            quantity: n,
            reservedDelta: n,
            referenceType: "saleItem",
            referenceId: item.id,
            createdBy: userId || null,
            notes: note(`Delivery failed: ${n} unit(s) back on hand, reserved again for sale item #${item.id}`),
          },
          { transaction: t }
        );
      } else if (physical && product.productType === "SERIALIZED") {
        const units = await SerialUnit.findAll({
          where: { saleItemId: item.id, status: "SOLD" },
          order: [["id", "ASC"]],
          limit: n,
          transaction: t,
          lock: true,
        });
        // Every dispatched unit must have its serial on record, or the line's counts and its
        // serials would no longer match after the reversal. Refuse (the whole call rolls back).
        if (units.length < n) {
          throw httpError(
            `${product.name}: ${n - units.length} dispatched unit(s) have no serial on record. ` +
              `Fill the missing serial in the sale's serials first, then mark the delivery as failed.`,
            400
          );
        }
        for (const unit of units) {
          unit.status = "RESERVED";
          unit.soldAt = null;
          await unit.save({ transaction: t });
        }
        serialNumbers = units.map((u) => u.serialNumber);
        await logSerialHistory(
          units.map((u) => ({
            serialId: u.id,
            productId: item.productId,
            saleId: item.saleId,
            saleItemId: item.id,
            action: "DELIVERY_FAILED",
            fromSerial: u.serialNumber,
            userId: userId || null,
          })),
          { transaction: t }
        );
        await StockMovement.create(
          {
            productId: item.productId,
            type: "DISPATCH_REVERSAL",
            quantity: 0,
            reservedDelta: units.length,
            referenceType: "saleItem",
            referenceId: item.id,
            createdBy: userId || null,
            notes: note(
              `Delivery failed: ${units.length} serial unit(s) back in the office, reserved again for sale item #${item.id}` +
                (units.length ? `: ${serialNumbers.join(", ")}` : "")
            ),
          },
          { transaction: t }
        );
      }

      item.fulfilledQuantity -= n;
      item.allocatedQuantity += n;
      await item.save({ transaction: t });
      await recomputeItemAndSaleStatus(item, { transaction: t });
      if (product && product.productType === "SERIALIZED") await refreshSerialReview([item.id], { transaction: t });
      reversed.push({ saleItemId: item.id, productName: product ? product.name : null, quantity: n, serialNumbers });
    }
    return reversed;
  });
};

// FIFO sweep: allocates currently-available stock to the oldest pending backordered
// SaleItems for this product. Locks all eligible items in one ordered query rather than
// per-row, both for deadlock-safety and to guarantee FIFO fairness.
const allocateBackorders = async (productId, { transaction } = {}) => {
  return withTransaction(transaction, async (t) => {
    // Locked so the SERIALIZED free-stock count below can't race a concurrent reserveStock.
    const product = await Product.findByPk(productId, { transaction: t, lock: true });
    assertProduct(product);

    const items = await SaleItem.findAll({
      where: {
        productId,
        fulfillmentStatus: { [Op.in]: ["BACKORDERED", "PARTIALLY_FULFILLED"] },
        backorderedQuantity: { [Op.gt]: 0 },
      },
      order: [
        ["createdAt", "ASC"],
        ["id", "ASC"],
      ],
      transaction: t,
      lock: true,
    });

    const allocations = [];
    const readyShipmentGroupIds = new Set();

    const recheckCourierForItem = async (item) => {
      const groupId = await recheckCourierForAllocatedItem(item, { userId: null, transaction: t });
      if (groupId) readyShipmentGroupIds.add(groupId);
    };

    if (STOCK_TRACKED_TYPES.includes(product.productType)) {
      const stock = await Stock.findOne({ where: { productId }, transaction: t, lock: true });
      if (!stock) return { allocations: [], readyShipmentGroupIds: [] };

      for (const item of items) {
        const available = stock.quantity - stock.reserved;
        if (available <= 0) break;

        const toAllocate = Math.min(available, item.backorderedQuantity);
        if (toAllocate <= 0) continue;

        item.backorderedQuantity -= toAllocate;
        item.allocatedQuantity += toAllocate;
        await item.save({ transaction: t });

        stock.reserved += toAllocate;
        await stock.save({ transaction: t });

        await StockMovement.create(
          {
            productId,
            type: "RESERVATION",
            quantity: 0,
            reservedDelta: toAllocate,
            referenceType: "saleItem",
            referenceId: item.id,
            createdBy: null,
            notes: `Backorder FIFO sweep: allocated ${toAllocate} unit(s) to sale item #${item.id}`,
          },
          { transaction: t }
        );

        await recomputeItemAndSaleStatus(item, { transaction: t });
        await recheckCourierForItem(item);
        allocations.push({ saleId: item.saleId, saleItemId: item.id, allocatedQty: toAllocate, serialUnitIds: [] });
      }
      return { allocations, readyShipmentGroupIds: Array.from(readyShipmentGroupIds) };
    }

    // SERIALIZED — count-only, same as reserveStock: newly free units are claimed for the oldest
    // backorders without picking any serial number; those are selected later in Courier.
    let free = (await getSerialAvailability(productId, { transaction: t })).available;
    for (const item of items) {
      if (free <= 0) break;
      const toAllocate = Math.min(free, item.backorderedQuantity);
      if (toAllocate <= 0) continue;
      free -= toAllocate;

      item.backorderedQuantity -= toAllocate;
      item.allocatedQuantity += toAllocate;
      await item.save({ transaction: t });

      await StockMovement.create(
        {
          productId,
          type: "RESERVATION",
          quantity: 0,
          reservedDelta: toAllocate,
          referenceType: "saleItem",
          referenceId: item.id,
          createdBy: null,
          notes: `Backorder FIFO sweep: allocated ${toAllocate} unit(s) to sale item #${item.id} — serial numbers to be selected in Courier`,
        },
        { transaction: t }
      );

      await recomputeItemAndSaleStatus(item, { transaction: t });
      await recheckCourierForItem(item);
      allocations.push({
        saleId: item.saleId,
        saleItemId: item.id,
        allocatedQty: toAllocate,
        serialUnitIds: [],
      });
    }

    return { allocations, readyShipmentGroupIds: Array.from(readyShipmentGroupIds) };
  });
};

// Courier statuses at which a line's goods have left the office — its reservation can't be freed.
const LEFT_OFFICE_COURIER_STATUSES = ["OUT_FOR_DELIVERY", "DONE"];

// Sale lines currently holding reserved (allocated, not dispatched) units of a product — the
// Products page's "Reserved For" list. Same shape for stock-tracked and SERIALIZED products; for
// SERIALIZED, `serialNumbers` are the units already picked (may be fewer than `quantity`, since
// serials are only picked in Courier). Oldest first, like the backorder sweep.
const getReservedLines = async (productId, { transaction } = {}) => {
  const items = await SaleItem.findAll({
    where: { productId, allocatedQuantity: { [Op.gt]: 0 }, fulfillmentStatus: { [Op.ne]: "CANCELLED" } },
    include: [
      {
        model: Sale,
        attributes: ["id", "invoiceNumber", "customerName", "createdAt"],
        where: { status: { [Op.ne]: "CANCELLED" } },
      },
    ],
    order: [["createdAt", "ASC"], ["id", "ASC"]],
    transaction,
  });
  if (items.length === 0) return [];
  const ids = items.map((i) => i.id);
  const units = await SerialUnit.findAll({
    where: { saleItemId: ids, status: "RESERVED" },
    attributes: ["saleItemId", "serialNumber"],
    order: [["id", "ASC"]],
    transaction,
  });
  const couriers = await Courier.findAll({
    where: { saleItemId: ids, status: { [Op.ne]: "CANCELLED" } },
    attributes: ["saleItemId", "status"],
    order: [["id", "ASC"]],
    transaction,
  });
  return items.map((i) => {
    const statuses = couriers.filter((c) => c.saleItemId === i.id).map((c) => c.status);
    const left = statuses.find((s) => LEFT_OFFICE_COURIER_STATUSES.includes(s));
    return {
      saleItemId: i.id,
      saleId: i.saleId,
      invoiceNumber: i.Sale.invoiceNumber,
      customerName: i.Sale.customerName,
      saleDate: i.Sale.createdAt,
      quantity: i.allocatedQuantity,
      serialNumbers: units.filter((u) => u.saleItemId === i.id).map((u) => u.serialNumber),
      courierStatus: left || statuses[0] || null,
      canFree: !left,
    };
  });
};

// Frees everything a sale line has reserved so the stock can be sold to someone else. The order
// itself stays: those units go back on backorder and its open courier to Waiting for Stock, and the
// next Receive Stock allocates them again through the normal FIFO sweep. No sweep runs here — it
// would hand the freed units straight back to this (or another waiting) order.
const freeReservedLine = async ({ saleItemId, userId }, { transaction } = {}) => {
  return withTransaction(transaction, async (t) => {
    const ref = await SaleItem.findByPk(saleItemId, { attributes: ["id", "productId"] });
    if (!ref) throw httpError("Order item not found", 404);
    // Product before SaleItem, same lock order as receiveStock/allocateBackorders (deadlock-safe).
    const product = await Product.findByPk(ref.productId, { transaction: t, lock: true });
    assertProduct(product);
    if (product.productType === "SOFTWARE" || isNonInventoryProduct(product)) {
      throw httpError("This product has no reserved stock to free", 400);
    }

    const item = await SaleItem.findByPk(saleItemId, { transaction: t, lock: true });
    const quantity = item && item.fulfillmentStatus !== "CANCELLED" ? item.allocatedQuantity : 0;
    if (!quantity) throw httpError("This order no longer has any reserved stock — refresh and check again", 409);

    const couriers = await Courier.findAll({
      where: { saleItemId, status: { [Op.ne]: "CANCELLED" } },
      transaction: t,
      lock: true,
    });
    if (couriers.some((c) => LEFT_OFFICE_COURIER_STATUSES.includes(c.status))) {
      throw httpError("This order has already gone Out for Delivery — its stock can't be freed", 409);
    }

    await releaseReservation(
      {
        productId: product.id,
        saleItemId,
        quantity,
        userId,
        reason: `Freed ${quantity} reserved unit(s) from sale item #${saleItemId} — order back to waiting for stock`,
        clearSerials: true,
      },
      { transaction: t }
    );
    item.allocatedQuantity -= quantity;
    item.backorderedQuantity += quantity;
    await item.save({ transaction: t });

    for (const courier of couriers) {
      courier.status = "WAITING_FOR_STOCK";
      courier.productStockStatus = "OUT_OF_STOCK";
      courier.pending = true;
      await courier.save({ transaction: t });
    }

    await recomputeItemAndSaleStatus(item, { transaction: t });
    await refreshSerialReview([item.id], { transaction: t });
    return { productId: product.id, saleId: item.saleId, saleItemId: item.id, freed: quantity };
  });
};

// Manual admin adjustment — NON_SERIAL only. SERIALIZED inventory is never adjusted as a
// bare number; use receiveStock (add units) or updateSerialStatus (write off a unit) instead.
const adjustStock = async ({ productId, delta, userId, notes, reason }, { transaction } = {}) => {
  return withTransaction(transaction, async (t) => {
    if (delta === undefined || delta === null || isNaN(delta)) {
      throw new Error("delta must be an integer");
    }
    // Locked before Stock, in the same order as receiveStock/allocateBackorders (deadlock-safe).
    const product = await Product.findByPk(productId, { transaction: t, lock: true });
    assertNonSerial(product);

    const [stock] = await Stock.findOrCreate({
      where: { productId },
      defaults: { productId, quantity: 0, reserved: 0 },
      transaction: t,
      lock: true,
    });

    const newQty = stock.quantity + delta;
    if (newQty < 0) {
      throw new Error("Adjustment would make stock negative");
    }
    if (delta < 0 && newQty < stock.reserved) {
      throw new Error("Cannot reduce stock below the quantity already reserved");
    }

    stock.quantity = newQty;
    await stock.save({ transaction: t });

    await StockMovement.create(
      {
        productId,
        type: reason === "DAMAGE" ? "DAMAGE" : "ADJUSTMENT",
        quantity: delta,
        reservedDelta: 0,
        referenceType: "manual",
        referenceId: null,
        createdBy: userId,
        notes: notes || `Manual adjustment: ${delta > 0 ? "+" : ""}${delta}`,
      },
      { transaction: t }
    );

    // Added units go to waiting orders first (oldest first), exactly as Receive Stock does —
    // otherwise they show as free stock while customers are still waiting for them.
    if (delta > 0) await allocateBackorders(productId, { transaction: t });

    const available = stock.quantity - stock.reserved;
    return { productId, newQuantity: newQty, available, lowStock: available <= LOW_STOCK_THRESHOLD };
  });
};

// Manual status correction for one serial unit — the inspection step. Two cases:
//  - RETURNED -> AVAILABLE: return accepted, unit re-enters sellable stock.
//  - AVAILABLE/RESERVED/RETURNED -> DAMAGED/LOST: write-off.
// No Stock row to keep in sync — availability is always derived from unit statuses, so
// this is just the status transition plus an audit trail entry.
const updateSerialStatus = async ({ serialUnitId, status, userId, notes }, { transaction } = {}) => {
  return withTransaction(transaction, async (t) => {
    if (!["AVAILABLE", "DAMAGED", "LOST"].includes(status)) {
      throw new Error("status must be AVAILABLE, DAMAGED, or LOST");
    }
    const unit = await SerialUnit.findByPk(serialUnitId, { transaction: t, lock: true });
    if (!unit) throw new Error("Serial unit not found");

    const fromStatus = unit.status;
    unit.status = status;
    unit.notes = notes || unit.notes;
    if (status === "AVAILABLE") Object.assign(unit, CLEAR_PICK_FIELDS);
    await unit.save({ transaction: t });

    await StockMovement.create(
      {
        productId: unit.productId,
        type: status === "AVAILABLE" ? "RETURN" : "DAMAGE",
        quantity: 0,
        reservedDelta: 0,
        referenceType: "serialUnit",
        referenceId: unit.id,
        createdBy: userId,
        notes: notes || `Serial ${unit.serialNumber}: ${fromStatus} -> ${status}`,
      },
      { transaction: t }
    );

    return unit;
  });
};

// Quick manual backfill for historical paper records: one or more serials that were already
// sold/returned before this system existed (or before they were tracked here), with nothing
// more than who had it and (optionally) when. Deliberately minimal — no price, no invoice, no
// Income/Ledger entry — this is pure serial-history bookkeeping, not a real transaction. Never
// creates an AVAILABLE unit (that's what Receive Stock is for); status is always SOLD or
// RETURNED. A serial that already exists for this product is skipped, not overwritten, so this
// is always safe to re-run over a partially-entered batch.
const addHistoricalSerials = async ({ productId, status, rows, userId }, { transaction } = {}) => {
  return withTransaction(transaction, async (t) => {
    if (!["SOLD", "RETURNED"].includes(status)) {
      throw httpError("status must be SOLD or RETURNED", 400);
    }
    if (!Array.isArray(rows) || rows.length === 0) {
      throw httpError("rows (an array of { serialNumber, customerName, date }) is required", 400);
    }
    const product = await Product.findByPk(productId, { transaction: t });
    assertProduct(product);

    const created = [];
    const skipped = [];
    for (const row of rows) {
      const serialNumber = (row.serialNumber || "").trim();
      if (!serialNumber) {
        skipped.push({ serialNumber: row.serialNumber, reason: "Missing serial number" });
        continue;
      }
      const existing = await SerialUnit.findOne({ where: { productId, serialNumber }, transaction: t });
      if (existing) {
        skipped.push({ serialNumber, reason: `Already exists (status: ${existing.status})` });
        continue;
      }
      const customerName = (row.customerName || "").trim() || null;
      const date = row.date || null;
      const unit = await SerialUnit.create(
        {
          productId,
          serialNumber,
          status,
          soldAt: status === "SOLD" && date ? date : null,
          returnedAt: status === "RETURNED" && date ? date : null,
          notes: `Manually added historical record.${customerName ? ` Customer: ${customerName}.` : ""}${date ? ` Date: ${date}.` : ""}`,
          createdBy: userId || null,
        },
        { transaction: t }
      );
      created.push(unit);
    }
    return { created, skipped };
  });
};

// Units tied to a sale — their serial number is what the invoice/income entry shows, and their
// selling price is read from the SaleItem, so only purchase provenance stays editable on them.
const SALE_LINKED_SERIAL_STATUSES = ["RESERVED", "SOLD"];

const SERIAL_STATUSES = ["AVAILABLE", "RESERVED", "SOLD", "RETURNED", "DAMAGED", "LOST"];

// Sale lines of a SERIALIZED product a unit can be manually assigned to (its "customer"):
// every line of a non-cancelled sale, with how many units it holds vs. how many it should.
const getAssignableSaleLines = async (productId, { transaction } = {}) => {
  const items = await SaleItem.findAll({
    where: { productId, fulfillmentStatus: { [Op.ne]: "CANCELLED" } },
    include: [{ model: Sale, attributes: ["id", "invoiceNumber", "customerName", "status"], where: { status: { [Op.ne]: "CANCELLED" } } }],
    order: [["id", "DESC"]],
    transaction,
  });
  const held = items.length
    ? await SerialUnit.findAll({
        where: { saleItemId: items.map((i) => i.id), status: { [Op.in]: SALE_LINKED_SERIAL_STATUSES } },
        attributes: ["saleItemId"],
        transaction,
      })
    : [];
  return items.map((i) => ({
    saleItemId: i.id,
    saleId: i.saleId,
    invoiceNumber: i.Sale?.invoiceNumber || null,
    customerName: i.Sale?.customerName || null,
    quantity: i.quantity,
    requiredCount: expectedSerialCount(i),
    heldCount: held.filter((u) => u.saleItemId === i.id).length,
  }));
};

// Manual correction of which customer (sale line) a unit belongs to and its status — e.g.
// removing a unit from a customer, moving it to another customer's sale, or fixing a status.
// RESERVED/SOLD need a sale line; AVAILABLE never has one; RETURNED/DAMAGED/LOST may keep one
// for lineage. A line can never hold more units than its quantity: moving a unit into a full
// line swaps out one of its FIFO-held (never user-picked) units, otherwise the request is
// refused. This only changes which unit is on record — the line's allocated/fulfilled
// quantities are untouched, so a line left short of units just shows "Not Selected".
const applySerialAssignment = async (unit, { status, saleItemId, userId }, { transaction: t }) => {
  if (!SERIAL_STATUSES.includes(status)) {
    const err = new Error(`status must be one of ${SERIAL_STATUSES.join(", ")}`);
    err.statusCode = 400;
    throw err;
  }
  const targetItemId = status === "AVAILABLE" ? null : saleItemId ? Number(saleItemId) : null;
  if (SALE_LINKED_SERIAL_STATUSES.includes(status) && !targetItemId) {
    const err = new Error(`A ${status} unit must be assigned to a customer's sale`);
    err.statusCode = 400;
    throw err;
  }

  const fromStatus = unit.status;
  const fromItemId = unit.saleItemId;
  if (fromStatus === status && (fromItemId || null) === targetItemId) return null;
  let filledBackorderItem = null;
  // Set when this unit is explicitly put on a sale line (and any unit it pushed out).
  let joined = false;
  let targetSaleId = null;
  const swappedOut = [];

  if (targetItemId) {
    const item = await SaleItem.findByPk(targetItemId, {
      include: [{ model: Sale, attributes: ["id", "invoiceNumber", "customerName", "status"] }],
      transaction: t,
      lock: true,
    });
    if (!item || item.productId !== unit.productId) {
      const err = new Error("Selected sale does not contain this product");
      err.statusCode = 400;
      throw err;
    }
    if (item.fulfillmentStatus === "CANCELLED" || item.Sale?.status === "CANCELLED") {
      const err = new Error("Cannot assign a serial unit to a cancelled sale");
      err.statusCode = 400;
      throw err;
    }
    targetSaleId = item.saleId;

    const joiningLine = SALE_LINKED_SERIAL_STATUSES.includes(status) &&
      !(SALE_LINKED_SERIAL_STATUSES.includes(fromStatus) && fromItemId === item.id);
    if (joiningLine) {
      const others = await SerialUnit.findAll({
        where: { saleItemId: item.id, status: { [Op.in]: SALE_LINKED_SERIAL_STATUSES }, id: { [Op.ne]: unit.id } },
        order: [["id", "DESC"]],
        transaction: t,
        lock: true,
      });
      const required = expectedSerialCount(item);
      if (others.length >= required && item.backorderedQuantity > 0) {
        // The line is still waiting for stock — handing it this physical unit fills one unit of
        // that backorder (RESERVED: allocated, SOLD: already shipped) instead of being refused.
        item.backorderedQuantity -= 1;
        if (status === "SOLD") item.fulfilledQuantity += 1;
        else item.allocatedQuantity += 1;
        item.serialsManuallySelected = true;
        await item.save({ transaction: t });
        filledBackorderItem = item;
      } else if (required === 0) {
        const err = new Error("This sale has no units left to assign for this product");
        err.statusCode = 400;
        throw err;
      } else if (others.length >= required) {
        const unverified = others.filter((u) => u.autoPicked);
        if (item.serialsManuallySelected !== false && unverified.length === 0) {
          const err = new Error(
            `${item.Sale?.customerName || "This sale"} already has all ${required} serial number(s) for this product — remove one first`
          );
          err.statusCode = 409;
          throw err;
        }
        // Full line: this explicit pick replaces an unconfirmed auto-picked unit (or a legacy
        // FIFO-held placeholder), which goes back on the shelf.
        const pool = unverified.length ? unverified : others;
        for (const extra of pool.slice(0, others.length - required + 1)) {
          extra.status = "AVAILABLE";
          extra.saleItemId = null;
          extra.soldAt = null;
          Object.assign(extra, CLEAR_PICK_FIELDS);
          await extra.save({ transaction: t });
          swappedOut.push(extra);
        }
      }
      joined = true;
      if (item.serialsManuallySelected !== true) {
        item.serialsManuallySelected = true;
        await item.save({ transaction: t });
      }
    }

    // RESERVED vs SOLD follows the line, not the dropdown: a unit backing a not-yet-dispatched
    // slot must be RESERVED (dispatch only counts RESERVED units against allocatedQuantity), and
    // one backing an already-shipped slot must be SOLD. Otherwise a unit set SOLD from the Product
    // page on an undispatched line blocks Out for Delivery with "Select N more serial number(s)"
    // even though the serial shows as assigned. A backorder fill above already booked the slot
    // to match the chosen status, so it's left as chosen.
    if (SALE_LINKED_SERIAL_STATUSES.includes(status) && !filledBackorderItem) {
      const othersWith = (s) =>
        SerialUnit.count({ where: { saleItemId: item.id, status: s, id: { [Op.ne]: unit.id } }, transaction: t });
      const [reservedOthers, soldOthers] = [await othersWith("RESERVED"), await othersWith("SOLD")];
      if ((item.allocatedQuantity || 0) > reservedOthers) status = "RESERVED";
      else if ((item.fulfilledQuantity || 0) - (item.returnedQuantity || 0) > soldOthers) status = "SOLD";
    }
  }

  // A unit taken off a line that hasn't been dispatched yet (assigned by mistake, wrong serial,
  // moved to another customer, written off) leaves that line short of a physical unit. Put that pc
  // back on backorder instead of leaving the line claiming stock by count — otherwise the line
  // silently grabs the next AVAILABLE unit (Available stays 0) while its courier still shows it as
  // stocked. The next Receive Stock allocates it again through the normal FIFO backorder sweep.
  const leavingLine = !!fromItemId && SALE_LINKED_SERIAL_STATUSES.includes(fromStatus) &&
    !(SALE_LINKED_SERIAL_STATUSES.includes(status) && targetItemId === fromItemId);
  let backorderedItem = null;
  if (leavingLine) {
    const openCouriers = await Courier.findAll({
      where: { saleItemId: fromItemId, status: { [Op.in]: ["PENDING", "WAITING_FOR_STOCK"] } },
      transaction: t,
      lock: true,
    });
    const fromItem = openCouriers.length
      ? await SaleItem.findByPk(fromItemId, { transaction: t, lock: true })
      : null;
    if (fromItem && fromItem.fulfillmentStatus !== "CANCELLED") {
      const stillHeld = await SerialUnit.count({
        where: { saleItemId: fromItemId, status: { [Op.in]: SALE_LINKED_SERIAL_STATUSES }, id: { [Op.ne]: unit.id } },
        transaction: t,
      });
      if (stillHeld < expectedSerialCount(fromItem)) {
        if (fromItem.allocatedQuantity > 0) fromItem.allocatedQuantity -= 1;
        else fromItem.fulfilledQuantity -= 1;
        fromItem.backorderedQuantity += 1;
        await fromItem.save({ transaction: t });
        for (const courier of openCouriers) {
          if (courier.status === "PENDING") {
            courier.status = "WAITING_FOR_STOCK";
            await courier.save({ transaction: t });
          }
        }
        backorderedItem = fromItem;
      }
    }
  }

  unit.status = status;
  unit.saleItemId = targetItemId;
  if (status === "SOLD") unit.soldAt = unit.soldAt || new Date();
  else if (status === "AVAILABLE" || status === "RESERVED") unit.soldAt = null;
  if (status === "RETURNED") unit.returnedAt = unit.returnedAt || new Date();
  // Picked by hand from Inventory = confirmed; back on the shelf = no pick state at all.
  if (joined) Object.assign(unit, CLEAR_PICK_FIELDS, { confirmedBy: userId || null, confirmedAt: new Date() });
  else if (status === "AVAILABLE") Object.assign(unit, CLEAR_PICK_FIELDS);
  await unit.save({ transaction: t });

  if (joined) {
    await logSerialHistory(
      swappedOut.length
        ? swappedOut.map((out) => ({ serialId: unit.id, productId: unit.productId, saleId: targetSaleId, saleItemId: targetItemId, action: "SWAP", fromSerial: out.serialNumber, toSerial: unit.serialNumber, userId: userId || null }))
        : [{ serialId: unit.id, productId: unit.productId, saleId: targetSaleId, saleItemId: targetItemId, action: status === "SOLD" ? "FILL" : "ASSIGN", toSerial: unit.serialNumber, userId: userId || null }],
      { transaction: t }
    );
  } else if (fromItemId && status === "AVAILABLE") {
    await logSerialHistory(
      [{ serialId: unit.id, productId: unit.productId, saleItemId: fromItemId, action: "RELEASE", fromSerial: unit.serialNumber, userId: userId || null }],
      { transaction: t }
    );
  }

  await StockMovement.create(
    {
      productId: unit.productId,
      type: "ADJUSTMENT",
      quantity: 0,
      reservedDelta: 0,
      referenceType: "serialUnit",
      referenceId: unit.id,
      createdBy: userId,
      notes: `Serial ${unit.serialNumber}: ${fromStatus}${fromItemId ? ` (sale item #${fromItemId})` : ""} -> ${status}${targetItemId ? ` (sale item #${targetItemId})` : ""}${filledBackorderItem ? " — filled 1 backordered unit" : ""}${backorderedItem ? ` — sale item #${backorderedItem.id} back to waiting for stock` : ""}`,
    },
    { transaction: t }
  );

  if (backorderedItem) await recomputeItemAndSaleStatus(backorderedItem, { transaction: t });
  if (filledBackorderItem) {
    await recomputeItemAndSaleStatus(filledBackorderItem, { transaction: t });
    await recheckCourierForAllocatedItem(filledBackorderItem, { userId, transaction: t });
  }
  await refreshSerialReview([fromItemId, targetItemId], { transaction: t });
  return unit;
};

// Manual correction of one unit's details (typo in serial number, wrong purchase price, etc.),
// optionally together with its status/assigned customer (see applySerialAssignment).
const updateSerialUnit = async (
  { serialUnitId, serialNumber, purchasePrice, sellingPrice, purchaseDate, dealerId, status, saleItemId, userId },
  { transaction } = {}
) => {
  return withTransaction(transaction, async (t) => {
    const unit = await SerialUnit.findByPk(serialUnitId, { transaction: t, lock: true });
    if (!unit) throw new Error("Serial unit not found");

    if (status !== undefined) {
      await applySerialAssignment(unit, { status, saleItemId, userId }, { transaction: t });
    }

    const isSaleLinked = SALE_LINKED_SERIAL_STATUSES.includes(unit.status);
    const changes = [];

    if (serialNumber !== undefined) {
      const trimmed = String(serialNumber || "").trim();
      if (!trimmed) throw new Error("Serial number is required");
      if (trimmed !== unit.serialNumber) {
        if (isSaleLinked) {
          throw new Error(`Serial number cannot be changed on a ${unit.status} unit`);
        }
        changes.push(`serial ${unit.serialNumber} -> ${trimmed}`);
        unit.serialNumber = trimmed;
      }
    }
    if (sellingPrice !== undefined) {
      if (isSaleLinked) {
        throw new Error(`Selling price cannot be changed on a ${unit.status} unit`);
      }
      unit.sellingPrice = sellingPrice === "" ? null : sellingPrice;
    }
    if (purchasePrice !== undefined) unit.purchasePrice = purchasePrice === "" ? null : purchasePrice;
    if (purchaseDate !== undefined) unit.purchaseDate = purchaseDate || null;
    if (dealerId !== undefined) unit.dealerId = dealerId || null;

    await unit.save({ transaction: t });

    await StockMovement.create(
      {
        productId: unit.productId,
        type: "ADJUSTMENT",
        quantity: 0,
        reservedDelta: 0,
        referenceType: "serialUnit",
        referenceId: unit.id,
        createdBy: userId,
        notes: `Serial ${unit.serialNumber} details edited${changes.length ? `: ${changes.join(", ")}` : ""}`,
      },
      { transaction: t }
    );

    return unit;
  });
};

// Removes a unit entered by mistake. Units that were ever part of a sale (RESERVED/SOLD, or
// RETURNED which keeps saleItemId for audit lineage) are refused — write those off instead.
const deleteSerialUnit = async ({ serialUnitId, userId }, { transaction } = {}) => {
  return withTransaction(transaction, async (t) => {
    const unit = await SerialUnit.findByPk(serialUnitId, { transaction: t, lock: true });
    if (!unit) throw new Error("Serial unit not found");

    if ([...SALE_LINKED_SERIAL_STATUSES, "RETURNED"].includes(unit.status)) {
      const err = new Error(`A ${unit.status} serial unit cannot be deleted`);
      err.statusCode = 400;
      throw err;
    }

    const { id, productId, serialNumber } = unit;
    await unit.destroy({ transaction: t });

    await StockMovement.create(
      {
        productId,
        type: "ADJUSTMENT",
        quantity: 0,
        reservedDelta: 0,
        referenceType: "serialUnit",
        referenceId: id,
        createdBy: userId,
        notes: `Serial ${serialNumber} deleted`,
      },
      { transaction: t }
    );

    return { id };
  });
};

module.exports = {
  LOW_STOCK_THRESHOLD,
  STOCK_TRACKED_TYPES,
  getOrCreateStock,
  getSerialAvailability,
  getUnassignedSerialDemand,
  getUnassignedSerialLines,
  reserveStock,
  releaseReservation,
  clearPickedSerials,
  getReservedLines,
  freeReservedLine,
  writeOffReservation,
  fulfillStock,
  reassignSerials,
  CLEAR_PICK_FIELDS,
  logSerialHistory,
  refreshSerialReview,
  getSaleSerialLines,
  confirmSerial,
  swapSerial,
  fillSerialShortfall,
  expectedSerialCount,
  isShipmentGroupReady,
  tryFulfillReadyGroup,
  receiveStock,
  allocateBackorders,
  dispatchCourierLines,
  reverseDispatch,
  shipsViaCourier,
  adjustStock,
  updateSerialStatus,
  addHistoricalSerials,
  getAssignableSaleLines,
  updateSerialUnit,
  deleteSerialUnit,
  recomputeSaleFulfillmentStatus,
  computeItemFulfillmentStatus,
  isNonInventoryProduct,
};
