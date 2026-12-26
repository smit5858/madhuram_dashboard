// One-off historical data import: reads upa_import_data.json (parsed from the old "BLACK UPA"
// paper/Excel records) and creates the real Sale/Item/SerialUnit/Ledger/Income rows for it,
// through the app's own Sequelize models instead of hand-written SQL.
//
// Business rules applied (agreed with the user before generating the data file):
//  - "full_sale": complete sale (date + price known) -> Sale + SaleItem + SerialUnit(SOLD) +
//    Income, and a Ledger SALE/PAYMENT pair (net zero / Settled) only if a phone number exists.
//  - "sold_no_price": sold but price unknown -> SerialUnit(SOLD) only, no Sale/Income (keeps
//    financial totals honest; customer/date preserved in the unit's notes).
//  - "available": never sold -> SerialUnit(AVAILABLE) only.
//  - "return_only": unit was returned -> SerialUnit(RETURNED), no Sale/Income.
//  - "resold_pair": same physical serial sold twice (returned in between) -> first sale gets
//    full Income, unit marked RETURNED, second sale creates Sale+Ledger but NO Income (avoids
//    double-counting revenue for one physical unit).
//
// Run from backend/: node scripts/seedUpaImport.js
// Safe to delete after running once.
const fs = require("fs");
const path = require("path");
// Same .env resolution as backend/server.js (project root, one level above backend/) — this
// script is run standalone, so it never goes through server.js's own dotenv.config() call.
require("dotenv").config({ path: path.resolve(__dirname, "..", "..", ".env"), override: true });
const sequelize = require("../config/db");
const { Product, Customer, Sale, SaleItem, SerialUnit, CustomerLedgerEntry, AccountEntry } = require("../models");
const { recalculateDay } = require("../services/dailyBalance.service");

const DATA_FILE = process.argv[2] || path.join(__dirname, "upa_import_data.json");
const { product_name, actions } = JSON.parse(fs.readFileSync(DATA_FILE, "utf-8"));

let invoiceSeq = 0;
const nextInvoice = () => `LEGACY-UPA-${String(++invoiceSeq).padStart(4, "0")}`;

const touchedDates = new Set();
const customerCache = new Map(); // phone -> customer id

const findOrCreateCustomer = async (mobile, name, location, t) => {
  if (!mobile) return null;
  if (customerCache.has(mobile)) return customerCache.get(mobile);
  const [customer] = await Customer.findOrCreate({
    where: { phone: mobile },
    defaults: { name: name || "Unknown", phone: mobile, city: location || null, isActive: true },
    transaction: t,
  });
  customerCache.set(mobile, customer.id);
  return customer.id;
};

const createSaleAndItem = async (r, productId, t) => {
  const customerId = await findOrCreateCustomer(r.mobile, r.customer_name, r.location, t);
  const price = r.sell_price;
  const sale = await Sale.create(
    {
      invoiceNumber: nextInvoice(),
      customerId,
      customerName: r.customer_name || "Unknown",
      customerNumber: r.mobile || null,
      city: r.location || null,
      sellingAmount: price || 0,
      collectedAmount: price || 0,
      pendingAmount: 0,
      refundedAmount: 0,
      paymentStatus: "PAID",
      fulfillmentStatus: "FULFILLED",
      status: "FULFILLED",
      notes: `Legacy BLACK UPA import, source line ${r.line}.`,
      to: "Madhuram Motor",
      createdAt: r.sell_date ? new Date(`${r.sell_date}T12:00:00Z`) : new Date(),
      updatedAt: r.sell_date ? new Date(`${r.sell_date}T12:00:00Z`) : new Date(),
    },
    { transaction: t }
  );

  const item = await SaleItem.create(
    {
      saleId: sale.id,
      productId,
      quantity: 1,
      sellingPrice: price || 0,
      fulfillmentStatus: "FULFILLED",
      allocatedQuantity: 0,
      fulfilledQuantity: 1,
      backorderedQuantity: 0,
      returnedQuantity: 0,
    },
    { transaction: t }
  );

  if (customerId) {
    await CustomerLedgerEntry.create(
      { customerId, saleId: sale.id, type: "SALE", amount: -(price || 0), transactionDate: r.sell_date },
      { transaction: t }
    );
    await CustomerLedgerEntry.create(
      { customerId, saleId: sale.id, type: "PAYMENT", amount: price || 0, paymentMethod: "Cash", transactionDate: r.sell_date },
      { transaction: t }
    );
  }

  return { sale, item };
};

const createIncome = async (r, sale, t) => {
  await AccountEntry.create(
    {
      entryType: "INCOME",
      category: "Sale",
      description: `Legacy BLACK UPA sale - ${r.customer_name || "Unknown"}`,
      amount: r.sell_price || 0,
      entryDate: r.sell_date,
      referenceType: "sale",
      referenceId: sale.id,
      customerName: r.customer_name || null,
      customerPhone: r.mobile || null,
      productName: product_name,
      serialNumber: r.serial_number,
      paymentMethod: "Cash",
      status: "APPROVED",
    },
    { transaction: t }
  );
  touchedDates.add(r.sell_date);
};

