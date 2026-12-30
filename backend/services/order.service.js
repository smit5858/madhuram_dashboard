const { Op } = require("sequelize");
const dayjs = require("dayjs");
const sequelize = require("../config/db");
const { normalizeCustomerType } = require("../helper/customerType");
const { Sale, SaleItem, Product, Stock, StockMovement, SerialUnit, Customer, Courier, Payment, SaleBankAccount, CustomerLedgerEntry, AccountEntry, SaleCancellationLog, User } = require("../models");
const inventoryService = require("./inventory.service");
const { separateShipmentGroupId, separateEntryKey } = require("../helper/courierEntry");
const { notify } = require("./notification.service");
const {
  createIncomeForSale,
  removeIncomeForSale,
  removeIncomeForCourier,
  syncIncomeForSaleUpdate,
  SALE_PAYMENT_REFERENCE,
  createEntryForSalePayment,
  syncEntryForSalePayment,
  removeEntriesForSalePayments,
} = require("./incomeSync.service");
const { recalculateDay } = require("./dailyBalance.service");
const { getTodayIST } = require("../helper/businessDate");
const customerLedgerService = require("./customerLedger.service");
const { recalculateCourierChargeForDates } = require("./courierCharge.service");

// Sequential per-month invoice numbers, e.g. MM-202608-0001. Row-locked read of the last
// invoice in the current month prevents two concurrent creates from colliding.
const generateInvoiceNumber = async (t) => {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const year = now.getFullYear();
  const prefix = `MM-${year}${month}`;

  const lastSale = await Sale.findOne({
    where: { invoiceNumber: { [Op.like]: `${prefix}-%` } },
    order: [["id", "DESC"]],
    lock: true,
    transaction: t,
  });

  let seq = 1;
  if (lastSale && lastSale.invoiceNumber) {
    const parts = lastSale.invoiceNumber.split("-");
    seq = parseInt(parts[parts.length - 1]) + 1;
  }

  return `${prefix}-${String(seq).padStart(4, "0")}`;
};

// BankTransfer/UPI/Card need at least one bank account named once money has actually been
// collected on the sale — same shared rule as Income and Customer Ledger (see helper/paymentMethod.js).
const { requiresBankAccount: needsBankSplit } = require("../helper/paymentMethod");

// Every real payment method a single Payment row (or Sale.paymentMethod, when only one method was
// used) can be. "COD" was retired in favor of "Cash" — see server.js#ensureCodPaymentMethodBackfilled
// for the one-time data migration. "Multiple" is a separate, derived-only Sale.paymentMethod value
// (see recomputeSalePaymentMethod below) — it can never be assigned to a single Payment row.
const VALID_PAYMENT_METHODS = ["Cash", "UPI", "Card", "BankTransfer", "Other"];

// Whether a sale line gets a Courier (shipment-tracking) record. A real SOFTWARE product is
// fulfilled via installation/service and never ships; but the non-catalog "Other" placeholder
// (also SOFTWARE-typed, isMasterProduct: false) and Quick Add products are physical items arranged
// per sale — they skip stock/backorder entirely (see inventory.service.js#isNonInventoryProduct)
// and get a normal Courier record like any in-stock product — unless a Quick Add item was added as
// Software (createsCourierEntry: false). Single definition: inventory.service.js#shipsViaCourier.
const shipsViaCourier = (product) => inventoryService.shipsViaCourier(product);

// A line is dispatched once its courier went Out for Delivery / Done (stock deducted — see
// inventoryService.dispatchCourierLines). A physical line with no courier at all but units already
// out is dispatched too (a sale fulfilled before couriers handled dispatch). From then on its
// quantity can't change. Removing or swapping it goes through closeDispatchedLine.
const DISPATCHED_COURIER_STATUSES = ["OUT_FOR_DELIVERY", "DONE"];
const DISPATCHED_ITEM_MESSAGE = "This item has already been dispatched, so its quantity can't be changed. Remove it or swap it for another product.";
// Pure check over already-loaded rows; `couriers` are the line's Courier rows (any status).
const isLineDispatched = (item, product, couriers) => {
  if (!product || !shipsViaCourier(product)) return false;
  const active = (couriers || []).filter((c) => c.status !== "CANCELLED");
  if (active.some((c) => DISPATCHED_COURIER_STATUSES.includes(c.status))) return true;
  return active.length === 0 && (item.fulfilledQuantity || 0) - (item.returnedQuantity || 0) > 0;
};
const checkLineDispatched = async (item, { transaction }) => {
  const product = await Product.findByPk(item.productId, { transaction });
  const couriers = await Courier.findAll({ where: { saleItemId: item.id }, attributes: ["status"], transaction });
  return isLineDispatched(item, product, couriers);
};
// Removing or swapping a dispatched line is a return/exchange, which has its own permission
// (helper/permissionScope.js#canReturnExchange). Callers must pass it; missing means not allowed.
const assertCanReturnExchange = (allowed) => {
  if (allowed) return;
  const err = new Error("This product was already sent out. You don't have permission to return or exchange it.");
  err.statusCode = 403;
  throw err;
};
const assertLineNotDispatched = async (item, { transaction }) => {
  if (await checkLineDispatched(item, { transaction })) {
    const err = new Error(DISPATCHED_ITEM_MESSAGE);
    err.statusCode = 409;
    throw err;
  }
};

// Total amount actually owed on a sale — selling amount plus courier/shipping charge. This is
// the figure payments are measured against everywhere (pendingAmount, paymentStatus, "how much
// is left to collect"), not sellingAmount alone.
const computeOrderTotal = (sellingAmount, courierCharge) => (parseFloat(sellingAmount) || 0) + (parseFloat(courierCharge) || 0);

// A sale line's value (sellingPrice is per unit). A cancelled line is worth nothing.
const lineValue = (item) => (item.fulfillmentStatus === "CANCELLED" ? 0 : (parseInt(item.quantity) || 0) * (parseFloat(item.sellingPrice) || 0));

// Keeps a sale's money in step after one of its lines was added, removed, swapped or re-priced
// before dispatch: shifts sellingAmount by the change in line value (so a header discount is kept),
// then recomputes pending/payment status and resyncs the customer ledger debit and the Income entry
// (incl. its product summary) — the same steps as sells.controller.js#updateSale. Runs inside the
// caller's transaction; returns the Income entry date to recalculate AFTER commit (or null).
const applySaleLineValueChange = async (saleId, valueDelta, { userId, transaction: t }) => {
  const sale = await Sale.findByPk(saleId, { transaction: t, lock: true });
  if (!sale || sale.status === "CANCELLED") return null;
  const delta = Math.round((parseFloat(valueDelta) || 0) * 100) / 100;
  if (delta !== 0) {
    sale.sellingAmount = Math.max(0, Math.round(((parseFloat(sale.sellingAmount) || 0) + delta) * 100) / 100);
    sale.pendingAmount = Math.max(0, computeOrderTotal(sale.sellingAmount, sale.courierCharge) - (parseFloat(sale.collectedAmount) || 0));
    sale.paymentStatus = computePaymentStatus({
      sellingAmount: parseFloat(sale.sellingAmount),
      collectedAmount: parseFloat(sale.collectedAmount) || 0,
      refundedAmount: parseFloat(sale.refundedAmount) || 0,
      courierCharge: parseFloat(sale.courierCharge) || 0,
    });
    await customerLedgerService.updateSaleDebit(sale.id, sale.customerId, computeOrderTotal(sale.sellingAmount, sale.courierCharge), {
      transaction: t,
      userId,
    });
    await customerLedgerService.syncSaleLedger(sale, { transaction: t, userId });
    await sale.save({ transaction: t });
  }
  return syncIncomeForSaleUpdate(sale, { transaction: t, refreshProducts: true });
};

// Validates and normalizes a `payments` array — the multi-payment-method entry point used by both
// createOrder (initial payment(s) on a brand-new sale) and applyPaymentsToSale (topping up an
// existing sale). Each row is {method, amount, bankAccountId?, transactionRef?, notes?}; zero-amount
// rows are silently dropped (a blank row left in the UI is not an error — see the "Handle zero/empty
// payment amounts" requirement this mirrors). BankTransfer/UPI rows must name a bank account once
// their amount is positive, matching normalizeBankPayments' server-side check for the same two
// methods. `allowNegative` lets a row correct an over-collection (a negative amount) — used by
// applyPaymentsToSale/recordPayments, never by createOrder (a brand-new sale has nothing to correct
// yet). Overpaying against the order total is allowed and must never block submission — the caller
// (applyPaymentsToSale/createOrder) is responsible for clamping pendingAmount at 0 and surfacing the
// extra as an overpaid amount, not for rejecting the payment.
const normalizePayments = (payments, { allowNegative = false } = {}) => {
  const rows = (Array.isArray(payments) ? payments : [])
    .map((p) => ({
      method: p && p.method,
      amount: p ? parseFloat(p.amount) || 0 : 0,
      bankAccountId: p && p.bankAccountId ? Number(p.bankAccountId) : null,
      transactionRef: p && p.transactionRef ? String(p.transactionRef).trim() || null : null,
      notes: p && p.notes ? String(p.notes).trim() || null : null,
    }))
    .filter((row) => row.amount !== 0);

  for (const row of rows) {
    if (!VALID_PAYMENT_METHODS.includes(row.method)) {
      const err = new Error("Each payment must have a valid payment method");
      err.statusCode = 400;
      throw err;
    }
    if (!allowNegative && row.amount <= 0) {
      const err = new Error("Each payment amount must be greater than 0");
      err.statusCode = 400;
      throw err;
    }
    if (needsBankSplit(row.method) && row.amount > 0 && !row.bankAccountId) {
      const err = new Error(`Select a bank account for the ${row.method} payment`);
      err.statusCode = 400;
      throw err;
    }
  }

  const total = rows.reduce((sum, row) => sum + row.amount, 0);

  return { rows, total };
};

// Recomputes a Sale's header paymentMethod from the actual set of Payment rows recorded against
// it: null when nothing's been collected yet, the single method when only one was used, or
// "Multiple" once more than one distinct method contributed to collectedAmount. The itemized
// breakdown always lives in the Payment rows themselves — this is only a quick-glance summary for
// the sales list/export/notifications. Must run inside the same transaction as whatever just
// created/removed Payment rows for this sale. Return / Exchange payments (separateEntry) only count
// when nothing else was paid.
const recomputeSalePaymentMethod = async (saleId, { transaction: t }) => {
  const rows = await Payment.findAll({ where: { saleId }, attributes: ["method", "separateEntry"], transaction: t, raw: true });
  const own = rows.filter((r) => !r.separateEntry);
  const methods = [...new Set((own.length > 0 ? own : rows).map((r) => r.method).filter(Boolean))];
  return methods.length === 0 ? null : methods.length === 1 ? methods[0] : "Multiple";
};

// Applies a batch of new payment entries to an already-loaded, locked `sale` instance: creates one
// Payment row per entry, updates collectedAmount/pendingAmount/paymentStatus/paymentMethod/
// bankAccountId on `sale` (the caller is responsible for sale.save()), and logs a matching customer
// ledger entry per row (recordPayment for a positive amount, recordAdjustment for a negative
// correction) — same per-entry pairing createOrder uses for a brand-new sale's initial payment(s).
// Shared by recordPayments (its own transaction) and updateSale (already inside one). Returns the
// normalized rows that were actually applied (empty if every row was zero-amount).
// separateEntry: the caller gives each payment its own Income / Expense entry (returnExchange).
const applyPaymentsToSale = async (sale, payments, { userId, allowNegative = true, separateEntry = false } = {}, { transaction: t }) => {
  const { rows, total } = normalizePayments(payments, { allowNegative });
  if (rows.length === 0) return rows;

  const orderTotal = computeOrderTotal(sale.sellingAmount, sale.courierCharge);
  const newCollected = Math.max(0, parseFloat(sale.collectedAmount) + total);
  sale.collectedAmount = newCollected;
  sale.pendingAmount = Math.max(0, orderTotal - newCollected);
  sale.paymentStatus = computePaymentStatus({
    sellingAmount: parseFloat(sale.sellingAmount),
    collectedAmount: newCollected,
    refundedAmount: parseFloat(sale.refundedAmount),
    courierCharge: parseFloat(sale.courierCharge) || 0,
  });

  // Keeps each created Payment row paired with the row that produced it, so the mirrored
  // customer-ledger entry below can be linked back to it (see CustomerLedgerEntry.paymentId) —
  // needed for updatePayment/deletePayment to find and adjust the right ledger entry later.
  const createdPayments = [];
  for (const row of rows) {
    const payment = await Payment.create(
      {
        saleId: sale.id,
        amount: row.amount,
        method: row.method,
        bankAccountId: row.bankAccountId,
        transactionRef: row.transactionRef,
        notes: row.notes,
        separateEntry,
        createdBy: userId,
      },
      { transaction: t }
    );
    row.payment = payment;
    createdPayments.push(payment);
    if (row.bankAccountId && !sale.bankAccountId) sale.bankAccountId = row.bankAccountId;
  }

  sale.paymentMethod = await recomputeSalePaymentMethod(sale.id, { transaction: t });

  // No SALE ledger entry means the sale was fully paid so far (see syncSaleLedger) — mirroring
  // just these rows would leave orphan credits/adjustments, so let the sync decide instead.
  const hasLedgerDebit = sale.customerId
    ? !!(await CustomerLedgerEntry.findOne({ where: { saleId: sale.id, type: "SALE" }, transaction: t }))
    : false;
  if (sale.customerId && !hasLedgerDebit) {
    await customerLedgerService.syncSaleLedger(sale, { transaction: t, userId });
  } else if (sale.customerId) {
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const ledgerRecordFn = row.amount > 0 ? customerLedgerService.recordPayment : customerLedgerService.recordAdjustment;
      await ledgerRecordFn(
        {
          customerId: sale.customerId,
          saleId: sale.id,
          paymentId: createdPayments[i].id,
          amount: row.amount,
          paymentMethod: row.method,
          bankAccountId: row.bankAccountId,
          bankPayments: row.bankAccountId ? [{ bankAccountId: row.bankAccountId, amount: Math.abs(row.amount) }] : [],
          note: row.notes,
          userId,
        },
        { transaction: t }
      );
    }
  }

  return rows;
};

