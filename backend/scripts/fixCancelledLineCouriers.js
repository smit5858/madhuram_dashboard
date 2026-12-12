// One-off repair script — run manually once. NOT wired into server.js boot.
//
// A sale-wide courier status change (courier.controller.js#updateCourierBySale) used to update
// every courier row of the sale, Cancelled ones included, so a product removed from the sale in
// Sells -> Edit came back into its shipment as Pending/Out for Delivery. This finds active courier
// rows whose sale line is CANCELLED and cancels them again. Stock is not touched: a cancelled line
// holds no reservation (dispatchCourierLines never dispatches a cancelled line).
//
// Usage:
//   node backend/scripts/fixCancelledLineCouriers.js            (dry run — prints what would change)
//   node backend/scripts/fixCancelledLineCouriers.js --apply    (writes the changes)
//
// Idempotent: a second run finds nothing.

const { Op } = require("sequelize");
const sequelize = require("../config/db");
const { Courier, SaleItem } = require("../models");
const { recalculateCourierChargeForDates } = require("../services/courierCharge.service");
const orderService = require("../services/order.service");

const run = async () => {
  const apply = process.argv.includes("--apply");
  const t = await sequelize.transaction();
  try {
    const rows = await Courier.findAll({
      where: { status: { [Op.ne]: "CANCELLED" } },
      include: [{ model: SaleItem, required: true, where: { fulfillmentStatus: "CANCELLED" }, attributes: ["id"] }],
      transaction: t,
      lock: t.LOCK.UPDATE,
    });

    console.log(`${apply ? "APPLY" : "DRY RUN"}: found ${rows.length} active courier row(s) of removed sale lines.`);
    const saleIdsWithCharge = new Set();
    for (const row of rows) {
      console.log(`  courier #${row.id} sale #${row.saleId} item #${row.saleItemId} "${row.productName}": ${row.status} -> CANCELLED`);
      if ((parseFloat(row.charge) || 0) > 0 && row.saleId) saleIdsWithCharge.add(row.saleId);
      row.status = "CANCELLED";
      row.pending = false;
      await row.save({ transaction: t });
    }
    await recalculateCourierChargeForDates(rows.map((r) => r.entryDate), { transaction: t });
    // A cancelled row that carried the sale's courier charge hands it to a remaining row.
    for (const saleId of saleIdsWithCharge) {
      await orderService.syncSaleCourierCharge(saleId, { transaction: t });
    }

    if (apply) {
      await t.commit();
      console.log(`Done. ${rows.length} row(s) cancelled.`);
    } else {
      await t.rollback();
      console.log("Dry run only — nothing was written. Re-run with --apply to make these changes.");
    }
  } catch (err) {
    if (!t.finished) await t.rollback();
    console.error("Repair failed, rolled back:", err.message);
    process.exit(1);
  }
};

if (require.main === module) {
  run().then(() => process.exit(0));
}

module.exports = run;
