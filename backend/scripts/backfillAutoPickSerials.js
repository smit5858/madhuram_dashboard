// One-off repair script — run once after deploying serial auto-pick (see
// inventory.service.js#autoPickSerials). NOT wired into server.js boot. Take a database backup
// before running with --apply.
//
// Before auto-pick, a SERIALIZED sale line could ship with no serial unit on record. Those units
// stayed AVAILABLE, so stock showed units that had already left. For every active SERIALIZED line,
// this script:
//   1. flags units that older code picked FIFO (line serialsManuallySelected = false) as
//      autoPicked, so they show "Auto-picked – verify" instead of looking user-chosen;
//   2. auto-picks the oldest AVAILABLE units for shipped units with no unit on record
//      (fulfilled - returned - sold units);
//   3. records whatever still can't be covered as the line's serialShortfall and sets the sale's
//      needsSerialReview flag.
// Each line runs in its own transaction, so one failing line doesn't stop the rest.
//
// Usage:
//   node backend/scripts/backfillAutoPickSerials.js            (dry run — prints what would change)
//   node backend/scripts/backfillAutoPickSerials.js --apply    (writes the changes)
//
// Idempotent: a line whose shipped units all have a unit on record is left alone, so a second run
// changes nothing.

const sequelize = require("../config/db");
const { SaleItem, SerialUnit } = require("../models");
const inventoryService = require("../services/inventory.service");
const { Op } = require("sequelize");

const run = async () => {
  const apply = process.argv.includes("--apply");

  const lines = await sequelize.query(
    `SELECT si.id AS saleItemId, si.saleId, s.invoiceNumber, p.id AS productId, p.name AS productName,
            si.fulfilledQuantity, si.returnedQuantity, si.serialsManuallySelected,
            (SELECT COUNT(*) FROM serial_units u WHERE u.saleItemId = si.id AND u.status = 'SOLD') AS sold
       FROM sells_items si
       JOIN sells s ON s.id = si.saleId AND s.status <> 'CANCELLED'
       JOIN products p ON p.id = si.productId AND p.productType = 'SERIALIZED' AND p.isMasterProduct = 1
      WHERE si.fulfillmentStatus <> 'CANCELLED'
      ORDER BY si.id ASC`,
    { type: sequelize.QueryTypes.SELECT }
  );

  console.log(`${apply ? "APPLY" : "DRY RUN"}: checking ${lines.length} active serialized sale line(s).`);
  let legacyFlagged = 0;
  let picked = 0;
  let short = 0;
  let failed = 0;

  for (const line of lines) {
    const missing = (line.fulfilledQuantity || 0) - (line.returnedQuantity || 0) - (parseInt(line.sold, 10) || 0);
    const legacyFifo = line.serialsManuallySelected === 0 || line.serialsManuallySelected === false;
    if (missing <= 0 && !legacyFifo) continue;

    const label = `sale #${line.saleId} ${line.invoiceNumber} item #${line.saleItemId} ${line.productName}`;
    if (!apply) {
      const free = await SerialUnit.count({ where: { productId: line.productId, status: "AVAILABLE" } });
      console.log(
        `  ${label}: ${legacyFifo ? "legacy FIFO-held units -> flag auto-picked; " : ""}` +
          (missing > 0 ? `${missing} shipped unit(s) without a serial (${free} AVAILABLE for this product)` : "")
      );
      continue;
    }

    const t = await sequelize.transaction();
    try {
      if (legacyFifo) {
        const [count] = await SerialUnit.update(
          { autoPicked: true, autoPickedAt: new Date(), autoPickedBy: null },
          { where: { saleItemId: line.saleItemId, status: { [Op.in]: ["RESERVED", "SOLD"] }, confirmedAt: null }, transaction: t }
        );
        await SaleItem.update({ serialsManuallySelected: true }, { where: { id: line.saleItemId }, transaction: t });
        legacyFlagged += count;
      }
      const units = await inventoryService.ensureSerialsForLine({ saleItemId: line.saleItemId, userId: null }, { transaction: t });
      await inventoryService.refreshSerialReview([line.saleItemId], { transaction: t });
      const item = await SaleItem.findByPk(line.saleItemId, { attributes: ["serialShortfall"], transaction: t });
      await t.commit();
      picked += units.length;
      short += item ? item.serialShortfall : 0;
      console.log(
        `  ${label}: auto-picked ${units.length}${units.length ? ` (${units.map((u) => u.serialNumber).join(", ")})` : ""}` +
          (item && item.serialShortfall ? `, ${item.serialShortfall} still without a serial (shortfall)` : "")
      );
    } catch (err) {
      if (!t.finished) await t.rollback();
      failed++;
      console.error(`  ${label}: FAILED — ${err.message}`);
    }
  }

  if (apply) {
    console.log(`Done: ${picked} unit(s) auto-picked, ${legacyFlagged} legacy unit(s) flagged, ${short} unit(s) left as shortfall, ${failed} line(s) failed.`);
  } else {
    console.log("Dry run only — re-run with --apply to write these changes.");
  }
  await sequelize.close();
};

run().catch(async (err) => {
  console.error(err);
  await sequelize.close();
  process.exit(1);
});