// Edits one existing Payment row directly (as opposed to applyPaymentsToSale, which only ever
// adds new rows) — e.g. correcting a mistyped amount or the wrong method on a payment already
// recorded against a sale. Recomputes collectedAmount as the true SUM of every remaining Payment
// row (not a delta) so it can never drift, then pendingAmount/paymentStatus/paymentMethod off of
// that. Only ever touches a payment already > 0 and never sets it to <= 0 — a correction that
// needs to zero out or reverse a payment is what the negative-row path in applyPaymentsToSale is
// for; this endpoint is for fixing a genuine data-entry mistake on a real payment. Leaves
// SaleBankAccount (the separate, independent bank-split allocation table) untouched, same as
// every other payment-mutating path except an explicit `bankPayments` edit on updateSale.
const updatePayment = async ({ saleId, paymentId, amount, method, bankAccountId, transactionRef, notes, canViewAll, userId }) => {
  const t = await sequelize.transaction();
  try {
    const sale = await Sale.findByPk(saleId, { transaction: t, lock: true });
    if (!sale) {
      const err = new Error("Sale not found");
      err.statusCode = 404;
      throw err;
    }
    if (!canViewAll && sale.createdBy !== userId) {
      const err = new Error("Forbidden: You do not have permission to update this sale");
      err.statusCode = 403;
      throw err;
    }

    const payment = await Payment.findOne({ where: { id: paymentId, saleId }, transaction: t, lock: true });
    if (!payment) {
      const err = new Error("Payment not found");
      err.statusCode = 404;
      throw err;
    }

    if (payment.separateEntry && parseFloat(payment.amount) < 0) {
      const err = new Error("Money given back in a return can't be edited. Delete it if it was recorded by mistake.");
      err.statusCode = 400;
      throw err;
    }
    const parsedAmount = amount !== undefined ? parseFloat(amount) : parseFloat(payment.amount);
    if (isNaN(parsedAmount) || parsedAmount <= 0) {
      const err = new Error("Payment amount must be greater than 0");
      err.statusCode = 400;
      throw err;
    }
    const resolvedMethod = method !== undefined ? method : payment.method;
    if (!VALID_PAYMENT_METHODS.includes(resolvedMethod)) {
      const err = new Error("Each payment must have a valid payment method");
      err.statusCode = 400;
      throw err;
    }
    const resolvedBankAccountId = bankAccountId !== undefined ? (bankAccountId ? Number(bankAccountId) : null) : payment.bankAccountId;
    if (needsBankSplit(resolvedMethod) && !resolvedBankAccountId) {
      const err = new Error(`Select a bank account for the ${resolvedMethod} payment`);
      err.statusCode = 400;
      throw err;
    }

    payment.amount = parsedAmount;
    payment.method = resolvedMethod;
    payment.bankAccountId = resolvedBankAccountId;
    if (transactionRef !== undefined) payment.transactionRef = transactionRef ? String(transactionRef).trim() || null : null;
    if (notes !== undefined) payment.notes = notes ? String(notes).trim() || null : null;
    await payment.save({ transaction: t });
    const entryDate = payment.separateEntry ? await syncEntryForSalePayment(payment, { transaction: t }) : null;

    const totalCollected = parseFloat(await Payment.sum("amount", { where: { saleId: sale.id }, transaction: t })) || 0;
    const orderTotal = computeOrderTotal(sale.sellingAmount, sale.courierCharge);
    sale.collectedAmount = totalCollected;
    sale.pendingAmount = Math.max(0, orderTotal - totalCollected);
    sale.paymentStatus = computePaymentStatus({
      sellingAmount: parseFloat(sale.sellingAmount),
      collectedAmount: totalCollected,
      refundedAmount: parseFloat(sale.refundedAmount),
      courierCharge: parseFloat(sale.courierCharge) || 0,
    });
    sale.paymentMethod = await recomputeSalePaymentMethod(sale.id, { transaction: t });
    await sale.save({ transaction: t });

    // Keep the mirrored customer-ledger entry (if any — see CustomerLedgerEntry.paymentId) in
    // sync so the Debited/Ledger screen never shows stale numbers for a payment edited here.
    if (sale.customerId) {
      const entry = await customerLedgerService.findEntryByPaymentId(payment.id, { transaction: t });
      if (entry) {
        await customerLedgerService.updateEntry(
          { entryId: entry.id, amount: parsedAmount, paymentMethod: resolvedMethod, reference: payment.transactionRef },
          { transaction: t }
        );
        entry.bankAccountId = needsBankSplit(resolvedMethod) ? resolvedBankAccountId : null;
        await entry.save({ transaction: t });
      }
      // A previously fully paid sale that now has an outstanding amount enters the ledger here.
      await customerLedgerService.syncSaleLedger(sale, { transaction: t, userId });
    }

    await t.commit();
    if (entryDate) await recalculateDay(entryDate);
    return sale;
  } catch (err) {
    if (!t.finished) await t.rollback();
    throw err;
  }
};

// Removes one existing Payment row outright (e.g. it was recorded in error) and recomputes the
// sale's collectedAmount/pendingAmount/paymentStatus/paymentMethod, plus removes the mirrored
// customer-ledger entry if one exists — same SUM-based recompute and SaleBankAccount hands-off
// as updatePayment above.
const deletePayment = async ({ saleId, paymentId, canViewAll, userId }) => {
  const t = await sequelize.transaction();
  try {
    const sale = await Sale.findByPk(saleId, { transaction: t, lock: true });
    if (!sale) {
      const err = new Error("Sale not found");
      err.statusCode = 404;
      throw err;
    }
    if (!canViewAll && sale.createdBy !== userId) {
      const err = new Error("Forbidden: You do not have permission to update this sale");
      err.statusCode = 403;
      throw err;
    }

    const payment = await Payment.findOne({ where: { id: paymentId, saleId }, transaction: t, lock: true });
    if (!payment) {
      const err = new Error("Payment not found");
      err.statusCode = 404;
      throw err;
    }

    const entryDates = payment.separateEntry ? await removeEntriesForSalePayments([payment.id], { transaction: t }) : [];
    await payment.destroy({ transaction: t });

    const totalCollected = parseFloat(await Payment.sum("amount", { where: { saleId: sale.id }, transaction: t })) || 0;
    const orderTotal = computeOrderTotal(sale.sellingAmount, sale.courierCharge);
    sale.collectedAmount = totalCollected;
    sale.pendingAmount = Math.max(0, orderTotal - totalCollected);
    sale.paymentStatus = computePaymentStatus({
      sellingAmount: parseFloat(sale.sellingAmount),
      collectedAmount: totalCollected,
      refundedAmount: parseFloat(sale.refundedAmount),
      courierCharge: parseFloat(sale.courierCharge) || 0,
    });
    sale.paymentMethod = await recomputeSalePaymentMethod(sale.id, { transaction: t });
    await sale.save({ transaction: t });

    if (sale.customerId) {
      const entry = await customerLedgerService.findEntryByPaymentId(payment.id, { transaction: t });
      if (entry) await customerLedgerService.deleteEntry({ entryId: entry.id }, { transaction: t });
      await customerLedgerService.syncSaleLedger(sale, { transaction: t, userId });
    }

    await t.commit();
    for (const date of entryDates) await recalculateDay(date);
    return sale;
  } catch (err) {
    if (!t.finished) await t.rollback();
    throw err;
  }
};

// Validates and normalizes a sale's bank-payment allocation rows — each {bankAccountId, amount}
// pair must name a bank account and a positive amount, and the rows may never claim more than
// what was actually collected on the sale (the same bank account can appear more than once;
// rows are never merged). Shared by createOrder below and sells.controller.js#updateSale.
const normalizeBankPayments = (bankPayments, collectedAmount, paymentMethod) => {
  const rows = (Array.isArray(bankPayments) ? bankPayments : [])
    .filter((row) => row && row.bankAccountId)
    .map((row) => ({ bankAccountId: Number(row.bankAccountId), amount: parseFloat(row.amount) || 0 }));

  // Nothing to attribute to a bank yet when collectedAmount is 0 (e.g. a pending sale awaiting
  // payment) — the requirement only kicks in once there's an actual amount collected via a
  // bank-routed method.
  if (needsBankSplit(paymentMethod) && collectedAmount > 0 && rows.length === 0) {
    const err = new Error("Select at least one bank account for this payment method");
    err.statusCode = 400;
    throw err;
  }

  for (const row of rows) {
    if (!row.amount || row.amount <= 0) {
      const err = new Error("Each bank account payment row must have an amount greater than 0");
      err.statusCode = 400;
      throw err;
    }
  }

  const total = rows.reduce((sum, row) => sum + row.amount, 0);
  if (total > collectedAmount + 0.01) {
    const err = new Error("Bank account payment amounts cannot exceed the collected amount");
    err.statusCode = 400;
    throw err;
  }

  return rows;
};

// `courierCharge` is optional (defaults to 0) so existing callers that don't have it in scope
// keep working — but PAID must reflect the full order total (selling + courier), not selling alone.
const computePaymentStatus = ({ sellingAmount, collectedAmount, refundedAmount, courierCharge = 0 }) => {
  const orderTotal = computeOrderTotal(sellingAmount, courierCharge);
  if (refundedAmount > 0 && refundedAmount >= collectedAmount) return "REFUNDED";
  if (refundedAmount > 0 && refundedAmount < collectedAmount) return "PARTIALLY_REFUNDED";
  if (collectedAmount <= 0) return "UNPAID";
  if (collectedAmount < orderTotal) return "PARTIALLY_PAID";
  return "PAID";
};

