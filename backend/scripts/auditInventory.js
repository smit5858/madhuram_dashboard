// Read-only inventory audit — prints every product whose stored/derived stock disagrees with
// the sale lines and movement ledger behind it, grouped by cause. Changes nothing.
//
// Usage:
//   node backend/scripts/auditInventory.js
//   node backend/scripts/auditInventory.js --all     (also list products with no problems)

const sequelize = require("../config/db");

const q = (sql, replacements = {}) => sequelize.query(sql, { replacements, type: sequelize.QueryTypes.SELECT });
const n = (v) => parseInt(v, 10) || 0;

const run = async () => {
  const showAll = process.argv.includes("--all");

  // ---------- Stock-tracked products (NON_SERIAL / HARDWARE_ORDER_BASED) ----------
  const stockRows = await q(`
    SELECT p.id, p.name, p.productType, s.quantity, s.reserved,
           COALESCE(m.ledgerQty, 0) AS ledgerQty, COALESCE(m.ledgerReserved, 0) AS ledgerReserved,
           COALESCE(a.allocated, 0) AS allocatedOnLines
      FROM products p
      JOIN stocks s ON s.productId = p.id
      LEFT JOIN (SELECT productId, SUM(quantity) AS ledgerQty, SUM(reservedDelta) AS ledgerReserved
                   FROM stock_movements GROUP BY productId) m ON m.productId = p.id
      LEFT JOIN (SELECT si.productId, SUM(si.allocatedQuantity) AS allocated
                   FROM sells_items si JOIN sells sa ON sa.id = si.saleId
                  WHERE si.fulfillmentStatus <> 'CANCELLED' AND sa.status <> 'CANCELLED'
                  GROUP BY si.productId) a ON a.productId = p.id
     WHERE p.productType IN ('NON_SERIAL', 'HARDWARE_ORDER_BASED') AND p.isMasterProduct = 1
     ORDER BY p.name`);

  console.log("\n=== STOCK-TRACKED PRODUCTS (shown available = quantity - reserved) ===");
  let stockIssues = 0;
  for (const r of stockRows) {
    const problems = [];
    if (n(r.quantity) !== n(r.ledgerQty)) problems.push(`quantity ${r.quantity} != movement ledger ${r.ledgerQty}`);
    if (n(r.reserved) !== n(r.allocatedOnLines)) problems.push(`reserved ${r.reserved} != allocated on open sale lines ${r.allocatedOnLines}`);
    if (problems.length || showAll) {
      if (problems.length) stockIssues++;
      console.log(`#${r.id} ${r.name} [${r.productType}] qty=${r.quantity} reserved=${r.reserved} shown=${Math.max(0, r.quantity - r.reserved)}`);
      for (const p of problems) console.log(`    ! ${p}`);
    }
  }
  console.log(`-> ${stockIssues} stock-tracked product(s) with mismatches`);

  // Reservations stuck on lines that will never be fulfilled (no open courier to fulfil them).
  // Stock is deducted at Out for Delivery / Done, so a courier still Pending, Waiting for Stock or
  // In Progress is an open one; a reservation left on an Out for Delivery / Done courier is a bug.
  const stuck = await q(`
    SELECT si.id AS saleItemId, si.saleId, sa.invoiceNumber, sa.status AS saleStatus, p.name, si.allocatedQuantity,
           si.backorderedQuantity,
           (SELECT GROUP_CONCAT(DISTINCT c.status) FROM couriers c WHERE c.saleItemId = si.id) AS courierStatuses
      FROM sells_items si
      JOIN sells sa ON sa.id = si.saleId
      JOIN products p ON p.id = si.productId
     WHERE p.productType IN ('NON_SERIAL', 'HARDWARE_ORDER_BASED', 'SERIALIZED') AND p.isMasterProduct = 1
       AND si.allocatedQuantity > 0 AND si.fulfillmentStatus <> 'CANCELLED'
       AND NOT EXISTS (SELECT 1 FROM couriers c WHERE c.saleItemId = si.id AND c.status IN ('PENDING', 'WAITING_FOR_STOCK', 'IN_PROGRESS'))
     ORDER BY si.id`);
  console.log(`\n=== RESERVED BUT NEVER SHIPPED (no open courier) — locks stock forever: ${stuck.length} line(s) ===`);
  for (const r of stuck) {
    console.log(`  sale #${r.saleId} ${r.invoiceNumber} (${r.saleStatus}) item #${r.saleItemId} ${r.name}: allocated=${r.allocatedQuantity} backordered=${r.backorderedQuantity} couriers=[${r.courierStatuses || "none"}]`);
  }

  // Sale header CANCELLED without going through cancelOrder — stock never released/returned.
  const badCancel = await q(`
    SELECT sa.id, sa.invoiceNumber, p.name, si.id AS saleItemId, si.allocatedQuantity, si.fulfilledQuantity, si.returnedQuantity
      FROM sells sa JOIN sells_items si ON si.saleId = sa.id JOIN products p ON p.id = si.productId
     WHERE sa.status = 'CANCELLED' AND si.fulfillmentStatus <> 'CANCELLED'`);
  console.log(`\n=== SALES MARKED CANCELLED WITHOUT RELEASING STOCK: ${badCancel.length} line(s) ===`);
  for (const r of badCancel) {
    console.log(`  sale #${r.id} ${r.invoiceNumber} item #${r.saleItemId} ${r.name}: allocated=${r.allocatedQuantity} fulfilled=${r.fulfilledQuantity} returned=${r.returnedQuantity}`);
  }

  // ---------- SERIALIZED products ----------
  const serialCounts = await q(`
    SELECT p.id, p.name,
           SUM(u.status = 'AVAILABLE') AS available, SUM(u.status = 'RESERVED') AS reserved,
           SUM(u.status = 'SOLD') AS sold, SUM(u.status = 'RETURNED') AS returned,
           SUM(u.status IN ('DAMAGED', 'LOST')) AS writtenOff
      FROM products p LEFT JOIN serial_units u ON u.productId = p.id
     WHERE p.productType = 'SERIALIZED' AND p.isMasterProduct = 1
     GROUP BY p.id, p.name ORDER BY p.name`);

  // Per sale line: units it should hold vs units actually linked, and whether its claim is counted.
  const serialLines = await q(`
    SELECT si.productId, si.id AS saleItemId, sa.invoiceNumber,
           GREATEST(si.allocatedQuantity + si.fulfilledQuantity - si.returnedQuantity - COALESCE(h.held, 0), 0) AS unlinked,
           -- Not dispatched yet, serial not picked by the Courier Worker yet: normal, not a problem.
           GREATEST(si.allocatedQuantity - COALESCE(h.reservedHeld, 0), 0) AS awaitingPick,
           -- Dispatched with no serial on record: a real problem (Fill it in the sale's serials).
           GREATEST(si.fulfilledQuantity - si.returnedQuantity - COALESCE(h.soldHeld, 0), 0) AS shippedNoSerial,
           EXISTS (SELECT 1 FROM couriers c WHERE c.saleItemId = si.id AND c.status IN ('PENDING', 'WAITING_FOR_STOCK')) AS openCourier,
           (SELECT GROUP_CONCAT(DISTINCT c.status) FROM couriers c WHERE c.saleItemId = si.id) AS courierStatuses
      FROM sells_items si
      JOIN sells sa ON sa.id = si.saleId AND sa.status <> 'CANCELLED'
      JOIN products p ON p.id = si.productId AND p.productType = 'SERIALIZED'
      LEFT JOIN (SELECT saleItemId, COUNT(*) AS held, SUM(status = 'RESERVED') AS reservedHeld, SUM(status = 'SOLD') AS soldHeld
                   FROM serial_units
                  WHERE status IN ('RESERVED', 'SOLD') AND saleItemId IS NOT NULL GROUP BY saleItemId) h ON h.saleItemId = si.id
     WHERE si.fulfillmentStatus <> 'CANCELLED'`);

  console.log("\n=== SERIALIZED PRODUCTS (shown available = AVAILABLE units - units claimed by sales with no serial on record) ===");
  let serialIssues = 0;
  for (const r of serialCounts) {
    const lines = serialLines.filter((l) => l.productId === r.id && n(l.unlinked) > 0);
    const claimed = lines.reduce((s, l) => s + n(l.unlinked), 0);
    const shown = Math.max(0, n(r.available) - claimed);
    const problems = [];
    const shippedNoSerial = lines.filter((l) => n(l.shippedNoSerial) > 0);
    if (shippedNoSerial.length > 0) {
      problems.push(
        `${shippedNoSerial.reduce((s, l) => s + n(l.shippedNoSerial), 0)} dispatched unit(s) with no serial on record (pick them via Fill in the sale's serials): ` +
          shippedNoSerial.map((l) => `${l.invoiceNumber} item #${l.saleItemId} x${n(l.shippedNoSerial)} [courier ${l.courierStatuses || "none"}]`).join("; ")
      );
    }
    // Informational only: reserved for a sale, waiting for the Courier Worker to pick a serial.
    const awaitingPick = lines.filter((l) => n(l.awaitingPick) > 0);
    if (n(r.available) < claimed) problems.push(`claims (${claimed}) exceed AVAILABLE units (${r.available}) — over-sold`);
    if (n(r.returned) > 0) problems.push(`${r.returned} RETURNED unit(s) awaiting inspection — not counted as available (shown too LOW if they're back on the shelf)`);
    if (problems.length || showAll || awaitingPick.length) {
      if (problems.length) serialIssues++;
      console.log(`#${r.id} ${r.name} AVAILABLE=${n(r.available)} RESERVED=${n(r.reserved)} SOLD=${n(r.sold)} claimed-unpicked=${claimed} shown=${shown}`);
      for (const p of problems) console.log(`    ! ${p}`);
      if (awaitingPick.length > 0) {
        console.log(
          `    · reserved, awaiting serial pick: ` +
            awaitingPick.map((l) => `${l.invoiceNumber} item #${l.saleItemId} x${n(l.awaitingPick)} [courier ${l.courierStatuses || "none"}]`).join("; ")
        );
      }
    }
  }
  console.log(`-> ${serialIssues} serialized product(s) with issues`);

  await sequelize.close();
};

run().catch(async (err) => {
  console.error(err);
  await sequelize.close();
  process.exit(1);
});