(async () => {
  const product = await Product.findOne({ where: { name: product_name } });
  if (!product) {
    console.error(`Product "${product_name}" not found. Aborting.`);
    process.exit(1);
  }
  const productId = product.id;

  // Some of the most recent sheet rows turned out to already be tracked live (entered through
  // the app itself, not just on paper) — skip any serial that already exists for this product
  // rather than letting one collision abort the whole import.
  const existingUnits = await SerialUnit.findAll({ where: { productId }, attributes: ["serialNumber"] });
  const existingSerials = new Set(existingUnits.map((u) => u.serialNumber.toUpperCase()));
  const skipped = [];

  const counts = { full_sale: 0, sold_no_price: 0, available: 0, return_only: 0, resold_pair: 0 };

  await sequelize.transaction(async (t) => {
    for (const a of actions) {
      if (existingSerials.has(a.serial_number)) {
        skipped.push({ kind: a.kind, serial_number: a.serial_number, line: a.line ?? `${a.first?.line}/${a.second?.line}` });
        continue;
      }
      counts[a.kind] = (counts[a.kind] || 0) + 1;

      if (a.kind === "return_only") {
        await SerialUnit.create(
          {
            productId,
            serialNumber: a.serial_number,
            status: "RETURNED",
            purchasePrice: a.buy_price,
            purchaseDate: a.buy_date,
            notes: `Legacy import line ${a.line}. Returned by ${a.customer_name}.`,
          },
          { transaction: t }
        );
      } else if (a.kind === "available") {
        await SerialUnit.create(
          {
            productId,
            serialNumber: a.serial_number,
            status: "AVAILABLE",
            purchasePrice: a.buy_price,
            purchaseDate: a.buy_date,
            notes: `Legacy import line ${a.line}.`,
          },
          { transaction: t }
        );
      } else if (a.kind === "sold_no_price") {
        await SerialUnit.create(
          {
            productId,
            serialNumber: a.serial_number,
            status: "SOLD",
            purchasePrice: a.buy_price,
            purchaseDate: a.buy_date,
            soldAt: a.sell_date ? new Date(`${a.sell_date}T12:00:00Z`) : null,
            notes: `Legacy import line ${a.line}. Sold to ${a.customer_name} on ${a.sell_date} (price not recorded in source).`,
          },
          { transaction: t }
        );
      } else if (a.kind === "full_sale") {
        const { sale, item } = await createSaleAndItem(a, productId, t);
        await SerialUnit.create(
          {
            productId,
            serialNumber: a.serial_number,
            status: "SOLD",
            purchasePrice: a.buy_price,
            sellingPrice: a.sell_price,
            purchaseDate: a.buy_date,
            soldAt: new Date(`${a.sell_date}T12:00:00Z`),
            saleItemId: item.id,
            notes: `Legacy import line ${a.line}`,
          },
          { transaction: t }
        );
        await createIncome(a, sale, t);
      } else if (a.kind === "resold_pair") {
        const { sale: sale1, item: item1 } = await createSaleAndItem(a.first, productId, t);
        await SerialUnit.create(
          {
            productId,
            serialNumber: a.serial_number,
            status: "SOLD",
            purchasePrice: a.first.buy_price,
            sellingPrice: a.first.sell_price,
            purchaseDate: a.first.buy_date,
            soldAt: new Date(`${a.first.sell_date}T12:00:00Z`),
            saleItemId: item1.id,
            notes: `Legacy import line ${a.first.line}. First sale of a resold unit.`,
          },
          { transaction: t }
        );
        await createIncome(a.first, sale1, t);

        await SerialUnit.update(
          { status: "RETURNED" },
          { where: { productId, serialNumber: a.serial_number }, transaction: t }
        );
        // The physical unit's saleItemId is about to move to the second sale (matching the
        // app's own "saleItemId tracks the most recent sale" convention), so the first sale's
        // item would otherwise look like it's still waiting for a serial to be assigned
        // (getUnassignedSerialLines counts fulfilledQuantity - returnedQuantity - linked units).
        // Marking it returned here is exactly what the app's real return flow (applyReturn) does.
        item1.returnedQuantity = 1;
        await item1.save({ transaction: t });

        const { item: item2 } = await createSaleAndItem(
          { ...a.second, buy_price: a.first.buy_price },
          productId,
          t
        );
        await SerialUnit.update(
          { status: "SOLD", saleItemId: item2.id, soldAt: new Date(`${a.second.sell_date}T12:00:00Z`), sellingPrice: a.second.sell_price },
          { where: { productId, serialNumber: a.serial_number }, transaction: t }
        );
        // Intentionally no createIncome() for the resale — per the user's decision, the second
        // sale's price is not recorded as income (avoids double-counting one physical unit).
      }
    }
  });

  console.log("Import transaction committed. Action counts:", counts);
  if (skipped.length) {
    console.log(`Skipped ${skipped.length} action(s) already tracked live (serial already existed):`);
    skipped.forEach((s) => console.log(`  - [${s.kind}] ${s.serial_number} (source line ${s.line})`));
  }

  const dates = Array.from(touchedDates).sort();
  console.log(`Recalculating daily balances for ${dates.length} dates...`);
  for (const date of dates) {
    await recalculateDay(date);
  }
  console.log("All done.");
  process.exit(0);
})().catch((err) => {
  console.error("Import failed, transaction rolled back:", err);
  process.exit(1);
});