// Supersedes the item loop that used to live directly in sells.controller.createSale.
// Reservation only — no fulfillment, no courier — happens here regardless of payment
// status (decision: fulfillment is independent of payment).
const createOrder = async ({
  platform,
  customerId: inputCustomerId,
  customerName,
  customerNumber,
  paymentMethod,
  bankPayments,
  payments,
  city,
  fromAddress,
  pincode,
  sellingAmount,
  collectedAmount,
  notes,
  saleDate,
  items,
  userId,
  createCourierEntry = true,
  createAccountEntry = true,
  leadId,
  to,
  courierName,
  courierCharge,
  customerType,
  customerCategory,
}) => {
  if (!customerName || !customerName.trim()) {
    const err = new Error("Customer name is required");
    err.statusCode = 400;
    throw err;
  }
  if (!items || !Array.isArray(items) || items.length === 0) {
    const err = new Error("At least one order item is required");
    err.statusCode = 400;
    throw err;
  }
  for (const item of items) {
    if (!item.productId || !item.quantity || item.quantity < 1) {
      const err = new Error("Each item must have a valid productId and quantity >= 1");
      err.statusCode = 400;
      throw err;
    }
  }

  const parsedCourierCharge = courierCharge === undefined || courierCharge === null || courierCharge === "" ? 0 : parseFloat(courierCharge);
  if (isNaN(parsedCourierCharge) || parsedCourierCharge < 0) {
    const err = new Error("Courier charge must be a non-negative number");
    err.statusCode = 400;
    throw err;
  }

  // Dealer / Regular chosen on the Sells form — null when the form didn't send it, so an
  // existing customer's saved type is left alone. Throws a 400 for an unknown type.
  const typeFields = normalizeCustomerType(customerType, customerCategory);

  const t = await sequelize.transaction();
  try {
    // Must be this transaction's first statement: row-locking every ordered product (ascending id,
    // deadlock-safe) before any non-locking read means the read snapshot used by reserveStock's
    // SERIALIZED free-stock count includes every concurrent sale that committed before us.
    await Product.findAll({
      where: { id: [...new Set(items.map((i) => Number(i.productId)))] },
      order: [["id", "ASC"]],
      lock: true,
      transaction: t,
    });

    const selling = parseFloat(sellingAmount) || 0;

    // Two ways to submit how a sale was paid for: the current multi-payment-method `payments`
    // array (e.g. part Cash, part UPI on the same order — see normalizePayments), or the older
    // single paymentMethod + collectedAmount shape (still used by callers that never collect
    // anything up front, e.g. lead.controller.js#ensureSaleForLead's placeholder sale). Whichever
    // is given, `paymentRows` ends up as the normalized list of {method, amount, bankAccountId,
    // transactionRef} entries to create one Payment row for each of, and `collected` as their sum.
    let paymentRows;
    let collected;
    let bankPaymentRows;
    if (payments !== undefined) {
      const normalized = normalizePayments(payments);
      paymentRows = normalized.rows;
      collected = normalized.total;
      // Derived purely so the legacy sale_bank_accounts table / bankAccountId column (and the
      // customer ledger's own bank-split, further below) keep reflecting reality for any reader
      // that still relies on them — every bank-routed entry becomes one allocation row.
      bankPaymentRows = paymentRows.filter((row) => row.bankAccountId).map((row) => ({ bankAccountId: row.bankAccountId, amount: row.amount }));
    } else {
      collected = parseFloat(collectedAmount) || 0;
      // Bank Account field — shown every time regardless of Payment Method, optional, and lets
      // the collected amount be split across multiple bank accounts (each with its own amount —
      // see saleBankAccount.model.js).
      bankPaymentRows = normalizeBankPayments(bankPayments, collected, paymentMethod);
      paymentRows =
        collected > 0
          ? [{ method: paymentMethod || null, amount: collected, bankAccountId: bankPaymentRows[0]?.bankAccountId || null, transactionRef: null, notes: null }]
          : [];
    }

    const orderTotal = computeOrderTotal(selling, parsedCourierCharge);
    const pending = Math.max(0, orderTotal - collected);
    const paymentStatus = computePaymentStatus({ sellingAmount: selling, collectedAmount: collected, refundedAmount: 0, courierCharge: parsedCourierCharge });
    // bankAccountId is kept in sync as the first allocation's bank for any reader that still
    // uses the legacy single-account column.
    const bankAccountId = bankPaymentRows[0]?.bankAccountId || null;
    // Read-only quick-glance summary — null (nothing collected yet), the single method used, or
    // "Multiple" once the payments array named more than one distinct method.
    const saleHeaderPaymentMethod = paymentRows.length === 0 ? null : paymentRows.length === 1 ? paymentRows[0].method : "Multiple";

    // Customer resolve-or-create, same pattern as before
    let finalCustomerId = inputCustomerId || null;
    const trimmedPhone = customerNumber ? customerNumber.trim() : null;

    if (finalCustomerId) {
      const existingCustomer = await Customer.findByPk(finalCustomerId, { transaction: t, lock: true });
      if (!existingCustomer) finalCustomerId = null;
      else if (typeFields) await existingCustomer.update(typeFields, { transaction: t });
    }

    if (!finalCustomerId && trimmedPhone) {
      let customer = await Customer.findOne({
        where: {
          [Op.or]: [{ phone: trimmedPhone }, { phone: { [Op.like]: `%${trimmedPhone.slice(-10)}` } }],
        },
        transaction: t,
        lock: true,
      });

      if (customer) {
        finalCustomerId = customer.id;
        let needsUpdate = false;
        if (!customer.address && fromAddress) {
          customer.address = fromAddress.trim();
          needsUpdate = true;
        }
        if (!customer.city && city) {
          customer.city = city.trim();
          needsUpdate = true;
        }
        if (!customer.pincode && pincode) {
          customer.pincode = pincode.trim();
          needsUpdate = true;
        }
        if (typeFields) {
          customer.customerType = typeFields.customerType;
          customer.customerCategory = typeFields.customerCategory;
          needsUpdate = true;
        }
        if (needsUpdate) await customer.save({ transaction: t });
      } else {
        const newCustomer = await Customer.create(
          {
            name: customerName.trim(),
            phone: trimmedPhone,
            address: fromAddress ? fromAddress.trim() : null,
            city: city ? city.trim() : null,
            pincode: pincode ? pincode.trim() : null,
            ...(typeFields || {}),
            createdBy: userId,
          },
          { transaction: t }
        );
        finalCustomerId = newCustomer.id;
      }
    }

    const invoiceNumber = await generateInvoiceNumber(t);

    const sale = await Sale.create(
      {
        invoiceNumber,
        platform: platform || null,
        customerId: finalCustomerId,
        customerName: customerName.trim(),
        customerNumber: trimmedPhone,
        paymentMethod: saleHeaderPaymentMethod,
        bankAccountId,
        city: city || null,
        fromAddress: fromAddress || null,
        pincode: pincode || null,
        sellingAmount: selling,
        collectedAmount: collected,
        pendingAmount: pending,
        paymentStatus,
        fulfillmentStatus: "PENDING",
        status: "PENDING",
        notes: notes || null,
        // Defaults to today's IST date.
        saleDate: saleDate || getTodayIST(),
        createdBy: userId,
        leadId: leadId || null,
        to: to || "Madhuram Motor",
        courierName: courierName || null,
        courierCharge: parsedCourierCharge,
      },
      { transaction: t }
    );

    if (bankPaymentRows.length > 0) {
      await SaleBankAccount.bulkCreate(
        bankPaymentRows.map((row) => ({ saleId: sale.id, bankAccountId: row.bankAccountId, amount: row.amount })),
        { transaction: t }
      );
    }

    // Kept paired with the row that produced each one, so the ledger entries created below (and
    // any later edit/delete via updatePayment/deletePayment) can be linked back to it — see
    // CustomerLedgerEntry.paymentId and applyPaymentsToSale's identical pairing above.
    const createdPayments = [];
    for (const row of paymentRows) {
      const payment = await Payment.create(
        {
          saleId: sale.id,
          amount: row.amount,
          method: row.method || null,
          bankAccountId: row.bankAccountId || null,
          transactionRef: row.transactionRef || null,
          notes: row.notes || null,
          createdBy: userId,
        },
        { transaction: t }
      );
      createdPayments.push(payment);
    }

    // Sort by productId ASC so two concurrent multi-line orders touching overlapping
    // products always acquire Stock row locks in the same relative order (deadlock avoidance).
    const sortedItems = [...items].sort((a, b) => a.productId - b.productId);
    const createdLines = [];
    const shipmentGroupId = `SALE-${sale.id}`;

    for (const item of sortedItems) {
      const product = await Product.findByPk(item.productId, { transaction: t });
      if (!product) {
        const err = new Error(`Product ID ${item.productId} not found`);
        err.statusCode = 404;
        throw err;
      }

      const requested = parseInt(item.quantity);
      // Serial numbers are never assigned from the Sells module — any `item.serialNumbers` a client
      // sends is ignored. They're picked later in the Courier module (inventoryService.reassignSerials).

      const trimmedItemNotes = item.notes ? String(item.notes).trim() : null;
      const saleItem = await SaleItem.create(
        {
          saleId: sale.id,
          productId: item.productId,
          quantity: requested,
          sellingPrice: parseFloat(item.sellingPrice) || 0,
          fulfillmentStatus: "PENDING",
          allocatedQuantity: 0,
          fulfilledQuantity: 0,
          backorderedQuantity: 0,
          notes: trimmedItemNotes,
        },
        { transaction: t }
      );

      const reserveResult = await inventoryService.reserveStock(
        { productId: item.productId, saleItemId: saleItem.id, quantity: requested, userId },
        { transaction: t }
      );
      const allocated = reserveResult.allocated;
      const backordered = reserveResult.backordered;

      saleItem.allocatedQuantity = allocated;
      saleItem.backorderedQuantity = backordered;
      saleItem.fulfillmentStatus = inventoryService.computeItemFulfillmentStatus(saleItem);
      await saleItem.save({ transaction: t });

      // Every physical order line gets a Courier record immediately — no separate acceptance
      // step. Fully-allocated lines start Pending; anything still backordered starts Waiting for
      // Stock. All lines from this sale share one shipment group (defaulting to "wait for the
      // complete order") until the Courier Employee splits it via updateShipmentType.
      // Never for SOFTWARE lines — software is fulfilled via installation/service, never shipped.
      // createCourierEntry is false only for the placeholder sale a Lead auto-creates; every sale
      // from the Sells form gets its courier entries (sells.controller.js forces it on).
      const courier = createCourierEntry && shipsViaCourier(product)
        ? await Courier.create(
            {
              customerName: customerName.trim(),
              name: customerName.trim(),
              address: fromAddress || null,
              pincode: pincode || null,
              city: city || null,
              mobileNo: trimmedPhone,
              phone: trimmedPhone,
              productName: product.name,
              quantity: requested,
              pending: true,
              status: allocated >= requested ? "PENDING" : "WAITING_FOR_STOCK",
              productStockStatus: allocated >= requested ? "IN_STOCK" : "OUT_OF_STOCK",
              courierName: courierName || null,
              trackId: null,
              // Without this, entryDate stays NULL — a date-range filter (Op.gte/Op.lte) never
              // matches a NULL column, so this row would silently never appear under any date
              // filter no matter what date is picked.
              entryDate: dayjs().format("YYYY-MM-DD"),
              direction: "OUT",
              userId,
              saleId: sale.id,
              saleItemId: saleItem.id,
              shipmentGroupId,
              shipmentType: "SHIP_COMPLETE",
              note: trimmedItemNotes,
            },
            { transaction: t }
          )
        : null;

      createdLines.push({ saleItem, product, courier });
    }

    // Marks the shipment group ready for the Courier Worker if every line was fully allocated.
    // Stock is only reserved here — it's deducted when the courier goes Out for Delivery / Done.
    await inventoryService.tryFulfillReadyGroup(shipmentGroupId, { userId, transaction: t });

    // Carry the sale's courier charge onto its Outgoing Courier record (one row only).
    await syncSaleCourierCharge(sale.id, { transaction: t });

    // SOFTWARE lines never ship, so they're fulfilled directly. A physical line without a courier
    // (only a sale auto-created from a Lead — createCourierEntry false) keeps its reservation; its
    // courier entry is created on the sale's first save in Sells (see ensureCourierEntriesForSale).
    for (const { saleItem, product, courier } of createdLines) {
      if (!courier && !shipsViaCourier(product) && saleItem.allocatedQuantity > 0) {
        await inventoryService.fulfillStock(
          { productId: saleItem.productId, saleItemId: saleItem.id, quantity: saleItem.allocatedQuantity, userId },
          { transaction: t }
        );
      }
    }

    const itemsResult = [];
    for (const { saleItem, product, courier } of createdLines) {
      await saleItem.reload({ transaction: t });
      itemsResult.push({ ...saleItem.toJSON(), productName: product.name, productType: product.productType, courierId: courier ? courier.id : null });
    }

    await inventoryService.recomputeSaleFulfillmentStatus(sale.id, { transaction: t });
    await sale.reload({ transaction: t });

    // Customer account ledger: a SALE debit for the full order total (selling amount + courier
    // charge — the customer owes both), plus a PAYMENT credit
    // for whatever was collected up front — only when the sale resolved to a real Customer (no
    // phone number given means no Customer row, and the ledger is customer-scoped). See
    // customerLedger.service.js — the single place the running balance is computed everywhere.
    // A sale paid in full up front owes nothing, so it gets no ledger rows at all (Account →
    // Debited only tracks real receivables); customerLedgerService.syncSaleLedger back-fills them
    // if a later edit/refund leaves an outstanding amount.
    const upfrontCollected = paymentRows.reduce((sum, row) => sum + (parseFloat(row.amount) || 0), 0);
    if (finalCustomerId && orderTotal - upfrontCollected > 0.005) {
      await customerLedgerService.recordSaleDebit({ customerId: finalCustomerId, saleId: sale.id, amount: orderTotal, userId }, { transaction: t });
      // One ledger PAYMENT entry per payment method — mirrors the itemized Payment rows above so
      // a split payment (e.g. part Cash, part UPI) shows up as two distinct ledger lines instead
      // of one entry with a misleading single method.
      for (let i = 0; i < paymentRows.length; i++) {
        const row = paymentRows[i];
        await customerLedgerService.recordPayment(
          {
            customerId: finalCustomerId,
            saleId: sale.id,
            paymentId: createdPayments[i].id,
            amount: row.amount,
            paymentMethod: row.method || null,
            bankPayments: row.bankAccountId ? [{ bankAccountId: row.bankAccountId, amount: row.amount }] : [],
            userId,
          },
          { transaction: t }
        );
      }
    }

    // Every Sale automatically creates exactly one Account → Income entry, in the same
    // transaction as the sale itself (see incomeSync.service.js#createIncomeForSale) — unless
    // the caller opted out (e.g. a Lead auto-creating its placeholder Sale with nothing to book
    // yet). The entry is created later instead, the first time real amounts are saved — see
    // incomeSync.service.js#syncIncomeForSaleUpdate.
    const incomeEntryDate = createAccountEntry ? await createIncomeForSale(sale, { transaction: t, userId }) : null;

    await t.commit();

    // Feed the Account daily balance rollup (runs its own transaction — see
    // dailyBalance.service.js). Kept out of the transaction above so the shared per-day
    // balance row isn't locked for the whole order-creation transaction.
    if (incomeEntryDate) await recalculateDay(incomeEntryDate);

    const creatorName = "Sells Member";
    const dateFormatted = dayjs().format("DD-MM-YYYY");
    const productSummary = itemsResult.map((i) => `${i.productName} × ${i.quantity}`).join(", ");

    await notify([
      {
        recipientModule: "admin",
        type: "NEW_SALE",
        title: "New Sells Entry",
        message: `Customer: ${customerName}\nAmount: ₹${selling.toFixed(2)}\nCreated by: ${creatorName}\nDate: ${dateFormatted}`,
        referenceType: "sale",
        referenceId: sale.id,
        event: "new_sale",
        payload: { sale: { id: sale.id, invoiceNumber, customerName, sellingAmount: selling, createdBy: userId, creatorName } },
      },
      {
        recipientModule: "account",
        type: "NEW_SALE",
        title: "New Sells Entry",
        message: `Customer: ${customerName}\nAmount: ₹${selling.toFixed(2)}\nCreated by: ${creatorName}\nDate: ${dateFormatted}`,
        referenceType: "sale",
        referenceId: sale.id,
        event: "new_sale",
        payload: { sale: { id: sale.id, invoiceNumber, customerName, sellingAmount: selling, collectedAmount: collected, pendingAmount: pending } },
      },
      // Nothing for the couriers module to act on when no Courier record was created for this sale
      // (a Lead's placeholder sale, or every line was SOFTWARE).
      ...(createdLines.some((l) => l.courier)
        ? [
            {
              recipientModule: "couriers",
              type: "NEW_SALE",
              title: "New Sales Entry",
              message: `Customer: ${customerName}\nCity: ${city || "—"}\nProducts: ${productSummary}\nAmount: ₹${selling.toFixed(2)}\nPayment: ${saleHeaderPaymentMethod || "—"}`,
              referenceType: "sale",
              referenceId: sale.id,
              event: "new_sale",
              payload: { sale: { id: sale.id, invoiceNumber, customerName, city } },
            },
          ]
        : []),
    ].filter((n) => createAccountEntry || n.recipientModule !== "account"));

    return { ...sale.toJSON(), items: itemsResult };
  } catch (err) {
    if (!t.finished) await t.rollback();
    throw err;
  }
};

// Records one or more payments/deposits against an existing sale in a single transaction — e.g.
// the remaining ₹2,000 on a partially-paid order collected as ₹1,000 Cash + ₹1,000 UPI at once.
// Never touches stock or fulfillment — payment and fulfillment are fully independent state
// machines. A row with a negative amount corrects an earlier over-collection (see
// normalizePayments' `allowNegative`) rather than recording a new payment.
const recordPayments = async ({ saleId, payments, userId }) => {
  const t = await sequelize.transaction();
  try {
    const sale = await Sale.findByPk(saleId, { transaction: t, lock: true });
    if (!sale) {
      const err = new Error("Sale not found");
      err.statusCode = 404;
      throw err;
    }

    const rows = await applyPaymentsToSale(sale, payments, { userId }, { transaction: t });
    if (rows.length === 0) {
      const err = new Error("At least one valid payment entry is required");
      err.statusCode = 400;
      throw err;
    }

    await sale.save({ transaction: t });
    await t.commit();

    const totalReceived = rows.filter((row) => row.amount > 0).reduce((sum, row) => sum + row.amount, 0);
    if (totalReceived > 0) {
      const methodsSummary = rows
        .filter((row) => row.amount > 0)
        .map((row) => `${row.method}: ₹${row.amount.toFixed(2)}`)
        .join(", ");
      await notify([
        {
          recipientModule: "account",
          type: "PAYMENT_RECEIVED",
          title: "Payment Received",
          message: `Invoice ${sale.invoiceNumber}: ₹${totalReceived.toFixed(2)} received (${methodsSummary})`,
          referenceType: "sale",
          referenceId: sale.id,
          event: "payment_received",
          payload: { sale: { id: sale.id, invoiceNumber: sale.invoiceNumber, collectedAmount: sale.collectedAmount, pendingAmount: sale.pendingAmount, paymentStatus: sale.paymentStatus } },
        },
        {
          recipientModule: "admin",
          type: "PAYMENT_RECEIVED",
          title: "Payment Received",
          message: `Invoice ${sale.invoiceNumber}: ₹${totalReceived.toFixed(2)} received (${methodsSummary})`,
          referenceType: "sale",
          referenceId: sale.id,
          event: "payment_received",
          payload: { sale: { id: sale.id, invoiceNumber: sale.invoiceNumber } },
        },
      ]);
    }

    return sale;
  } catch (err) {
    if (!t.finished) await t.rollback();
    throw err;
  }
};

// Single-entry convenience wrapper around recordPayments, kept for the simple "record one
// payment" call shape used by sells.controller.js#recordPayment.
const recordPayment = ({ saleId, amount, method, bankAccountId, transactionRef, userId, notes }) =>
  recordPayments({ saleId, payments: [{ amount, method, bankAccountId, transactionRef, notes }], userId });

// Stock freed by a cancellation, return or quantity decrease goes to the oldest waiting orders
// first, the same as Receive Stock — otherwise it shows as available while customers wait for it.
// Runs after the caller's commit, one product per transaction: the sweep locks Product before
// SaleItems, and running it inside a transaction that already holds SaleItem locks could deadlock
// with a concurrent Receive Stock. If it fails, the stock stays free until the next receipt
// sweeps it, so no counts are lost.
const sweepBackordersAfterCommit = async (productIds) => {
  const ids = [...new Set((productIds || []).map(Number).filter(Boolean))];
  if (ids.length === 0) return;
  // Never throws: the caller's change is already committed and must still be reported as done.
  try {
    const products = await Product.findAll({ where: { id: ids }, attributes: ["id", "productType", "isMasterProduct"] });
    for (const product of products) {
      const tracked = inventoryService.STOCK_TRACKED_TYPES.includes(product.productType) || product.productType === "SERIALIZED";
      if (!tracked || inventoryService.isNonInventoryProduct(product)) continue;
      try {
        await inventoryService.allocateBackorders(product.id);
      } catch (err) {
        console.error(`Backorder sweep failed for product #${product.id}:`, err);
      }
    }
  } catch (err) {
    console.error("Backorder sweep failed:", err);
  }
};

// Core return/write-off mechanics for a quantity of a line item that was already shipped.
// Shared by the standalone `returnItem` action and `cancelOrder`'s handling of the
// already-fulfilled portion of a cancelled sale. `defective` writes the units off instead of
// restocking them — use it when the returned goods aren't resellable.
const applyReturn = async ({ item, quantity, userId, reason, defective, serialNumbers }, { transaction: t }) => {
  const product = await Product.findByPk(item.productId, { transaction: t });

  if (product.productType === "SOFTWARE" || inventoryService.isNonInventoryProduct(product)) {
    // No physical/serial unit was ever consumed for a software or non-inventory (Other / Quick
    // Add) line — nothing to restock or write off. Just fall through to the shared returnedQuantity bookkeeping below.
  } else if (inventoryService.STOCK_TRACKED_TYPES.includes(product.productType)) {
    if (!defective) {
      const stock = await Stock.findOne({ where: { productId: item.productId }, transaction: t, lock: true });
      if (stock) {
        stock.quantity += quantity;
        await stock.save({ transaction: t });
      }
    }
    await StockMovement.create(
      {
        productId: item.productId,
        type: defective ? "DAMAGE" : "RETURN",
        quantity: defective ? 0 : quantity,
        reservedDelta: 0,
        referenceType: "saleItem",
        referenceId: item.id,
        createdBy: userId,
        notes:
          reason ||
          (defective
            ? `${quantity} defective unit(s) written off for order item #${item.id}`
            : `Returned ${quantity} unit(s) for order item #${item.id}`),
      },
      { transaction: t }
    );
  } else {
    let units;
    if (serialNumbers && serialNumbers.length) {
      units = await SerialUnit.findAll({
        where: { productId: item.productId, saleItemId: item.id, status: "SOLD", serialNumber: { [Op.in]: serialNumbers } },
        transaction: t,
        lock: true,
      });
    } else {
      units = await SerialUnit.findAll({
        where: { productId: item.productId, saleItemId: item.id, status: "SOLD" },
        order: [["id", "ASC"]],
        limit: quantity,
        transaction: t,
        lock: true,
      });
    }
    // Without explicit serials, a line short of units on record (serials are optional and can be
    // manually unassigned) returns whatever units it holds.
    if (serialNumbers && serialNumbers.length && units.length < quantity) {
      const err = new Error("Not enough sold serial units matched for this return");
      err.statusCode = 400;
      throw err;
    }
    for (const unit of units) {
      // Non-defective: RETURNED, pending inspection (restocked later via updateSerialStatus).
      // Defective: DAMAGED directly — already known unsellable, no inspection step needed.
      unit.status = defective ? "DAMAGED" : "RETURNED";
      unit.returnedAt = new Date();
      await unit.save({ transaction: t });
    }
    await StockMovement.create(
      {
        productId: item.productId,
        type: defective ? "DAMAGE" : "RETURN",
        quantity: 0,
        reservedDelta: 0,
        referenceType: "saleItem",
        referenceId: item.id,
        createdBy: userId,
        notes:
          reason ||
          (defective
            ? `${units.length} defective serial unit(s) written off for order item #${item.id}`
            : `${units.length} serial unit(s) returned for order item #${item.id}, pending inspection`),
      },
      { transaction: t }
    );
  }

  item.returnedQuantity += quantity;
  await item.save({ transaction: t });
  await inventoryService.refreshSerialReview([item.id], { transaction: t });
};

