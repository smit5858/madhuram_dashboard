// Fully reverses seedUpaImport.js. Targets only what that script created, identified by the
// same markers it wrote: Sale.invoiceNumber LIKE 'LEGACY-UPA-%' and SerialUnit.notes starting
// with "Legacy import line" — nothing pre-existing (including the 43 serials the import itself
// skipped because they already existed live, and any customer that existed before this import)
// is touched.
//
// Run from backend/: node scripts/undoUpaImport.js
// Safe to delete after running once.
const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "..", "..", ".env"), override: true });
const { Op } = require("sequelize");
const sequelize = require("../config/db");
const {
  Product,
  Sale,
  SaleItem,
  SerialUnit,
  CustomerLedgerEntry,
  AccountEntry,
  Customer,
} = require("../models");
const { recalculateDay } = require("../services/dailyBalance.service");

const PRODUCT_NAME = "BLACK UPA";
const INVOICE_PREFIX = "LEGACY-UPA-%";
const NOTES_MARKER = "Legacy import line%";

(async () => {
  const product = await Product.findOne({ where: { name: PRODUCT_NAME } });
  if (!product) {
    console.error(`Product "${PRODUCT_NAME}" not found. Aborting.`);
    process.exit(1);
  }
  const productId = product.id;
  const touchedDates = [];

  await sequelize.transaction(async (t) => {
    const sales = await Sale.findAll({ where: { invoiceNumber: { [Op.like]: INVOICE_PREFIX } }, transaction: t });
    const saleIds = sales.map((s) => s.id);
    const customerIdsOnSales = [...new Set(sales.map((s) => s.customerId).filter(Boolean))];

    console.log(`Found ${saleIds.length} imported sales (invoiceNumber LIKE '${INVOICE_PREFIX}').`);

    const ledgerCount = await CustomerLedgerEntry.destroy({ where: { saleId: { [Op.in]: saleIds } }, transaction: t });
    console.log(`Deleted ${ledgerCount} customer_ledger_entries.`);

    const incomeRows = await AccountEntry.findAll({
      where: { referenceType: "sale", referenceId: { [Op.in]: saleIds } },
      attributes: ["entryDate"],
      transaction: t,
    });
    touchedDates.push(...new Set(incomeRows.map((r) => r.entryDate)));
    const incomeCount = await AccountEntry.destroy({
      where: { referenceType: "sale", referenceId: { [Op.in]: saleIds } },
      transaction: t,
    });
    console.log(`Deleted ${incomeCount} account_entries (income).`);

    const itemCount = await SaleItem.destroy({ where: { saleId: { [Op.in]: saleIds } }, transaction: t });
    console.log(`Deleted ${itemCount} sells_items.`);

    const saleCount = await Sale.destroy({ where: { id: { [Op.in]: saleIds } }, transaction: t });
    console.log(`Deleted ${saleCount} sells.`);

    const serialCount = await SerialUnit.destroy({
      where: { productId, notes: { [Op.like]: NOTES_MARKER } },
      transaction: t,
    });
    console.log(`Deleted ${serialCount} serial_units.`);

    // Only remove customers that (a) were one of this import's candidates, (b) now have zero
    // remaining ledger entries (i.e. nothing else references them), and (c) were created today
    // by this import run — never a pre-existing customer that happened to share a phone number
    // (e.g. a real customer created back in September).
    let removedCustomers = 0;
    for (const customerId of customerIdsOnSales) {
      const remaining = await CustomerLedgerEntry.count({ where: { customerId }, transaction: t });
      if (remaining > 0) continue;
      const customer = await Customer.findByPk(customerId, { transaction: t });
      if (!customer) continue;
      const ageMs = Date.now() - new Date(customer.createdAt).getTime();
      if (ageMs > 1000 * 60 * 60 * 24) {
        console.log(`  Skipping customer ${customer.name} (${customer.phone}) — existed before this import, leaving it.`);
        continue;
      }
      await customer.destroy({ transaction: t });
      removedCustomers += 1;
      console.log(`  Removed customer created by this import: ${customer.name} (${customer.phone}).`);
    }
    console.log(`Removed ${removedCustomers} customer(s) created solely by this import.`);
  });

  console.log("Undo transaction committed. Everything the import created has been removed.");

  const dates = Array.from(new Set(touchedDates)).sort();
  console.log(`Recalculating daily balances back down for ${dates.length} dates...`);
  for (const date of dates) {
    await recalculateDay(date);
  }
  console.log("All done.");
  process.exit(0);
})().catch((err) => {
  console.error("Undo failed, transaction rolled back:", err);
  process.exit(1);
});