// ---------------------------------------------------------------------------------------------
// Sale cancellation
// ---------------------------------------------------------------------------------------------

// No external courier API is integrated — every courier record is managed in-app only. If one is
// added later, call its cancel endpoint AFTER cancelOrder's transaction commits and report
// SUCCESS/FAILED here; the DB cancel must never be rolled back because of it.
const EXTERNAL_COURIER_CANCEL_STATUS = "NOT_APPLICABLE";

const round2 = (value) => Math.round((parseFloat(value) || 0) * 100) / 100;

// Money the customer has actually paid and not yet been refunded for this sale. Refunds are
// tracked only on Sale.refundedAmount (see returnItem), never as Payment rows.
const getNetPaidAmount = async (sale, { transaction } = {}) => {
  const collected = (await Payment.sum("amount", { where: { saleId: sale.id }, transaction })) || 0;
  return round2(Math.max(0, collected - (parseFloat(sale.refundedAmount) || 0)));
};

const isPhysicalProduct = (product) =>
  !!product && product.productType !== "SOFTWARE" && !inventoryService.isNonInventoryProduct(product);

// Lines of a sale grouped by product, ignoring lines that were already cancelled individually
// (their stock was handled by cancelOrderItem at the time).
const groupActiveLinesByProduct = (items) => {
  const groups = new Map();
  for (const item of items) {
    if (item.fulfillmentStatus === "CANCELLED") continue;
    if (!groups.has(item.productId)) groups.set(item.productId, []);
    groups.get(item.productId).push(item);
  }
  return groups;
};

const sumLines = (lines) =>
  lines.reduce(
    (acc, line) => {
      acc.allocated += line.allocatedQuantity || 0;
      acc.netFulfilled += Math.max(0, (line.fulfilledQuantity || 0) - (line.returnedQuantity || 0));
      return acc;
    },
    { allocated: 0, netFulfilled: 0 }
  );

// Read-only impact summary shown in the Cancel Sale modal before the user confirms. Uses the same
// rules as cancelOrder below, so the numbers shown are the numbers applied.
const getCancelPreview = async ({ saleId }) => {
  const sale = await Sale.findByPk(saleId);
  if (!sale) {
    const err = new Error("Sale not found");
    err.statusCode = 404;
    throw err;
  }

  const items = await SaleItem.findAll({ where: { saleId: sale.id } });
  const groups = groupActiveLinesByProduct(items);
  const products = groups.size ? await Product.findAll({ where: { id: { [Op.in]: [...groups.keys()] } } }) : [];
  const productById = new Map(products.map((p) => [p.id, p]));

  let restockUnits = 0;
  let releaseUnits = 0;
  let writeOffUnits = 0;
  let skippedProducts = 0;
  for (const [productId, lines] of groups) {
    const product = productById.get(productId);
    if (!product) {
      skippedProducts += 1;
      continue;
    }
    if (!isPhysicalProduct(product)) continue;
    const { allocated, netFulfilled } = sumLines(lines);
    // Undispatched (reserved) units are released by either option — they never left the office.
    releaseUnits += allocated;
    // Restock: dispatched units come back too — every unit is available again.
    restockUnits += allocated + netFulfilled;
    // Without restock: dispatched units are not returned to stock.
    writeOffUnits += netFulfilled;
  }

  const courierCount = await Courier.count({ where: { saleId: sale.id } });
  const salePayments = await Payment.findAll({ where: { saleId: sale.id, separateEntry: true }, attributes: ["id"] });
  const saleIncome = await AccountEntry.unscoped().findAll({
    where: {
      entryType: "INCOME",
      [Op.or]: [
        { referenceType: "sale", referenceId: sale.id },
        { referenceType: SALE_PAYMENT_REFERENCE, referenceId: { [Op.in]: salePayments.map((p) => p.id) } },
      ],
    },
    attributes: ["amount"],
  });
  const saleDebit = await CustomerLedgerEntry.findOne({ where: { saleId: sale.id, type: "SALE" }, attributes: ["amount"] });
  const paidAmount = await getNetPaidAmount(sale);

  return {
    saleId: sale.id,
    status: sale.status,
    courierCount,
    incomeAmount: round2(saleIncome.reduce((sum, e) => sum + (parseFloat(e.amount) || 0), 0)),
    receivableAmount: round2(saleDebit ? Math.abs(parseFloat(saleDebit.amount) || 0) : 0),
    paidAmount,
    hasCustomer: !!sale.customerId,
    restockUnits,
    releaseUnits,
    writeOffUnits,
    skippedProducts,
  };
};

// Stock side of a cancel for one stock-tracked (NON_SERIAL / HARDWARE_ORDER_BASED) product.
// Undispatched units are still in the office (stock is only deducted at Out for Delivery / Done),
// so their reservation is always released, whichever option was chosen. Restock additionally puts
// dispatched units back on hand; without restock they stay gone.
// Uses increment (an atomic UPDATE ... SET quantity = quantity + n) on the row-locked Stock row.
const cancelStockTrackedProduct = async ({ product, lines, restock, sale, userId, note }, { transaction: t }) => {
  const { allocated, netFulfilled } = sumLines(lines);
  const [stock] = await Stock.findOrCreate({
    where: { productId: product.id },
    defaults: { productId: product.id, quantity: 0, reserved: 0 },
    transaction: t,
    lock: t.LOCK.UPDATE,
  });

  const reservedDelta = -Math.min(allocated, stock.reserved);
  const quantityDelta = restock ? netFulfilled : 0;
  const before = { quantity: stock.quantity, reserved: stock.reserved };
  const after = { quantity: before.quantity + quantityDelta, reserved: before.reserved + reservedDelta };
  const type = restock ? "SALE_CANCEL_RESTOCK" : "SALE_CANCEL_WRITEOFF";

  if (quantityDelta !== 0 || reservedDelta !== 0) {
    await stock.increment({ quantity: quantityDelta, reserved: reservedDelta }, { transaction: t });
    await StockMovement.create(
      {
        productId: product.id,
        type,
        quantity: quantityDelta,
        reservedDelta,
        quantityBefore: before.quantity,
        quantityAfter: after.quantity,
        referenceType: "sale",
        referenceId: sale.id,
        createdBy: userId,
        notes: note,
      },
      { transaction: t }
    );
  }

  return {
    productId: product.id,
    name: product.name,
    productType: product.productType,
    type,
    before: before.quantity,
    after: after.quantity,
    reservedBefore: before.reserved,
    reservedAfter: after.reserved,
    restockedQty: restock ? netFulfilled : 0,
    releasedQty: -reservedDelta,
    // Dispatched units not coming back (no restock) — they already left on-hand stock at dispatch.
    writtenOffQty: restock ? 0 : netFulfilled,
  };
};

// Stock side of a cancel for one SERIALIZED product. Units the Courier Worker picked but that
// were never dispatched (RESERVED) are still in the office, so they always go back to AVAILABLE
// and lose their sale link, whichever option was chosen. Dispatched units (SOLD): restock puts them
// back to AVAILABLE, no-restock writes them off as DAMAGED (keeping saleItemId for lineage).
// A line's count-only claim with no serial picked yet simply lapses once the
// line is CANCELLED (see inventory.service.js#getUnassignedSerialLines).
const cancelSerializedProduct = async ({ product, lines, restock, sale, userId, note }, { transaction: t }) => {
  const { allocated, netFulfilled } = sumLines(lines);
  const saleItemIds = lines.map((l) => l.id);
  const availableBefore = await SerialUnit.count({ where: { productId: product.id, status: "AVAILABLE" }, transaction: t });

  // Every unit on the sale, reserved (picked, not dispatched) or sold (dispatched).
  const units = await SerialUnit.findAll({
    where: { saleItemId: { [Op.in]: saleItemIds }, status: { [Op.in]: ["RESERVED", "SOLD"] } },
    order: [["id", "ASC"]],
    transaction: t,
    lock: t.LOCK.UPDATE,
  });
  const unitIds = units.map((u) => u.id);
  const type = restock ? "SALE_CANCEL_RESTOCK" : "SALE_CANCEL_WRITEOFF";
  // Captured before the update below clears it, for the cancellation log.
  const unitSnapshot = units.map((u) => ({
    id: u.id,
    serialNumber: u.serialNumber,
    status: u.status,
    saleItemId: u.saleItemId,
    autoPicked: !!u.autoPicked,
    autoPickedAt: u.autoPickedAt,
    autoPickedBy: u.autoPickedBy,
    confirmedBy: u.confirmedBy,
    confirmedAt: u.confirmedAt,
  }));

  // Back on the shelf: every undispatched unit, plus dispatched ones when restocking.
  const backToStock = units.filter((u) => restock || u.status === "RESERVED");
  const writtenOff = units.filter((u) => !restock && u.status === "SOLD");

  if (unitIds.length) {
    if (backToStock.length) {
      await SerialUnit.update(
        { status: "AVAILABLE", saleItemId: null, soldAt: null, returnedAt: null, ...inventoryService.CLEAR_PICK_FIELDS },
        { where: { id: { [Op.in]: backToStock.map((u) => u.id) } }, transaction: t }
      );
    }
    if (writtenOff.length) {
      // Keeps saleItemId for lineage, like every other write-off.
      await SerialUnit.update(
        { status: "DAMAGED", notes: note, autoPicked: false },
        { where: { id: { [Op.in]: writtenOff.map((u) => u.id) } }, transaction: t }
      );
    }
    await inventoryService.logSerialHistory(
      units.map((u) => ({
        serialId: u.id,
        productId: product.id,
        saleId: sale.id,
        saleItemId: u.saleItemId,
        action: restock ? "CANCEL_RESTOCK" : u.status === "RESERVED" ? "RELEASE" : "CANCEL_WRITEOFF",
        fromSerial: u.serialNumber,
        userId: userId || null,
      })),
      { transaction: t }
    );
  }

  const availableAfter = availableBefore + backToStock.length;
  if (unitIds.length || allocated > 0) {
    await StockMovement.create(
      {
        productId: product.id,
        type,
        quantity: 0,
        reservedDelta: -allocated,
        quantityBefore: availableBefore,
        quantityAfter: availableAfter,
        referenceType: "sale",
        referenceId: sale.id,
        createdBy: userId,
        notes: `${note}${units.length ? ` — serials: ${units.map((u) => u.serialNumber).join(", ")}` : ""}`,
      },
      { transaction: t }
    );
  }

  return {
    productId: product.id,
    name: product.name,
    productType: product.productType,
    type,
    before: availableBefore,
    after: availableAfter,
    serialNumbers: units.map((u) => u.serialNumber),
    units: unitSnapshot,
    restockedQty: backToStock.length,
    writtenOffQty: writtenOff.length,
    // Units the line claimed by count only (no serial on record) — nothing to move, the claim lapses.
    unassignedClaimReleased: Math.max(0, allocated + netFulfilled - unitIds.length),
  };
};

// Cancels a whole sale in ONE transaction: stock (restock or write-off), sale status + tracking
// fields, courier rows (soft-deleted), account entries (removed, with a refund-due credit for any
// money already paid that the customer ledger doesn't already credit), and an audit log row.
// Any failure rolls everything back, so stock, status, courier and accounts can never diverge.
// The sale row is locked FOR UPDATE and its status re-checked inside the transaction, so of two
// concurrent cancels the second waits for the first and then gets 409.
const cancelOrder = async ({ saleId, userId, reason, restock, ipAddress }) => {
  const t = await sequelize.transaction();
  const removedIncomeDates = new Set();
  try {
    const sale = await Sale.findByPk(saleId, { transaction: t, lock: t.LOCK.UPDATE });
    if (!sale) {
      const err = new Error("Sale not found");
      err.statusCode = 404;
      throw err;
    }
    if (sale.status === "CANCELLED") {
      const err = new Error("This sale is already cancelled");
      err.statusCode = 409;
      throw err;
    }

    const saleLabel = sale.invoiceNumber || `#${sale.id}`;
    const note = `Sale ${saleLabel} cancelled — ${reason}`;

    // ---- Stock --------------------------------------------------------------------------------
    const items = await SaleItem.findAll({ where: { saleId: sale.id }, order: [["id", "ASC"]], transaction: t, lock: t.LOCK.UPDATE });
    const groups = groupActiveLinesByProduct(items);
    // Products locked in ascending id order (same order every time) to avoid lock-order deadlocks.
    const products = groups.size
      ? await Product.findAll({
          where: { id: { [Op.in]: [...groups.keys()] } },
          order: [["id", "ASC"]],
          transaction: t,
          lock: t.LOCK.UPDATE,
        })
      : [];
    const productById = new Map(products.map((p) => [p.id, p]));

    const itemsSnapshot = items.map((item) => ({
      saleItemId: item.id,
      productId: item.productId,
      name: productById.get(item.productId)?.name || null,
      qty: item.quantity,
      price: round2(item.sellingPrice),
      allocatedQty: item.allocatedQuantity,
      fulfilledQty: item.fulfilledQuantity,
      returnedQty: item.returnedQuantity,
      fulfillmentStatus: item.fulfillmentStatus,
    }));

    const stockChanges = [];
    for (const productId of [...groups.keys()].sort((a, b) => a - b)) {
      const lines = groups.get(productId);
      const product = productById.get(productId);
      if (!product) {
        stockChanges.push({ productId, skipped: true, reason: "product not found" });
        continue;
      }
      if (!isPhysicalProduct(product)) {
        stockChanges.push({ productId, name: product.name, skipped: true, reason: "not stock-tracked" });
        continue;
      }
      // isActive=false products are still restocked — deactivation only hides them from the catalog.
      const handler = inventoryService.STOCK_TRACKED_TYPES.includes(product.productType)
        ? cancelStockTrackedProduct
        : cancelSerializedProduct;
      stockChanges.push(await handler({ product, lines, restock, sale, userId, note }, { transaction: t }));
    }

    for (const item of items) {
      if (item.fulfillmentStatus === "CANCELLED") continue;
      item.allocatedQuantity = 0;
      item.backorderedQuantity = 0;
      item.serialShortfall = 0;
      item.fulfillmentStatus = "CANCELLED";
      await item.save({ transaction: t });
    }

    // ---- Courier ------------------------------------------------------------------------------
    // Every courier row of the sale (including already-DONE ones) is marked CANCELLED and
    // soft-deleted, so it drops out of every courier list, count, pending view and export.
    const couriers = await Courier.findAll({ where: { saleId: sale.id }, order: [["id", "ASC"]], transaction: t, lock: t.LOCK.UPDATE });
    const courierSnapshot = couriers.map((c) => ({
      id: c.id,
      saleItemId: c.saleItemId,
      shipmentGroupId: c.shipmentGroupId,
      trackId: c.trackId,
      courierName: c.courierName,
      status: c.status,
      pending: c.pending,
      deliveryMode: c.deliveryMode,
      entryDate: c.entryDate,
      charge: c.charge,
    }));

    // ---- Accounts (snapshot first, then remove) -----------------------------------------------
    const courierIds = couriers.map((c) => c.id);
    const separatePayments = await Payment.findAll({ where: { saleId: sale.id, separateEntry: true }, attributes: ["id"], transaction: t });
    const separatePaymentIds = separatePayments.map((p) => p.id);
    const incomeEntries = await AccountEntry.unscoped().findAll({
      where: {
        [Op.or]: [
          { referenceType: "sale", referenceId: sale.id },
          // Return / Exchange money: extra collected (Income) and given back (Expense) go together.
          { referenceType: SALE_PAYMENT_REFERENCE, referenceId: { [Op.in]: separatePaymentIds } },
          ...(courierIds.length ? [{ referenceType: "courier", referenceId: { [Op.in]: courierIds }, entryType: "INCOME" }] : []),
        ],
      },
      transaction: t,
      lock: t.LOCK.UPDATE,
    });
    const saleDebit = await CustomerLedgerEntry.findOne({ where: { saleId: sale.id, type: "SALE" }, transaction: t, lock: t.LOCK.UPDATE });

    const removedEntries = [
      ...incomeEntries.map((e) => ({ source: "account_entries", ...e.get({ plain: true }) })),
      ...(saleDebit ? [{ source: "customer_ledger_entries", ...saleDebit.get({ plain: true }) }] : []),
    ];

    if (courierIds.length) {
      await Courier.update({ status: "CANCELLED", pending: false }, { where: { id: { [Op.in]: courierIds } }, transaction: t });
      await Courier.destroy({ where: { id: { [Op.in]: courierIds } }, transaction: t });
      // CANCELLED/soft-deleted couriers drop out of the monthly Courier Charge sum.
      await recalculateCourierChargeForDates(couriers.map((c) => c.entryDate), { transaction: t });
      for (const courierId of courierIds) {
        const date = await removeIncomeForCourier(courierId, { transaction: t });
        if (date) removedIncomeDates.add(date);
      }
    }

    const saleIncomeDate = await removeIncomeForSale(sale.id, { transaction: t });
    if (saleIncomeDate) removedIncomeDates.add(saleIncomeDate);
    for (const date of await removeEntriesForSalePayments(separatePaymentIds, { transaction: t })) removedIncomeDates.add(date);
    await customerLedgerService.removeSaleDebit(sale.id, { transaction: t });

    // Money already paid is never deleted. The ledger only mirrors a sale's payments when the sale
    // had an outstanding balance (see customerLedger.service.js#syncSaleLedger), so after the SALE
    // debit is gone those mirrored payments already read as customer credit. Whatever was paid but
    // is NOT mirrored (typically a sale paid in full up front) gets an explicit refund-due credit.
    const paidAmount = await getNetPaidAmount(sale, { transaction: t });
    const mirroredCredit = round2(
      (await CustomerLedgerEntry.sum("amount", { where: { saleId: sale.id, paymentId: { [Op.ne]: null } }, transaction: t })) || 0
    );
    const refundCreditAmount = round2(Math.max(0, paidAmount - mirroredCredit));

    // ---- Sale ---------------------------------------------------------------------------------
    sale.status = "CANCELLED";
    sale.fulfillmentStatus = "CANCELLED";
    sale.cancelledBy = userId;
    sale.cancelledAt = new Date();
    sale.cancelReason = reason;
    sale.restocked = restock;
    // Nothing left to review: every unit was restocked or written off above.
    sale.needsSerialReview = false;
    await sale.save({ transaction: t });

    // ---- Audit log ----------------------------------------------------------------------------
    const accountsSnapshot = {
      removedEntries,
      removedIncomeTotal: round2(incomeEntries.filter((e) => e.entryType === "INCOME").reduce((sum, e) => sum + (parseFloat(e.amount) || 0), 0)),
      removedReceivable: round2(saleDebit ? Math.abs(parseFloat(saleDebit.amount) || 0) : 0),
      paidAmount,
      mirroredCredit,
      refundCreditAmount,
      refundCreditEntryId: null,
      // A walk-in sale (no customer) has no ledger to credit — the refund due is recorded here only.
      refundDueWithoutCustomer: !sale.customerId && refundCreditAmount > 0 ? refundCreditAmount : 0,
    };

    const log = await SaleCancellationLog.create(
      {
        saleId: sale.id,
        cancelledBy: userId,
        reason,
        restocked: restock,
        itemsSnapshot,
        stockChanges,
        courierSnapshot,
        accountsSnapshot,
        externalCourierCancelStatus: EXTERNAL_COURIER_CANCEL_STATUS,
        ipAddress: ipAddress || null,
      },
      { transaction: t }
    );

    if (sale.customerId && refundCreditAmount > 0) {
      const credit = await CustomerLedgerEntry.create(
        {
          customerId: sale.customerId,
          saleId: sale.id,
          type: "ADJUSTMENT",
          amount: refundCreditAmount,
          transactionDate: dayjs().format("YYYY-MM-DD"),
          reference: `SALE-CANCEL-${log.id}`,
          note: `Refund due — sale ${saleLabel} cancelled (₹${refundCreditAmount.toFixed(2)} already paid). ${reason}`,
          createdBy: userId,
        },
        { transaction: t }
      );
      log.accountsSnapshot = { ...accountsSnapshot, refundCreditEntryId: credit.id };
      await log.save({ transaction: t });
    }

    const customerBalance = sale.customerId ? await customerLedgerService.getCustomerBalance(sale.customerId, { transaction: t }) : null;

    await t.commit();

    // Daily balance rows are recalculated outside the transaction (same as every other caller).
    for (const date of removedIncomeDates) await recalculateDay(date);
    // Restocked units go to waiting orders first — see sweepBackordersAfterCommit.
    await sweepBackordersAfterCommit(items.map((i) => i.productId));

    return { sale, log, customerBalance };
  } catch (err) {
    if (!t.finished) await t.rollback();
    throw err;
  }
};


// Takes a dispatched line off its sale (removed, or swapped for another product). The goods are with
// the courier or the customer, so on-hand stock and serials do NOT change here: the line becomes
// CANCELLED with returnPendingQuantity units to come back, and receiveReturnedItem puts them into
// stock once they're physically in the office. Its courier row is kept as history (with a note).
// The caller adjusts the sale's money. Runs inside the caller's transaction.
const closeDispatchedLine = async (item, { userId, reason, entryType, exchangeGroupId = null, transaction: t }) => {
  const product = await Product.findByPk(item.productId, { transaction: t });
  const out = (item.fulfilledQuantity || 0) - (item.returnedQuantity || 0);

  if (isPhysicalProduct(product) && product.productType === "SERIALIZED") {
    // Every unit that's out must be known, or the wrong unit could be put back into stock later.
    const units = await SerialUnit.findAll({ where: { saleItemId: item.id, status: "SOLD" }, transaction: t, lock: true });
    if (units.length < out || units.some((u) => u.autoPicked)) {
      const err = new Error(`${product.name}: confirm or fill its serial numbers in the sale's Serial numbers section first, then remove or swap it.`);
      err.statusCode = 409;
      throw err;
    }
  }

  // Units of the line that never left (partly dispatched line) go straight back.
  if (item.allocatedQuantity > 0) {
    await inventoryService.releaseReservation(
      { productId: item.productId, saleItemId: item.id, quantity: item.allocatedQuantity, userId, reason, clearSerials: true },
      { transaction: t }
    );
  }

  item.allocatedQuantity = 0;
  item.backorderedQuantity = 0;
  item.fulfillmentStatus = "CANCELLED";
  item.returnPendingQuantity = Math.max(0, out);
  item.removedAt = new Date();
  item.removedBy = userId || null;
  item.exchangeGroupId = exchangeGroupId;
  await item.save({ transaction: t });
  await inventoryService.refreshSerialReview([item.id], { transaction: t });

  const couriers = await Courier.findAll({ where: { saleItemId: item.id, status: { [Op.ne]: "CANCELLED" } }, transaction: t, lock: true });
  for (const courier of couriers) {
    courier.note = [courier.note, `${reason} (${dayjs().format("DD/MM/YYYY")}) — product to come back`].filter(Boolean).join("\n");
    courier.entryType = entryType;
    await courier.save({ transaction: t });
  }
};

// Part of a dispatched line comes back (2 of 5): moves those units — with their serials and a copy of
// the line's courier row — onto a line of their own, which is then returned / exchanged like any full
// line. The rest stays on the original line. Returns the line to take back: `item` itself for the full
// quantity.
const splitLineForReturn = async (item, { quantity, serialUnitIds, transaction: t }) => {
  const fail = (message, statusCode = 400) => {
    throw Object.assign(new Error(message), { statusCode });
  };
  const count = Number(quantity);
  if (!Number.isInteger(count) || count < 1) fail("Return quantity must be a whole number, at least 1");
  if (count > item.quantity) fail(`Only ${item.quantity} unit(s) are on this sale`);
  if (count === item.quantity) return item;
  const out = (item.fulfilledQuantity || 0) - (item.returnedQuantity || 0);
  if (count > out) fail(`Only ${out} unit(s) can come back`);

  const product = await Product.findByPk(item.productId, { transaction: t });
  let units = [];
  if (isPhysicalProduct(product) && product.productType === "SERIALIZED") {
    const ids = [...new Set((Array.isArray(serialUnitIds) ? serialUnitIds : []).map(Number).filter(Boolean))];
    if (ids.length !== count) fail(`Select the ${count} serial number(s) coming back`);
    units = await SerialUnit.findAll({ where: { id: ids, saleItemId: item.id, status: "SOLD" }, order: [["id", "ASC"]], transaction: t, lock: true });
    if (units.length !== count) fail("One of the selected serial numbers is no longer out on this sale. Refresh and try again.", 409);
  }

  const part = await SaleItem.create(
    {
      saleId: item.saleId,
      productId: item.productId,
      quantity: count,
      sellingPrice: item.sellingPrice,
      notes: item.notes,
      fulfilledQuantity: count,
      fulfillmentStatus: "FULFILLED",
    },
    { transaction: t }
  );
  for (const unit of units) {
    unit.saleItemId = part.id;
    await unit.save({ transaction: t });
  }
  item.quantity -= count;
  item.fulfilledQuantity -= count;
  item.fulfillmentStatus = inventoryService.computeItemFulfillmentStatus(item);
  await item.save({ transaction: t });
  await inventoryService.refreshSerialReview([item.id], { transaction: t });

  const courier = await Courier.findOne({
    where: { saleItemId: item.id, status: DISPATCHED_COURIER_STATUSES },
    order: [["id", "ASC"]],
    transaction: t,
    lock: true,
  });
  if (courier) {
    const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, ...row } = courier.get({ plain: true });
    // The parcel's charge stays on the original row, so it isn't counted twice.
    await Courier.create({ ...row, saleItemId: part.id, quantity: count, charge: null }, { transaction: t });
    courier.quantity = item.quantity;
    await courier.save({ transaction: t });
  }
  return part;
};

// Tells the courier team a dispatched product was taken off a sale (and what to send instead).
const productList = (products) => products.map((p) => `${p.name} × ${p.quantity}`).join(", ");
const notifyDispatchedLineChanged = (sale, { returned, sent = [] }) =>
  notify([
    {
      recipientModule: "couriers",
      type: "NEW_SALE",
      title: sent.length > 0 ? "Exchange to Send" : "Return Coming Back",
      message:
        `Invoice ${sale.invoiceNumber} — ${sale.customerName}\n` +
        `Coming back: ${productList(returned)}` +
        (sent.length > 0 ? `\nSend instead: ${productList(sent)}` : ""),
      referenceType: "sale",
      referenceId: sale.id,
      event: "new_sale",
      payload: { sale: { id: sale.id, invoiceNumber: sale.invoiceNumber, customerName: sale.customerName, city: sale.city } },
    },
  ]);

// The lines of a sale removed/swapped after dispatch whose goods haven't been received back yet.
const getPendingReturns = async (saleId) => {
  const lines = await SaleItem.findAll({
    where: { saleId, returnPendingQuantity: { [Op.gt]: 0 } },
    include: [
      { model: Product, attributes: ["id", "name", "productType", "isMasterProduct"] },
      { model: SerialUnit, attributes: ["id", "serialNumber", "status"] },
    ],
    order: [["id", "ASC"]],
  });
  if (lines.length === 0) return [];
  const replacements = await SaleItem.findAll({
    where: { saleId, replacesSaleItemId: lines.map((l) => l.exchangeGroupId || l.id) },
    include: [{ model: Product, attributes: ["name"] }],
  });
  const users = await User.findAll({ where: { id: lines.map((l) => l.removedBy).filter(Boolean) }, attributes: ["id", "name"], paranoid: false });
  return lines.map((line) => {
    const sent = replacements.filter((r) => r.replacesSaleItemId === (line.exchangeGroupId || line.id));
    return {
      saleItemId: line.id,
      productName: line.Product?.name || `Product #${line.productId}`,
      pendingQuantity: line.returnPendingQuantity,
      isSerialized: isPhysicalProduct(line.Product) && line.Product.productType === "SERIALIZED",
      serialUnits: (line.SerialUnits || []).filter((u) => u.status === "SOLD").map((u) => ({ id: u.id, serialNumber: u.serialNumber })),
      removedAt: line.removedAt,
      removedBy: users.find((u) => u.id === line.removedBy)?.name || null,
      replacedBy: sent.map((r) => ({ productName: r.Product?.name || null, quantity: r.quantity })),
    };
  });
};

// "Mark as received": units of a removed/swapped line are physically back in the office. Good units
// go into stock (serials back to AVAILABLE); damaged ones are written off. Can be done in parts;
// once nothing is pending, the line's courier row — if still Out for Delivery — is closed as Done.
// SERIALIZED lines name the exact units that came back (serialUnitIds); others give a quantity.
const receiveReturnedItem = async ({ saleId, saleItemId, quantity, serialUnitIds, damaged, userId }) => {
  const fail = (message, statusCode = 400) => {
    throw Object.assign(new Error(message), { statusCode });
  };
  const t = await sequelize.transaction();
  try {
    const item = await SaleItem.findOne({ where: { id: saleItemId, saleId }, transaction: t, lock: true });
    if (!item) fail("Order item not found", 404);
    if (item.returnPendingQuantity <= 0) fail("Nothing is waiting to be received for this product", 409);
    const product = await Product.findByPk(item.productId, { transaction: t });
    const reason = damaged ? "Received back damaged" : "Received back";
    let received;

    if (isPhysicalProduct(product) && product.productType === "SERIALIZED") {
      const ids = [...new Set((Array.isArray(serialUnitIds) ? serialUnitIds : []).map(Number).filter(Boolean))];
      if (ids.length === 0) fail("Select the serial number(s) that came back");
      if (ids.length > item.returnPendingQuantity) fail(`Only ${item.returnPendingQuantity} unit(s) are waiting to come back`);
      const units = await SerialUnit.findAll({
        where: { id: ids, saleItemId: item.id, status: "SOLD" },
        order: [["id", "ASC"]],
        transaction: t,
        lock: true,
      });
      if (units.length !== ids.length) fail("One of the selected serial numbers is no longer out on this sale. Refresh and try again.", 409);
      for (const unit of units) {
        unit.returnedAt = new Date();
        if (damaged) unit.status = "DAMAGED"; // keeps saleItemId for lineage, like every write-off
        else Object.assign(unit, { status: "AVAILABLE", saleItemId: null, soldAt: null }, inventoryService.CLEAR_PICK_FIELDS);
        await unit.save({ transaction: t });
      }
      received = units.length;
      await inventoryService.logSerialHistory(
        units.map((u) => ({
          serialId: u.id,
          productId: item.productId,
          saleId: item.saleId,
          saleItemId: item.id,
          action: damaged ? "RETURN_DAMAGED" : "RETURN_RECEIVED",
          fromSerial: u.serialNumber,
          userId: userId || null,
        })),
        { transaction: t }
      );
      await StockMovement.create(
        {
          productId: item.productId,
          type: damaged ? "DAMAGE" : "RETURN",
          quantity: 0,
          reservedDelta: 0,
          referenceType: "saleItem",
          referenceId: item.id,
          createdBy: userId,
          notes: `${reason}: ${units.map((u) => u.serialNumber).join(", ")} (order item #${item.id})`,
        },
        { transaction: t }
      );
      item.returnedQuantity += received;
    } else {
      received = quantity === undefined ? item.returnPendingQuantity : Number(quantity);
      if (!Number.isInteger(received) || received < 1) fail("quantity must be a positive whole number");
      if (received > item.returnPendingQuantity) fail(`Only ${item.returnPendingQuantity} unit(s) are waiting to come back`);
      await applyReturn(
        { item, quantity: received, userId, reason: `${reason}: ${received} unit(s) (order item #${item.id})`, defective: !!damaged },
        { transaction: t }
      );
    }

    item.returnPendingQuantity -= received;
    await item.save({ transaction: t });

    if (item.returnPendingQuantity === 0) {
      await Courier.update(
        { status: "DONE", pending: false, completedDate: getTodayIST() },
        { where: { saleItemId: item.id, status: "OUT_FOR_DELIVERY" }, transaction: t }
      );
    }

    await t.commit();
    if (!damaged) await sweepBackordersAfterCommit([item.productId]);
    return { saleItemId: item.id, received, returnPendingQuantity: item.returnPendingQuantity };
  } catch (err) {
    if (!t.finished) await t.rollback();
    throw err;
  }
};

// Removes one line from a sale (the "Remove" button in Sells → Edit). Before dispatch: releases its
// reservation, frees any serials the Courier Worker picked (back to AVAILABLE) and cancels its courier
// row. After dispatch: see closeDispatchedLine. Either way the line's value comes off the sale total +
// customer ledger + Income entry. The sale's last line is refused (cancel the sale instead).
const cancelOrderItem = async ({ saleId, saleItemId, userId, reason, defective, canReturnExchange = false }) => {
  const t = await sequelize.transaction();
  let incomeEntryDate = null;
  try {
    const sale = await Sale.findByPk(saleId, { transaction: t, lock: true });
    if (!sale) {
      const err = new Error("Sale not found");
      err.statusCode = 404;
      throw err;
    }
    if (sale.status === "CANCELLED") {
      const err = new Error("This sale is already cancelled");
      err.statusCode = 409;
      throw err;
    }
    const item = await SaleItem.findOne({ where: { id: saleItemId, saleId }, transaction: t, lock: true });
    if (!item) {
      const err = new Error("Order item not found");
      err.statusCode = 404;
      throw err;
    }
    if (item.fulfillmentStatus === "CANCELLED") {
      await t.rollback();
      return item;
    }
    const dispatched = await checkLineDispatched(item, { transaction: t });
    if (dispatched) assertCanReturnExchange(canReturnExchange);
    const otherActiveLines = await SaleItem.count({
      where: { saleId, id: { [Op.ne]: item.id }, fulfillmentStatus: { [Op.ne]: "CANCELLED" } },
      transaction: t,
    });
    // A product already sent out can be returned even when it's the only one: the sale stays, at ₹0
    // plus its courier charge.
    if (otherActiveLines === 0 && !dispatched) {
      const err = new Error("This is the sale's only product. Use Cancel Sale instead.");
      err.statusCode = 409;
      throw err;
    }
    // Nothing left on the sale: nothing is owed for products, whatever the header discount was.
    const removedValue = otherActiveLines === 0 ? parseFloat(sale.sellingAmount) || 0 : lineValue(item);

    if (dispatched) {
      const product = await Product.findByPk(item.productId, { transaction: t });
      await closeDispatchedLine(item, { userId, reason: "Returned", entryType: "RETURN", transaction: t });
      await inventoryService.recomputeSaleFulfillmentStatus(saleId, { transaction: t });
      incomeEntryDate = await applySaleLineValueChange(saleId, -removedValue, { userId, transaction: t });
      await t.commit();
      if (incomeEntryDate) await recalculateDay(incomeEntryDate);
      await notifyDispatchedLineChanged(sale, { returned: [{ name: product.name, quantity: item.returnPendingQuantity }] });
      return item;
    }

    const toRelease = item.allocatedQuantity;
    if (toRelease > 0) {
      if (defective) {
        await inventoryService.writeOffReservation(
          { productId: item.productId, saleItemId: item.id, quantity: toRelease, userId, reason: reason || "Order item cancelled — defective" },
          { transaction: t }
        );
      } else {
        await inventoryService.releaseReservation(
          { productId: item.productId, saleItemId: item.id, quantity: toRelease, userId, reason: reason || "Order item cancelled", clearSerials: true },
          { transaction: t }
        );
      }
    }

    const netFulfilled = item.fulfilledQuantity - item.returnedQuantity;
    if (netFulfilled > 0) {
      await applyReturn({ item, quantity: netFulfilled, userId, reason: reason || "Order item cancelled", defective }, { transaction: t });
    }

    item.allocatedQuantity = 0;
    item.backorderedQuantity = 0;
    item.fulfillmentStatus = "CANCELLED";
    await item.save({ transaction: t });
    await inventoryService.refreshSerialReview([item.id], { transaction: t });

    // Same courier-count fix as cancelOrder, scoped to this one line item's courier record(s).
    const itemCouriersToCancel = await Courier.findAll({
      where: { saleItemId: item.id, status: { [Op.ne]: "DONE" } },
      attributes: ["entryDate", "charge"],
      transaction: t,
    });
    await Courier.update(
      { status: "CANCELLED", pending: false },
      { where: { saleItemId: item.id, status: { [Op.ne]: "DONE" } }, transaction: t }
    );
    await recalculateCourierChargeForDates(itemCouriersToCancel.map((c) => c.entryDate), { transaction: t });
    // If the cancelled line's row was the one carrying the sale's courier charge, move the charge
    // onto a remaining active row so it isn't silently dropped from the Courier Charge total.
    if (itemCouriersToCancel.some((c) => (parseFloat(c.charge) || 0) > 0)) {
      await syncSaleCourierCharge(saleId, { transaction: t });
    }

    await inventoryService.recomputeSaleFulfillmentStatus(saleId, { transaction: t });
    incomeEntryDate = await applySaleLineValueChange(saleId, -removedValue, { userId, transaction: t });

    await t.commit();
    if (incomeEntryDate) await recalculateDay(incomeEntryDate);
    await sweepBackordersAfterCommit([item.productId]);
    return item;
  } catch (err) {
    if (!t.finished) await t.rollback();
    throw err;
  }
};

// Records a return of previously-fulfilled (shipped/delivered) quantity.
const returnItem = async ({ saleItemId, quantity, userId, reason, refundAmount, serialNumbers, defective }) => {
  const requested = parseInt(quantity);
  if (isNaN(requested) || requested <= 0) {
    const err = new Error("quantity must be a positive integer");
    err.statusCode = 400;
    throw err;
  }

  const t = await sequelize.transaction();
  try {
    const item = await SaleItem.findByPk(saleItemId, { transaction: t, lock: true });
    if (!item) {
      const err = new Error("Order item not found");
      err.statusCode = 404;
      throw err;
    }

    if (item.removedAt) {
      const err = new Error("This product was already removed from the sale. Mark it as received instead.");
      err.statusCode = 409;
      throw err;
    }
    const netFulfilled = item.fulfilledQuantity - item.returnedQuantity;
    if (requested > netFulfilled) {
      const err = new Error("Cannot return more than the net fulfilled quantity for this order line");
      err.statusCode = 400;
      throw err;
    }

    await applyReturn({ item, quantity: requested, userId, reason, defective, serialNumbers }, { transaction: t });

    const sale = await Sale.findByPk(item.saleId, { transaction: t, lock: true });
    if (refundAmount && parseFloat(refundAmount) > 0) {
      const refund = parseFloat(refundAmount);
      sale.refundedAmount = parseFloat(sale.refundedAmount) + refund;
      sale.paymentStatus = computePaymentStatus({
        sellingAmount: parseFloat(sale.sellingAmount),
        collectedAmount: parseFloat(sale.collectedAmount),
        refundedAmount: parseFloat(sale.refundedAmount),
        courierCharge: parseFloat(sale.courierCharge) || 0,
      });
      await sale.save({ transaction: t });
    }

    await t.commit();
    // Defective returns are written off; serialized returns sit in RETURNED until inspected —
    // only a restocked stock-tracked return frees units here (the sweep skips the rest).
    if (!defective) await sweepBackordersAfterCommit([item.productId]);
    return item;
  } catch (err) {
    if (!t.finished) await t.rollback();
    throw err;
  }
};

// Creates a one-off, non-master (isMasterProduct: false) HARDWARE_ORDER_BASED Product (with no
// Stock row — it's non-inventory, see inventory.service.js#isNonInventoryProduct) to back a single
// "Quick Add Product" line on a sale (see QuickAddProductModal.tsx) — reuses the
// exact same scoped-product mechanism as the pinned "Other" placeholder product. Lives here (and is
// gated only by /sells "update" permission in sells.routes.js) rather than behind POST /products'
// "create" permission, since this never touches the master product catalog and is really a
// sells-flow action, not a Products-module one — a Sales employee with sells access but no
// Products-module access must still be able to use it.
// itemType "SOFTWARE" makes a product whose sale line gets no courier entry (createsCourierEntry:
// false) and is fulfilled directly, like a catalog SOFTWARE product. "HARDWARE" (default) ships.
const QUICK_ADD_ITEM_TYPES = ["HARDWARE", "SOFTWARE"];
const quickAddProduct = async ({ name, itemType = "HARDWARE" }) => {
  const trimmedName = name ? String(name).trim() : "";
  if (!trimmedName) {
    const err = new Error("Product name is required");
    err.statusCode = 400;
    throw err;
  }
  if (!QUICK_ADD_ITEM_TYPES.includes(itemType)) {
    const err = new Error("Item type must be HARDWARE or SOFTWARE");
    err.statusCode = 400;
    throw err;
  }
  const isSoftware = itemType === "SOFTWARE";

  const t = await sequelize.transaction();
  try {
    const product = await Product.create(
      {
        name: trimmedName,
        productType: isSoftware ? "SOFTWARE" : "HARDWARE_ORDER_BASED",
        isMasterProduct: false,
        createsCourierEntry: !isSoftware,
      },
      { transaction: t }
    );
    // No Stock row: a Quick Add product isn't inventory — see inventory.service.js#isNonInventoryProduct.
    await t.commit();
    return {
      id: product.id,
      name: product.name,
      productType: product.productType,
      isMasterProduct: product.isMasterProduct,
      createsCourierEntry: product.createsCourierEntry,
    };
  } catch (err) {
    if (!t.finished) await t.rollback();
    if (err.name === "SequelizeUniqueConstraintError") {
      const dupErr = new Error("A product with this name already exists");
      dupErr.statusCode = 409;
      throw dupErr;
    }
    throw err;
  }
};

// Adds a new product line to an existing, non-cancelled Sale — lets a Sales member finish
// filling in a Sale after the fact (e.g. a Lead-originated Sale that started with just one
// placeholder line — see lead.controller.js#ensureSaleForLead). Mirrors the per-item logic in
// createOrder: reserves stock and adds a courier entry for a physical line, in the sale's
// shipment group (except on a Lead's placeholder sale before its first save — see
// ensureCourierEntriesForSale). SOFTWARE lines are fulfilled directly.
// Never assigns serial numbers — those are picked in the Courier module only.
const addOrderItem = async ({ saleId, productId, quantity, sellingPrice, notes, userId }) => {
  const t = await sequelize.transaction();
  let incomeEntryDate = null;
  try {
    const sale = await Sale.findByPk(saleId, { transaction: t, lock: true });
    if (!sale) {
      const err = new Error("Sale not found");
      err.statusCode = 404;
      throw err;
    }
    if (sale.status === "CANCELLED") {
      const err = new Error("Cannot add items to a cancelled sale");
      err.statusCode = 400;
      throw err;
    }

    const requested = parseInt(quantity);
    if (!productId || !requested || requested < 1) {
      const err = new Error("A valid productId and quantity >= 1 are required");
      err.statusCode = 400;
      throw err;
    }

    // Locked before any non-locking read — see the matching lock at the top of createOrder.
    const product = await Product.findByPk(productId, { transaction: t, lock: true });
    if (!product) {
      const err = new Error(`Product ID ${productId} not found`);
      err.statusCode = 404;
      throw err;
    }

    const trimmedItemNotes = notes ? String(notes).trim() : null;
    const saleItem = await SaleItem.create(
      {
        saleId: sale.id,
        productId,
        quantity: requested,
        sellingPrice: parseFloat(sellingPrice) || 0,
        fulfillmentStatus: "PENDING",
        allocatedQuantity: 0,
        fulfilledQuantity: 0,
        backorderedQuantity: 0,
        notes: trimmedItemNotes,
      },
      { transaction: t }
    );

    const reserveResult = await inventoryService.reserveStock(
      { productId, saleItemId: saleItem.id, quantity: requested, userId },
      { transaction: t }
    );
    saleItem.allocatedQuantity = reserveResult.allocated;
    saleItem.backorderedQuantity = reserveResult.backordered;
    saleItem.fulfillmentStatus = inventoryService.computeItemFulfillmentStatus(saleItem);
    await saleItem.save({ transaction: t });

    const activeCouriers = await Courier.findAll({
      where: { saleId: sale.id, status: { [Op.ne]: "CANCELLED" } },
      order: [["id", "ASC"]],
      transaction: t,
    });
    const existingActiveCourier = activeCouriers[0] || null;
    // The parcel this line could travel with: a row of the sale's original entry that hasn't left yet.
    const openCourier = activeCouriers.find(
      (c) => !DISPATCHED_COURIER_STATUSES.includes(c.status) && !separateEntryKey(c.shipmentGroupId)
    );

    // Every physical line gets a courier entry — the only way its stock leaves. The one exception is
    // a Lead's placeholder sale before its first save in Sells (no courier entries yet): that save
    // creates them all (see ensureCourierEntriesForSale), so the line just stays reserved here.
    const isUnsavedLeadSale = !existingActiveCourier && !!sale.leadId;
    let courier = null;
    if (shipsViaCourier(product) && !isUnsavedLeadSale) {
      // Everything else already left → this product is its own parcel (helper/courierEntry.js).
      const shipmentGroupId =
        existingActiveCourier && !openCourier
          ? separateShipmentGroupId(sale.id, saleItem.id)
          : (openCourier && openCourier.shipmentGroupId) || `SALE-${sale.id}`;
      const ready = saleItem.backorderedQuantity === 0;
      courier = await Courier.create(
        {
          customerName: sale.customerName,
          name: sale.customerName,
          address: sale.fromAddress || null,
          pincode: sale.pincode || null,
          city: sale.city || null,
          mobileNo: sale.customerNumber,
          phone: sale.customerNumber,
          productName: product.name,
          quantity: requested,
          pending: true,
          status: ready ? "PENDING" : "WAITING_FOR_STOCK",
          productStockStatus: ready ? "IN_STOCK" : "OUT_OF_STOCK",
          courierName: sale.courierName || null,
          trackId: null,
          entryDate: dayjs().format("YYYY-MM-DD"),
          direction: "OUT",
          userId,
          saleId: sale.id,
          saleItemId: saleItem.id,
          shipmentGroupId,
          shipmentType: "SHIP_COMPLETE",
          note: trimmedItemNotes,
        },
        { transaction: t }
      );
      // First courier row of the sale carries its courier charge.
      if (!existingActiveCourier) await syncSaleCourierCharge(sale.id, { transaction: t });
      if (ready) {
        await inventoryService.tryFulfillReadyGroup(shipmentGroupId, { userId, transaction: t });
      }
    } else if (!shipsViaCourier(product) && saleItem.allocatedQuantity > 0) {
      // SOFTWARE never ships — fulfilled directly.
      await inventoryService.fulfillStock(
        { productId, saleItemId: saleItem.id, quantity: saleItem.allocatedQuantity, userId },
        { transaction: t }
      );
    }

    await inventoryService.recomputeSaleFulfillmentStatus(sale.id, { transaction: t });
    await saleItem.reload({ transaction: t });
    // The new line's value goes onto the sale total, ledger debit and Income entry.
    incomeEntryDate = await applySaleLineValueChange(sale.id, lineValue(saleItem), { userId, transaction: t });

    await t.commit();
    if (incomeEntryDate) await recalculateDay(incomeEntryDate);
    return { ...saleItem.toJSON(), productName: product.name, productType: product.productType, courierId: courier ? courier.id : null };
  } catch (err) {
    if (!t.finished) await t.rollback();
    throw err;
  }
};

// Updates an existing, non-cancelled line item's price and/or quantity — the other half of
// letting a Sales member finish a Sale after the fact (see addOrderItem above). Price never
// touches stock. A quantity increase reserves the extra units (backordering whatever isn't
// available, same as a fresh order line); a decrease releases whatever's still only reserved —
// it can never drop below what's already been shipped (use the dedicated Return flow for that).
const updateOrderItem = async ({ saleId, saleItemId, quantity, sellingPrice, notes, userId }) => {
  const t = await sequelize.transaction();
  let incomeEntryDate = null;
  try {
    await Sale.findByPk(saleId, { transaction: t, lock: true });
    const item = await SaleItem.findOne({ where: { id: saleItemId, saleId }, transaction: t, lock: true });
    if (!item) {
      const err = new Error("Order item not found");
      err.statusCode = 404;
      throw err;
    }
    if (item.fulfillmentStatus === "CANCELLED") {
      const err = new Error("Cannot edit a cancelled order item");
      err.statusCode = 400;
      throw err;
    }
    // Price/notes stay editable; the quantity of a dispatched line is fixed (the product of an
    // existing line can't change at all — this endpoint takes no productId).
    // Only a real change touches stock and the courier row: re-sending the same quantity must not
    // reset an Out for Delivery courier back to Pending.
    const quantityChanged = quantity !== undefined && parseInt(quantity) !== item.quantity;
    if (quantityChanged) {
      await assertLineNotDispatched(item, { transaction: t });
    }

    // Line value before this edit (price and/or quantity) — the sale total moves by the difference.
    const oldValue = lineValue(item);
    if (sellingPrice !== undefined) {
      item.sellingPrice = parseFloat(sellingPrice) || 0;
    }
    if (notes !== undefined) {
      item.notes = notes ? String(notes).trim() : null;
    }

    let newlyAllocated = 0;
    let releasedStock = false;
    if (quantityChanged) {
      const newQuantity = parseInt(quantity);
      if (!newQuantity || newQuantity < 1) {
        const err = new Error("quantity must be at least 1");
        err.statusCode = 400;
        throw err;
      }
      if (newQuantity < item.fulfilledQuantity) {
        const err = new Error(`Cannot set quantity below the ${item.fulfilledQuantity} unit(s) already shipped — use Return instead`);
        err.statusCode = 400;
        throw err;
      }

      const delta = newQuantity - item.quantity;
      if (delta > 0) {
        const reserveResult = await inventoryService.reserveStock(
          { productId: item.productId, saleItemId: item.id, quantity: delta, userId },
          { transaction: t }
        );
        item.allocatedQuantity += reserveResult.allocated;
        item.backorderedQuantity += reserveResult.backordered;
        newlyAllocated = reserveResult.allocated;
        // No serial is picked for the extra units — they're selected in the Courier picker.
      } else if (delta < 0) {
        // Lower quantity before dispatch: drop backorder first, release the extra reservation, and
        // un-pick ALL of the line's serials so the Courier Worker picks the right units again.
        let toRelease = -delta;
        const releaseFromBackorder = Math.min(toRelease, item.backorderedQuantity);
        item.backorderedQuantity -= releaseFromBackorder;
        toRelease -= releaseFromBackorder;
        if (toRelease > 0) {
          await inventoryService.releaseReservation(
            { productId: item.productId, saleItemId: item.id, quantity: toRelease, userId, reason: "Order item quantity reduced", clearSerials: true },
            { transaction: t }
          );
          item.allocatedQuantity -= toRelease;
          releasedStock = true;
        } else {
          await inventoryService.clearPickedSerials(
            { saleItemId: item.id, userId, reason: "Order item quantity reduced" },
            { transaction: t }
          );
        }
      }
      item.quantity = newQuantity;
    }

    item.fulfillmentStatus = inventoryService.computeItemFulfillmentStatus(item);
    await item.save({ transaction: t });
    await inventoryService.refreshSerialReview([item.id], { transaction: t });

    if (quantityChanged) {
      const courier = await Courier.findOne({ where: { saleItemId: item.id, status: { [Op.ne]: "CANCELLED" } }, transaction: t });
      if (courier) {
        courier.quantity = item.quantity;
        const ready = item.backorderedQuantity === 0;
        if (courier.status !== "DONE") {
          courier.status = ready ? "PENDING" : "WAITING_FOR_STOCK";
          courier.productStockStatus = ready ? "IN_STOCK" : "OUT_OF_STOCK";
        }
        await courier.save({ transaction: t });
        if (ready && courier.shipmentGroupId) {
          await inventoryService.tryFulfillReadyGroup(courier.shipmentGroupId, { userId, transaction: t });
        }
      } else if (newlyAllocated > 0 && !shipsViaCourier(await Product.findByPk(item.productId, { transaction: t }))) {
        // SOFTWARE never ships — fulfill the extra units directly. A physical line with no courier
        // (an unsaved Lead sale) keeps the reservation until its courier entry exists.
        await inventoryService.fulfillStock(
          { productId: item.productId, saleItemId: item.id, quantity: newlyAllocated, userId },
          { transaction: t }
        );
      }
    }

    await inventoryService.recomputeSaleFulfillmentStatus(saleId, { transaction: t });
    await item.reload({ transaction: t });
    // Price or quantity changed → the sale total, ledger debit and Income entry follow.
    if (lineValue(item) !== oldValue) {
      incomeEntryDate = await applySaleLineValueChange(saleId, lineValue(item) - oldValue, { userId, transaction: t });
    }

    await t.commit();
    if (incomeEntryDate) await recalculateDay(incomeEntryDate);
    if (releasedStock) await sweepBackordersAfterCommit([item.productId]);
    return item;
  } catch (err) {
    if (!t.finished) await t.rollback();
    throw err;
  }
};

// Swap after dispatch: A is on its way or delivered, so its line is closed to come back
// (closeDispatchedLine) and B becomes a NEW line with its own courier entry (addExchangeLine) — the
// original parcel's row stays as history. Runs inside swapOrderItem's transaction.
const replaceDispatchedLine = async ({ sale, item, newProduct, quantity, sellingPrice, notes, userId }, { transaction: t }) => {
  await closeDispatchedLine(item, { userId, reason: `Exchanged for ${newProduct.name}`, entryType: "EXCHANGE_RETURN", exchangeGroupId: item.id, transaction: t });
  return addExchangeLine({ sale, newProduct, quantity, sellingPrice, notes, userId, replacesSaleItemId: item.id }, { transaction: t });
};

// A NEW line sent in exchange, with its own courier row outside the original parcel, reserved and
// picked like any new line. Lines of one exchange pass the same shipmentGroupId to travel together;
// without one the line starts its own (separateShipmentGroupId).
const addExchangeLine = async (
  { sale, newProduct, quantity, sellingPrice, notes, userId, replacesSaleItemId, shipmentGroupId },
  { transaction: t }
) => {
  const newItem = await SaleItem.create(
    {
      saleId: sale.id,
      productId: newProduct.id,
      quantity,
      sellingPrice,
      fulfillmentStatus: "PENDING",
      notes: notes ? String(notes).trim() : null,
      replacesSaleItemId,
    },
    { transaction: t }
  );
  const { allocated, backordered } = await inventoryService.reserveStock(
    { productId: newProduct.id, saleItemId: newItem.id, quantity, userId },
    { transaction: t }
  );
  newItem.allocatedQuantity = allocated;
  newItem.backorderedQuantity = backordered;
  newItem.fulfillmentStatus = inventoryService.computeItemFulfillmentStatus(newItem);
  await newItem.save({ transaction: t });

  if (shipsViaCourier(newProduct)) {
    const ready = backordered === 0;
    await Courier.create(
      {
        customerName: sale.customerName,
        name: sale.customerName,
        address: sale.fromAddress || null,
        pincode: sale.pincode || null,
        city: sale.city || null,
        mobileNo: sale.customerNumber,
        phone: sale.customerNumber,
        productName: newProduct.name,
        quantity,
        pending: true,
        status: ready ? "PENDING" : "WAITING_FOR_STOCK",
        productStockStatus: ready ? "IN_STOCK" : "OUT_OF_STOCK",
        courierName: sale.courierName || null,
        trackId: null,
        entryDate: dayjs().format("YYYY-MM-DD"),
        direction: "OUT",
        userId,
        saleId: sale.id,
        saleItemId: newItem.id,
        shipmentGroupId: shipmentGroupId || separateShipmentGroupId(sale.id, newItem.id),
        entryType: "EXCHANGE",
        shipmentType: "SHIP_COMPLETE",
        note: newItem.notes,
      },
      { transaction: t }
    );
  } else if (allocated > 0) {
    await inventoryService.fulfillStock(
      { productId: newProduct.id, saleItemId: newItem.id, quantity: allocated, userId },
      { transaction: t }
    );
  }
  return newItem;
};

// Return / Exchange of products already sent out, in one transaction: any number of lines (or part of
// their quantity) come back, and any number of new products go out instead — none = return only.
// returns: [{ saleItemId, quantity, serialUnitIds? }]; newItems: [{ productId, quantity, sellingPrice, notes? }].
// The new products travel together as one separate courier entry. The sale total / ledger / Income
// shift once by the difference in value.
// settlement (optional): the difference changing hands now — { direction: "REFUND" | "COLLECT",
// payments: [{ method, amount, bankAccountId?, transactionRef? }] }, amounts positive. REFUND = given back
// to the customer → its own Expense entries; COLLECT = extra received → its own Income entries.
const returnExchange = async ({ saleId, returns, newItems = [], settlement, userId }) => {
  const fail = (message, statusCode = 400) => {
    throw Object.assign(new Error(message), { statusCode });
  };
  if (!Array.isArray(returns) || returns.length === 0) fail("Select at least one product coming back");
  if (!Array.isArray(newItems)) fail("newItems must be a list");
  const returnIds = returns.map((r) => Number(r?.saleItemId));
  if (returnIds.some((id) => !Number.isInteger(id)) || new Set(returnIds).size !== returnIds.length) {
    fail("Each product coming back must be a different line of this sale");
  }
  const additions = newItems.map((n) => ({
    productId: Number(n?.productId),
    quantity: Number(n?.quantity),
    sellingPrice: n?.sellingPrice === undefined || n?.sellingPrice === "" || n?.sellingPrice === null ? NaN : Number(n.sellingPrice),
    notes: n?.notes,
  }));
  for (const n of additions) {
    if (!Number.isInteger(n.productId) || n.productId < 1) fail("Select a product for every new product row");
    if (!Number.isInteger(n.quantity) || n.quantity < 1) fail("New product quantity must be a whole number, at least 1");
    if (!Number.isFinite(n.sellingPrice) || n.sellingPrice < 0) fail("Enter a price for every new product");
  }
  const isExchange = additions.length > 0;
  if (settlement && !["REFUND", "COLLECT"].includes(settlement.direction)) fail("Invalid payment direction");
  const money = settlement ? normalizePayments(settlement.payments) : { rows: [], total: 0 };
  if (settlement && money.rows.length === 0) fail("Enter the payment amount");

  const t = await sequelize.transaction();
  try {
    const sale = await Sale.findByPk(saleId, { transaction: t, lock: true });
    if (!sale) fail("Sale not found", 404);
    if (sale.status === "CANCELLED") fail("Cannot change a cancelled sale", 409);

    // Same lock order for everyone: lines by id, then products by id.
    const lines = [];
    for (const ret of [...returns].sort((a, b) => a.saleItemId - b.saleItemId)) {
      const item = await SaleItem.findOne({ where: { id: ret.saleItemId, saleId }, include: [{ model: Product }], transaction: t, lock: { level: t.LOCK.UPDATE, of: SaleItem } });
      if (!item) fail("Order item not found", 404);
      const name = item.Product?.name || `Product #${item.productId}`;
      if (item.fulfillmentStatus === "CANCELLED") fail(`${name} was already removed from this sale. Refresh and try again.`, 409);
      if (!(await checkLineDispatched(item, { transaction: t }))) fail(`${name} hasn't been sent out yet. Change it in Edit instead.`, 409);
      lines.push({ name, item: await splitLineForReturn(item, { quantity: ret.quantity, serialUnitIds: ret.serialUnitIds, transaction: t }) });
    }

    const products = [];
    for (const n of [...additions].sort((a, b) => a.productId - b.productId)) {
      const newProduct = await Product.findByPk(n.productId, { transaction: t, lock: true });
      if (!newProduct) fail(`Product ID ${n.productId} not found`, 404);
      products.push({ ...n, newProduct });
    }

    const returnedValue = lines.reduce((sum, { item }) => sum + lineValue(item), 0);
    const exchangeGroupId = isExchange ? lines[0].item.id : null;
    const reason = isExchange ? `Exchanged for ${products.map((p) => p.newProduct.name).join(", ")}` : "Returned";
    for (const { item } of lines) {
      await closeDispatchedLine(item, { userId, reason, entryType: isExchange ? "EXCHANGE_RETURN" : "RETURN", exchangeGroupId, transaction: t });
    }

    const added = [];
    let shipmentGroupId = null;
    for (const { newProduct, quantity, sellingPrice, notes } of products) {
      const newItem = await addExchangeLine(
        { sale, newProduct, quantity, sellingPrice, notes, userId, replacesSaleItemId: exchangeGroupId, shipmentGroupId },
        { transaction: t }
      );
      if (!shipmentGroupId && shipsViaCourier(newProduct)) shipmentGroupId = separateShipmentGroupId(sale.id, newItem.id);
      added.push(newItem);
    }

    // Nothing left on the sale: nothing is owed for products, whatever the header discount was.
    const activeLines = await SaleItem.count({ where: { saleId, fulfillmentStatus: { [Op.ne]: "CANCELLED" } }, transaction: t });
    const addedValue = products.reduce((sum, p) => sum + p.quantity * p.sellingPrice, 0);
    const delta = activeLines === 0 ? -(parseFloat(sale.sellingAmount) || 0) : addedValue - returnedValue;
    await inventoryService.recomputeSaleFulfillmentStatus(saleId, { transaction: t });

    // Positive: the customer still owes this much after the change. Negative: they paid this much extra.
    const newTotal = computeOrderTotal(Math.max(0, round2((parseFloat(sale.sellingAmount) || 0) + delta)), sale.courierCharge);
    const due = round2(newTotal - (await getNetPaidAmount(sale, { transaction: t })));
    const refund = settlement?.direction === "REFUND";
    if (settlement) {
      const limit = Math.max(0, refund ? -due : due);
      if (money.total > limit + 0.005) {
        fail(
          refund
            ? `Only ₹${limit} was paid extra on this sale, so ₹${round2(money.total)} can't be given back`
            : `Only ₹${limit} is due on this sale, so ₹${round2(money.total)} can't be collected`,
          409
        );
      }
    }
    const recordMoney = async () => {
      await sale.reload({ transaction: t });
      const rows = await applyPaymentsToSale(
        sale,
        money.rows.map((r) => ({
          ...r,
          amount: refund ? -r.amount : r.amount,
          bankAccountId: needsBankSplit(r.method) ? r.bankAccountId : null,
          notes: `${refund ? "Given back" : "Extra collected"} — ${isExchange ? "exchange" : "return"}`,
        })),
        { userId, separateEntry: true },
        { transaction: t }
      );
      await sale.save({ transaction: t });
      const list = (items) => items.map((i) => `${i.name} x${i.quantity}`).join(", ");
      const came = list(lines.map(({ name, item }) => ({ name, quantity: item.returnPendingQuantity })));
      const went = list(products.map((p) => ({ name: p.newProduct.name, quantity: p.quantity })));
      const entries = [];
      for (const { payment } of rows) {
        entries.push(
          await createEntryForSalePayment(sale, payment, {
            productName: went ? `${came} → ${went}` : came,
            description:
              `${refund ? "Given back to customer" : "Extra collected from customer"} — ${isExchange ? "exchange" : "return"}, invoice ${sale.invoiceNumber || `#${sale.id}`}` +
              (payment.transactionRef ? `, ref ${payment.transactionRef}` : ""),
            userId,
            transaction: t,
          })
        );
      }
      return entries;
    };

    // Collected before the total goes up, given back after it goes down: a sale that ends up fully
    // paid then never looks unpaid in between, which would put it in Debited (syncSaleLedger).
    let entries = [];
    if (settlement && !refund) entries = await recordMoney();
    const incomeEntryDate = await applySaleLineValueChange(saleId, delta, { userId, transaction: t });
    if (refund) entries = await recordMoney();
    await t.commit();

    if (incomeEntryDate) await recalculateDay(incomeEntryDate);
    if (refund) {
      await notify(
        entries.map((entry) => ({
          recipientModule: "admin",
          type: "EXPENSE_PENDING_APPROVAL",
          title: "New Expense Pending Approval",
          message: `₹${Number(entry.amount).toLocaleString("en-IN")} given back to ${sale.customerName} (${isExchange ? "exchange" : "return"}, invoice ${sale.invoiceNumber}), pending your approval.`,
          referenceType: "accountEntry",
          referenceId: entry.id,
          event: "expense_pending_approval",
          payload: { expenseId: entry.id },
        }))
      );
    }
    await notifyDispatchedLineChanged(sale, {
      returned: lines.map(({ name, item }) => ({ name, quantity: item.returnPendingQuantity })),
      sent: products.filter((p) => shipsViaCourier(p.newProduct)).map((p) => ({ name: p.newProduct.name, quantity: p.quantity })),
    });
    return { returnedItemIds: lines.map(({ item }) => item.id), newItemIds: added.map((i) => i.id) };
  } catch (err) {
    if (!t.finished) await t.rollback();
    throw err;
  }
};

// Replaces product A with product B on one sale line before dispatch, in one transaction: releases
// A's reservation and frees any serials picked for it (RELEASE history), reserves B (backordering
// what isn't in stock), points the line's courier row at B (WAITING_FOR_STOCK when B is short),
// and shifts the sale total / ledger debit / Income entry by the change in line value. The line
// keeps its id, so its courier row and history stay attached. After dispatch: replaceDispatchedLine.
const swapOrderItem = async ({ saleId, saleItemId, productId, quantity, sellingPrice, notes, userId, canReturnExchange = false }) => {
  const t = await sequelize.transaction();
  let incomeEntryDate = null;
  let oldProductId = null;
  try {
    const sale = await Sale.findByPk(saleId, { transaction: t, lock: true });
    if (!sale) {
      const err = new Error("Sale not found");
      err.statusCode = 404;
      throw err;
    }
    if (sale.status === "CANCELLED") {
      const err = new Error("Cannot change a cancelled sale");
      err.statusCode = 400;
      throw err;
    }
    const item = await SaleItem.findOne({ where: { id: saleItemId, saleId }, transaction: t, lock: true });
    if (!item) {
      const err = new Error("Order item not found");
      err.statusCode = 404;
      throw err;
    }
    if (item.fulfillmentStatus === "CANCELLED") {
      const err = new Error("Cannot change a removed order item");
      err.statusCode = 400;
      throw err;
    }
    const dispatched = await checkLineDispatched(item, { transaction: t });
    if (dispatched) assertCanReturnExchange(canReturnExchange);
    // A SOFTWARE line is delivered at once and nothing can come back, so it can't be swapped.
    if (!dispatched && (item.fulfilledQuantity || 0) > 0) {
      const err = new Error("This item was already delivered. Remove it and add the new product instead.");
      err.statusCode = 409;
      throw err;
    }

    const newProductId = parseInt(productId);
    if (!newProductId) {
      const err = new Error("A valid productId is required");
      err.statusCode = 400;
      throw err;
    }
    // After dispatch the same product is fine: a faulty unit exchanged for a good one.
    if (newProductId === item.productId && !dispatched) {
      const err = new Error("Pick a different product to swap to");
      err.statusCode = 400;
      throw err;
    }
    const newQuantity = quantity === undefined ? item.quantity : parseInt(quantity);
    if (!newQuantity || newQuantity < 1) {
      const err = new Error("quantity must be at least 1");
      err.statusCode = 400;
      throw err;
    }
    const newProduct = await Product.findByPk(newProductId, { transaction: t, lock: true });
    if (!newProduct) {
      const err = new Error(`Product ID ${newProductId} not found`);
      err.statusCode = 404;
      throw err;
    }
    const oldProduct = await Product.findByPk(item.productId, { transaction: t });
    oldProductId = item.productId;
    const oldValue = lineValue(item);

    if (dispatched) {
      const newItem = await replaceDispatchedLine(
        {
          sale,
          item,
          newProduct,
          quantity: newQuantity,
          sellingPrice: sellingPrice !== undefined ? parseFloat(sellingPrice) || 0 : item.sellingPrice,
          notes: notes !== undefined ? notes : null,
          userId,
        },
        { transaction: t }
      );
      await inventoryService.recomputeSaleFulfillmentStatus(sale.id, { transaction: t });
      await newItem.reload({ transaction: t });
      incomeEntryDate = await applySaleLineValueChange(sale.id, lineValue(newItem) - oldValue, { userId, transaction: t });
      await t.commit();
      if (incomeEntryDate) await recalculateDay(incomeEntryDate);
      await notifyDispatchedLineChanged(sale, {
        returned: [{ name: oldProduct ? oldProduct.name : `Product #${oldProductId}`, quantity: item.returnPendingQuantity }],
        sent: shipsViaCourier(newProduct) ? [{ name: newProduct.name, quantity: newQuantity }] : [],
      });
      return { ...newItem.toJSON(), productName: newProduct.name, productType: newProduct.productType };
    }

    // 1. Release A — reservation and every serial picked for it.
    if (item.allocatedQuantity > 0) {
      await inventoryService.releaseReservation(
        {
          productId: oldProductId,
          saleItemId: item.id,
          quantity: item.allocatedQuantity,
          userId,
          reason: `Product swapped to ${newProduct.name} — released ${item.allocatedQuantity} unit(s) of ${oldProduct ? oldProduct.name : "#" + oldProductId} from sale item #${item.id}`,
          clearSerials: true,
        },
        { transaction: t }
      );
    }

    // 2. The line now stands for B, nothing reserved yet.
    item.productId = newProductId;
    item.quantity = newQuantity;
    if (sellingPrice !== undefined) item.sellingPrice = parseFloat(sellingPrice) || 0;
    if (notes !== undefined) item.notes = notes ? String(notes).trim() : null;
    item.allocatedQuantity = 0;
    item.backorderedQuantity = 0;
    await item.save({ transaction: t });

    // 3. Reserve B (short → backordered; the courier row waits for stock).
    const reserveResult = await inventoryService.reserveStock(
      { productId: newProductId, saleItemId: item.id, quantity: newQuantity, userId },
      { transaction: t }
    );
    item.allocatedQuantity = reserveResult.allocated;
    item.backorderedQuantity = reserveResult.backordered;
    item.fulfillmentStatus = inventoryService.computeItemFulfillmentStatus(item);
    await item.save({ transaction: t });
    await inventoryService.refreshSerialReview([item.id], { transaction: t });

    // 4. The line's courier row follows the product.
    const ready = item.backorderedQuantity === 0;
    const courier = await Courier.findOne({ where: { saleItemId: item.id, status: { [Op.ne]: "CANCELLED" } }, transaction: t });
    if (shipsViaCourier(newProduct)) {
      if (courier) {
        courier.productName = newProduct.name;
        courier.quantity = newQuantity;
        courier.serialNumber = null;
        courier.status = ready ? "PENDING" : "WAITING_FOR_STOCK";
        courier.productStockStatus = ready ? "IN_STOCK" : "OUT_OF_STOCK";
        await courier.save({ transaction: t });
      } else {
        // A swapped-in physical line needs its courier row — unless this is a Lead's placeholder
        // sale before its first save (ensureCourierEntriesForSale creates them all then).
        const anyActiveCourier = await Courier.findOne({ where: { saleId: sale.id, status: { [Op.ne]: "CANCELLED" } }, transaction: t });
        if (anyActiveCourier || !sale.leadId) {
          await Courier.create(
            {
              customerName: sale.customerName,
              name: sale.customerName,
              address: sale.fromAddress || null,
              pincode: sale.pincode || null,
              city: sale.city || null,
              mobileNo: sale.customerNumber,
              phone: sale.customerNumber,
              productName: newProduct.name,
              quantity: newQuantity,
              pending: true,
              status: ready ? "PENDING" : "WAITING_FOR_STOCK",
              productStockStatus: ready ? "IN_STOCK" : "OUT_OF_STOCK",
              courierName: sale.courierName || null,
              trackId: null,
              entryDate: dayjs().format("YYYY-MM-DD"),
              direction: "OUT",
              userId,
              saleId: sale.id,
              saleItemId: item.id,
              shipmentGroupId:
                anyActiveCourier && !separateEntryKey(anyActiveCourier.shipmentGroupId) && anyActiveCourier.shipmentGroupId
                  ? anyActiveCourier.shipmentGroupId
                  : `SALE-${sale.id}`,
              shipmentType: "SHIP_COMPLETE",
              note: item.notes || null,
            },
            { transaction: t }
          );
          if (!anyActiveCourier) await syncSaleCourierCharge(sale.id, { transaction: t });
        }
      }
      const groupId = (courier && courier.shipmentGroupId) || `SALE-${sale.id}`;
      if (ready) await inventoryService.tryFulfillReadyGroup(groupId, { userId, transaction: t });
    } else {
      // SOFTWARE never ships: drop the courier row and fulfil directly, as when it's added.
      if (courier) {
        const hadCharge = (parseFloat(courier.charge) || 0) > 0;
        courier.status = "CANCELLED";
        courier.pending = false;
        await courier.save({ transaction: t });
        await recalculateCourierChargeForDates([courier.entryDate], { transaction: t });
        if (hadCharge) await syncSaleCourierCharge(sale.id, { transaction: t });
      }
      if (item.allocatedQuantity > 0) {
        await inventoryService.fulfillStock(
          { productId: newProductId, saleItemId: item.id, quantity: item.allocatedQuantity, userId },
          { transaction: t }
        );
      }
    }

    // 5. Money.
    await inventoryService.recomputeSaleFulfillmentStatus(sale.id, { transaction: t });
    await item.reload({ transaction: t });
    incomeEntryDate = await applySaleLineValueChange(sale.id, lineValue(item) - oldValue, { userId, transaction: t });

    await t.commit();
    if (incomeEntryDate) await recalculateDay(incomeEntryDate);
    await sweepBackordersAfterCommit([oldProductId]);
    return { ...item.toJSON(), productName: newProduct.name, productType: newProduct.productType };
  } catch (err) {
    if (!t.finished) await t.rollback();
    throw err;
  }
};

// Mirrors a Sale's own courierCharge onto its Outgoing Courier rows so it shows up in
// Courier → Outgoing Courier and in the monthly Courier Charge total (courierCharge.service.js,
// a SUM over Courier.charge). A sale's charge is one charge for the whole shipment, but a
// multi-product sale has one Courier row per line — so it's written onto exactly one "carrier"
// row (the lowest-id non-cancelled row) and cleared from that sale's other active rows; putting
// it on every row would add the same charge once per product. Sale-linked rows never get their
// own Income entry (incomeSync.service.js#shouldHaveCourierIncome), so this can't double-count
// income either. Cancelled rows are left untouched — they're already excluded from the total.
const syncSaleCourierCharge = async (saleId, { transaction: t }) => {
  const sale = await Sale.findByPk(saleId, { attributes: ["id", "status", "courierCharge"], transaction: t });
  if (!sale || sale.status === "CANCELLED") return;

  const allRows = await Courier.findAll({
    where: { saleId, direction: "OUT", status: { [Op.ne]: "CANCELLED" } },
    order: [["id", "ASC"]],
    transaction: t,
  });
  // A separately sent product (helper/courierEntry.js) has its own charge, entered in the Courier
  // module — never overwritten here unless it's all the sale has left.
  const originalRows = allRows.filter((r) => !separateEntryKey(r.shipmentGroupId));
  const rows = originalRows.length > 0 ? originalRows : allRows;
  if (rows.length === 0) return;

  const amount = parseFloat(sale.courierCharge) || 0;
  const changedDates = [];
  for (let i = 0; i < rows.length; i++) {
    const target = i === 0 && amount > 0 ? amount : null;
    const current = rows[i].charge === null || rows[i].charge === undefined ? null : parseFloat(rows[i].charge);
    if (current === target) continue;
    rows[i].charge = target;
    await rows[i].save({ transaction: t });
    changedDates.push(rows[i].entryDate);
  }
  if (changedDates.length > 0) await recalculateCourierChargeForDates(changedDates, { transaction: t });
};

// Makes sure every physical line that still has stock to go out has an active Courier entry —
// the only way its reserved stock is ever deducted (at Out for Delivery / Done). Called on every
// sale save (sells.controller.js#updateSale); mainly creates the entries for a Lead's placeholder
// sale on its first save. Idempotent: an item with an active row is skipped (no duplicates), and an
// item with nothing left to dispatch (e.g. an old sale already fulfilled) never gets a new one.
// Never touches stock.
const ensureCourierEntriesForSale = async ({ saleId, userId }, { transaction: t }) => {
  const sale = await Sale.findByPk(saleId, { transaction: t, lock: true });
  if (!sale) {
    const err = new Error("Sale not found");
    err.statusCode = 404;
    throw err;
  }

  const items = await SaleItem.findAll({
    where: { saleId, fulfillmentStatus: { [Op.ne]: "CANCELLED" } },
    transaction: t,
  });
  const existingActiveCouriers = await Courier.findAll({
    where: { saleId, status: { [Op.ne]: "CANCELLED" } },
    transaction: t,
  });

  const itemsWithCourier = new Set(existingActiveCouriers.map((c) => c.saleItemId));
  const shipmentGroupId = `SALE-${sale.id}`;
  let createdAny = false;

  for (const item of items) {
    if (itemsWithCourier.has(item.id)) continue;
    // Nothing reserved or awaited — already dispatched/fulfilled, no shipment to track.
    if ((item.allocatedQuantity || 0) === 0 && (item.backorderedQuantity || 0) === 0) continue;

    const product = await Product.findByPk(item.productId, { transaction: t });
    // SOFTWARE lines are fulfilled directly at creation/add time (see createOrder/addOrderItem)
    // and never get a Courier.
    if (product && !shipsViaCourier(product)) continue;
    const ready = item.backorderedQuantity === 0;

    await Courier.create(
      {
        customerName: sale.customerName,
        name: sale.customerName,
        address: sale.fromAddress || null,
        pincode: sale.pincode || null,
        city: sale.city || null,
        mobileNo: sale.customerNumber,
        phone: sale.customerNumber,
        productName: product ? product.name : null,
        quantity: item.quantity,
        pending: true,
        status: ready ? "PENDING" : "WAITING_FOR_STOCK",
        productStockStatus: ready ? "IN_STOCK" : "OUT_OF_STOCK",
        courierName: sale.courierName || null,
        trackId: null,
        entryDate: dayjs().format("YYYY-MM-DD"),
        direction: "OUT",
        userId,
        saleId: sale.id,
        saleItemId: item.id,
        shipmentGroupId,
        shipmentType: "SHIP_COMPLETE",
      },
      { transaction: t }
    );
    createdAny = true;
  }

  // Newly-created rows start without a charge — give the sale's courier charge a carrier row.
  if (createdAny) await syncSaleCourierCharge(sale.id, { transaction: t });
};

module.exports = {
  computeOrderTotal,
  computePaymentStatus,
  normalizeBankPayments,
  normalizePayments,
  applyPaymentsToSale,
  createOrder,
  recordPayment,
  recordPayments,
  updatePayment,
  deletePayment,
  cancelOrder,
  getCancelPreview,
  cancelOrderItem,
  getPendingReturns,
  receiveReturnedItem,
  returnItem,
  quickAddProduct,
  addOrderItem,
  updateOrderItem,
  swapOrderItem,
  returnExchange,
  ensureCourierEntriesForSale,
  isLineDispatched,
  syncSaleCourierCharge,
};
