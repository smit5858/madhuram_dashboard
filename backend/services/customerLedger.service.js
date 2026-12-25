const { Op } = require("sequelize");
const sequelize = require("../config/db");
const { CustomerLedgerEntry, Customer, Sale, SaleItem, Product, User, BankAccount, LedgerEntryBankAccount, Payment } = require("../models");

const todayDateOnly = () => new Date().toISOString().slice(0, 10);

// A ledger payment/adjustment made via BankTransfer or UPI can be split across multiple bank
// accounts — each {bankAccountId, amount} row must name a bank account and a positive amount,
// and (unlike a Sale's bank split, which may fall short of the collected amount) the rows must
// add up to EXACTLY the entry's amount, since the whole entry is a bank-routed payment. The same
// bank account may appear in more than one row (rows are never merged). Shared by recordPayment,
// recordAdjustment, and updateEntry below.
const normalizeBankPayments = (bankPayments, targetAmount) => {
  const rows = (Array.isArray(bankPayments) ? bankPayments : [])
    .filter((row) => row && row.bankAccountId)
    .map((row) => ({ bankAccountId: Number(row.bankAccountId), amount: parseFloat(row.amount) || 0 }));

  if (rows.length === 0) {
    const err = new Error("Select at least one bank account for this payment method");
    err.statusCode = 400;
    throw err;
  }

  for (const row of rows) {
    if (!row.amount || row.amount <= 0) {
      const err = new Error("Each bank account row must have an amount greater than 0");
      err.statusCode = 400;
      throw err;
    }
  }

  const total = rows.reduce((sum, row) => sum + row.amount, 0);
  if (Math.abs(total - targetAmount) > 0.01) {
    const err = new Error("Bank account amounts must add up to the total payment amount");
    err.statusCode = 400;
    throw err;
  }

  return rows;
};

// BankTransfer/UPI/Card — shared with Income and Sells (see helper/paymentMethod.js). A legacy
// Card payment saved without a bank therefore mirrors as an ADJUSTMENT in syncSaleLedger below
// (same signed effect on the balance) instead of failing the sale edit.
const { requiresBankAccount: needsBankSplit } = require("../helper/paymentMethod");

// Replaces every LedgerEntryBankAccount row for an entry with a fresh set (or clears them when
// the resolved payment method no longer needs a bank split) — used by both create and edit paths
// so the split rows and the legacy bankAccountId column can never drift apart.
const syncBankPayments = async (entry, paymentMethod, bankPayments, targetAmount, { transaction } = {}) => {
  await LedgerEntryBankAccount.destroy({ where: { ledgerEntryId: entry.id }, transaction });

  if (!needsBankSplit(paymentMethod)) {
    entry.bankAccountId = null;
    await entry.save({ transaction });
    return;
  }

  const rows = normalizeBankPayments(bankPayments, targetAmount);
  await LedgerEntryBankAccount.bulkCreate(
    rows.map((row) => ({ ledgerEntryId: entry.id, bankAccountId: row.bankAccountId, amount: row.amount })),
    { transaction }
  );

  entry.bankAccountId = rows[0].bankAccountId;
  await entry.save({ transaction });
};

// Single source of truth for "advance vs pending vs settled" — used by the API responses,
// the Sells list, and the PDF statement so the label/status can never drift between screens.
const getBalanceStatus = (balance) => {
  const amount = parseFloat(balance) || 0;
  if (amount > 0) return { amount, status: "ADVANCE", label: "Advance" };
  if (amount < 0) return { amount, status: "PENDING", label: "Pending" };
  return { amount: 0, status: "SETTLED", label: "Settled" };
};

// Balance = SUM(amount) over every remaining row for the customer. A deleted transaction is a
// hard delete (see deleteEntry below), so it's simply gone from this sum — no voided flag to
// filter on.
const getCustomerBalance = async (customerId, { transaction } = {}) => {
  const result = await CustomerLedgerEntry.findOne({
    where: { customerId },
    attributes: [[sequelize.fn("SUM", sequelize.col("amount")), "total"]],
    raw: true,
    transaction,
  });
  return getBalanceStatus(result && result.total);
};

// Batched version for list screens (the Sells table) — one grouped query instead of N+1.
// Returns a Map<customerId, {amount, status, label}>; customers with no ledger rows are omitted
// (callers should default to a zero/settled balance for those).
const getCustomerBalances = async (customerIds) => {
  const ids = [...new Set((customerIds || []).filter((id) => id != null))];
  if (ids.length === 0) return new Map();

  const rows = await CustomerLedgerEntry.findAll({
    where: { customerId: { [Op.in]: ids } },
    attributes: ["customerId", [sequelize.fn("SUM", sequelize.col("amount")), "total"]],
    group: ["customerId"],
    raw: true,
  });

  const map = new Map();
  for (const row of rows) {
    map.set(row.customerId, getBalanceStatus(row.total));
  }
  return map;
};

// Splits each customer's ledger into cycles: a cycle closes when the running balance reaches 0
// (advance settled, or dues fully paid) and the next entry starts a new one from 0, so totals shown
// next to a balance never include amounts that are already settled. Entries are walked in the order
// they were recorded (id), not by transactionDate, so a backdated entry added after a settlement
// still belongs to the new cycle. Summed in paise to keep the zero check exact.
// Returns Map<customerId, { current, balance, byEntryId, paidOffEntryIds, lastEntryId }>; each cycle is { purchase, debit, credit, settled }
// in rupees. purchase = SALE + MANUAL_DEBIT only, debit = every debit, and credit excludes the
// settled advance, so credit - debit is always the cycle's balance.
// `current` is the latest cycle — for a customer at 0, the one that just closed. `paidOffEntryIds`
// are the PAYMENT entries that cleared the customer's dues to exactly 0.
const getLedgerCycles = async (customerIds) => {
  const ids = [...new Set((customerIds || []).filter((id) => id != null))];
  if (ids.length === 0) return new Map();

  const rows = await CustomerLedgerEntry.findAll({
    where: { customerId: { [Op.in]: ids } },
    attributes: ["id", "customerId", "type", "amount"],
    order: [["id", "ASC"]],
    raw: true,
  });

  const map = new Map();
  const cycles = [];
  for (const row of rows) {
    if (!map.has(row.customerId)) {
      map.set(row.customerId, { current: null, balance: 0, byEntryId: new Map(), paidOffEntryIds: new Set(), lastEntryId: null });
    }
    const ledger = map.get(row.customerId);
    if (ledger.balance === 0) {
      ledger.current = { purchase: 0, debit: 0, credit: 0, settled: 0 };
      cycles.push(ledger.current);
    }

    const paise = Math.round((parseFloat(row.amount) || 0) * 100);
    const cycle = ledger.current;
    if (row.type === "SETTLEMENT") {
      cycle.settled -= paise;
      cycle.credit += paise;
    } else if (paise < 0) {
      cycle.debit -= paise;
      if (row.type === "SALE" || row.type === "MANUAL_DEBIT") cycle.purchase -= paise;
    } else {
      cycle.credit += paise;
    }
    ledger.balance += paise;
    ledger.byEntryId.set(row.id, cycle);
    ledger.lastEntryId = row.id;
    if (row.type === "PAYMENT" && ledger.balance === 0) ledger.paidOffEntryIds.add(row.id);
  }
  for (const cycle of cycles) {
    for (const key of Object.keys(cycle)) cycle[key] /= 100;
  }
  return map;
};

const recordSaleDebit = async ({ customerId, saleId, amount, transactionDate, userId }, { transaction } = {}) => {
  const parsedAmount = parseFloat(amount) || 0;
  if (parsedAmount <= 0) return null;

  // Defense-in-depth against a duplicate debit for the same sale (e.g. a retried request) —
  // the app-level convention is exactly one SALE entry per sale, so if one already exists just
  // return it instead of creating a second one.
  if (saleId) {
    const existing = await CustomerLedgerEntry.findOne({ where: { saleId, type: "SALE" }, transaction });
    if (existing) return existing;
  }

  return CustomerLedgerEntry.create(
    {
      customerId,
      saleId: saleId || null,
      type: "SALE",
      amount: -parsedAmount,
      transactionDate: transactionDate || todayDateOnly(),
      createdBy: userId || null,
    },
    { transaction }
  );
};

// Adjusts the existing SALE entry for a sale to a new amount (used when a sale's order total —
// sellingAmount + courierCharge — is edited after creation) instead of leaving it stale — see
// sells.controller.js#updateSale.
// A no-op if none exists yet (a fully paid sale, or a customer only just linked on this edit) —
// syncSaleLedger creates the debit together with its payments once the sale actually carries an
// outstanding amount. Removes the entry outright if the new amount is zero/negative.
const updateSaleDebit = async (saleId, customerId, newOrderTotal, { transaction } = {}) => {
  const parsedAmount = parseFloat(newOrderTotal) || 0;
  const entry = await CustomerLedgerEntry.findOne({ where: { saleId, type: "SALE" }, transaction, lock: !!transaction });

  if (!entry) return null;

  if (!customerId || parsedAmount <= 0) {
    await entry.destroy({ transaction });
    return null;
  }

  entry.amount = -parsedAmount;
  if (entry.customerId !== customerId) entry.customerId = customerId;
  await entry.save({ transaction });
  return entry;
};

// Account → Debited only tracks money actually owed: a sale gets ledger rows (its SALE debit plus
// one PAYMENT/ADJUSTMENT per Payment row) only once it carries an outstanding amount, so a sale
// paid in full never creates a Debited record. Idempotent — a no-op when the sale already has its
// SALE entry (later changes are then mirrored by the existing paths), has no customer, is
// cancelled, or is fully paid. Call inside the same transaction, after Payment rows are written.
const syncSaleLedger = async (sale, { transaction, userId } = {}) => {
  if (!sale || !sale.customerId || sale.status === "CANCELLED") return null;

  const existing = await CustomerLedgerEntry.findOne({ where: { saleId: sale.id, type: "SALE" }, transaction });
  if (existing) return existing;

  const payments = await Payment.findAll({ where: { saleId: sale.id }, order: [["id", "ASC"]], transaction });
  const orderTotal = (parseFloat(sale.sellingAmount) || 0) + (parseFloat(sale.courierCharge) || 0);
  const collected = payments.reduce((sum, p) => sum + (parseFloat(p.amount) || 0), 0);
  if (orderTotal - collected <= 0.005) return null;

  const dateOf = (value) => (value ? new Date(value).toISOString().slice(0, 10) : todayDateOnly());
  const entry = await recordSaleDebit(
    { customerId: sale.customerId, saleId: sale.id, amount: orderTotal, transactionDate: dateOf(sale.createdAt), userId },
    { transaction }
  );

  const mirrored = await CustomerLedgerEntry.findAll({
    where: { saleId: sale.id, paymentId: { [Op.ne]: null } },
    attributes: ["paymentId"],
    transaction,
  });
  const mirroredIds = new Set(mirrored.map((row) => row.paymentId));

  for (const payment of payments) {
    if (mirroredIds.has(payment.id)) continue;
    const amount = parseFloat(payment.amount) || 0;
    const fields = {
      customerId: sale.customerId,
      saleId: sale.id,
      paymentId: payment.id,
      amount,
      paymentMethod: payment.method || null,
      bankAccountId: payment.bankAccountId,
      bankPayments: payment.bankAccountId ? [{ bankAccountId: payment.bankAccountId, amount: Math.abs(amount) }] : [],
      reference: payment.transactionRef,
      note: payment.notes,
      transactionDate: dateOf(payment.createdAt),
      userId: payment.createdBy || userId,
    };
    // A credit missing the bank account its method requires is still a credit — mirror it as an
    // adjustment rather than failing the whole sale edit on a legacy row.
    const isStrictPayment = amount > 0 && (!needsBankSplit(payment.method) || payment.bankAccountId);
    if (isStrictPayment) await recordPayment(fields, { transaction });
    else await recordAdjustment(fields, { transaction });
  }

  return entry;
};

// Records a payment/credit. No upper-bound validation against the current pending amount —
// overpayment is allowed by design and simply becomes customer advance (see spec §13). A
// BankTransfer/UPI payment must name at least one bank account (bankPayments), and — since the
// whole entry is a bank-routed payment — its rows must add up to exactly `amount` (see
// normalizeBankPayments above). bankAccountId is kept in sync as the first row's bank account for
// any reader that still uses the legacy single-account column.
const recordPayment = async (
  { customerId, saleId, paymentId, amount, paymentMethod, bankPayments, reference, note, transactionDate, userId },
  { transaction } = {}
) => {
  const parsedAmount = parseFloat(amount);
  if (isNaN(parsedAmount) || parsedAmount <= 0) {
    const err = new Error("amount must be a positive number");
    err.statusCode = 400;
    throw err;
  }

  const bankPaymentRows = needsBankSplit(paymentMethod) ? normalizeBankPayments(bankPayments, parsedAmount) : [];

  const entry = await CustomerLedgerEntry.create(
    {
      customerId,
      saleId: saleId || null,
      paymentId: paymentId || null,
      type: "PAYMENT",
      amount: parsedAmount,
      paymentMethod: paymentMethod || null,
      bankAccountId: bankPaymentRows[0]?.bankAccountId || null,
      reference: reference || null,
      note: note || null,
      transactionDate: transactionDate || todayDateOnly(),
      createdBy: userId || null,
    },
    { transaction }
  );

  if (bankPaymentRows.length > 0) {
    await LedgerEntryBankAccount.bulkCreate(
      bankPaymentRows.map((row) => ({ ledgerEntryId: entry.id, bankAccountId: row.bankAccountId, amount: row.amount })),
      { transaction }
    );
  }

  return entry;
};

// Signed correction, used where an existing flow can pass a negative "payment" (e.g. the
// per-sale recordPayment endpoint accepts a negative amount to correct an over-collection).
// Kept distinct from recordPayment (which is credit-only, matching the Collect Amount UI).
const recordAdjustment = async (
  { customerId, saleId, paymentId, amount, paymentMethod, bankAccountId, reference, note, transactionDate, userId },
  { transaction } = {}
) => {
  const parsedAmount = parseFloat(amount) || 0;
  if (parsedAmount === 0) return null;

  return CustomerLedgerEntry.create(
    {
      customerId,
      saleId: saleId || null,
      paymentId: paymentId || null,
      type: "ADJUSTMENT",
      amount: parsedAmount,
      paymentMethod: paymentMethod || null,
      bankAccountId: paymentMethod === "BankTransfer" ? bankAccountId || null : null,
      reference: reference || null,
      note: note || null,
      transactionDate: transactionDate || todayDateOnly(),
      createdBy: userId || null,
    },
    { transaction }
  );
};

// Account → Debited "Add Debited Record" — a debit that didn't come from a Sale (e.g. a
// standalone credit given outside the Sales flow), added by hand for a chosen customer. Always
// negative (it's a debit): the caller passes the amount the customer owes as a positive number,
// same convention as the Add form. Kept as its own MANUAL_DEBIT type rather than reusing
// ADJUSTMENT (which order.service.js already uses internally for collected-amount corrections)
// so getDebtors below can unambiguously find "the" manually-added record for a customer without
// ever picking up an unrelated system-generated correction entry.
const recordManualDebit = async ({ customerId, amount, transactionDate, reference, note, userId }, { transaction } = {}) => {
  const parsedAmount = parseFloat(amount);
  if (isNaN(parsedAmount) || parsedAmount <= 0) {
    const err = new Error("amount must be a positive number");
    err.statusCode = 400;
    throw err;
  }

  const resolvedDate = transactionDate || todayDateOnly();

  // Same double-submission defense as recordPayment above.
  const recentDuplicate = await CustomerLedgerEntry.findOne({
    where: {
      customerId,
      type: "MANUAL_DEBIT",
      amount: -parsedAmount,
      reference: reference || null,
      note: note || null,
      transactionDate: resolvedDate,
      createdAt: { [Op.gte]: new Date(Date.now() - 10000) },
    },
    order: [["createdAt", "DESC"]],
    transaction,
  });
  if (recentDuplicate) return recentDuplicate;

  return CustomerLedgerEntry.create(
    {
      customerId,
      saleId: null,
      type: "MANUAL_DEBIT",
      amount: -parsedAmount,
      reference: reference || null,
      note: note || null,
      transactionDate: resolvedDate,
      createdBy: userId || null,
    },
    { transaction }
  );
};

// Discount note: optional free text — trimmed, blank stored as null, capped at the same 500
// characters the frontend's Zod schema allows.
const DISCOUNT_NOTE_MAX_LENGTH = 500;
const normalizeNote = (note) => {
  if (note === undefined || note === null) return null;
  if (typeof note !== "string") {
    const err = new Error("Note must be text");
    err.statusCode = 400;
    throw err;
  }
  const trimmed = note.trim();
  if (trimmed.length > DISCOUNT_NOTE_MAX_LENGTH) {
    const err = new Error(`Note must be under ${DISCOUNT_NOTE_MAX_LENGTH} characters`);
    err.statusCode = 400;
    throw err;
  }
  return trimmed || null;
};

// Ledger page "Discount" — reduces the customer's pending amount without any money changing
// hands. Stored as a positive DISCOUNT entry so the plain SUM() balance picks it up like a
// credit, but it is never mirrored into Income/Expense (the controller deliberately skips
// incomeSync). Must run inside a transaction: the customer row is locked so two concurrent
// discounts can't both pass the "not more than pending" check against the same stale balance.
const recordDiscount = async ({ customerId, amount, transactionDate, note, userId }, { transaction } = {}) => {
  const parsedAmount = parseFloat(amount);
  if (isNaN(parsedAmount) || parsedAmount <= 0) {
    const err = new Error("Discount amount must be greater than 0");
    err.statusCode = 400;
    throw err;
  }
  const resolvedNote = normalizeNote(note);

  await Customer.findByPk(customerId, { transaction, lock: !!transaction });

  const resolvedDate = transactionDate || todayDateOnly();

  // Same double-submission defense as recordManualDebit above — checked before the pending
  // limit so a retried request returns the entry it already created instead of failing.
  const recentDuplicate = await CustomerLedgerEntry.findOne({
    where: {
      customerId,
      type: "DISCOUNT",
      amount: parsedAmount,
      transactionDate: resolvedDate,
      createdAt: { [Op.gte]: new Date(Date.now() - 10000) },
    },
    order: [["createdAt", "DESC"]],
    transaction,
  });
  if (recentDuplicate) return recentDuplicate;

  const balance = await getCustomerBalance(customerId, { transaction });
  const pending = balance.amount < 0 ? -balance.amount : 0;
  if (pending <= 0) {
    const err = new Error("This customer has no pending amount to discount");
    err.statusCode = 400;
    throw err;
  }
  if (parsedAmount - pending > 0.001) {
    const err = new Error(`Discount cannot be more than the pending amount (₹${pending.toLocaleString("en-IN")})`);
    err.statusCode = 400;
    throw err;
  }

  return CustomerLedgerEntry.create(
    {
      customerId,
      saleId: null,
      type: "DISCOUNT",
      amount: parsedAmount,
      // Optional free-text note from the Discount modal. Discounts applied before this field
      // existed were saved with the fixed text "Discount applied" — those rows are left as-is.
      note: resolvedNote,
      transactionDate: resolvedDate,
      createdBy: userId || null,
    },
    { transaction }
  );
};

// "Settle Advance" — closes out part or all of a customer's advance. Stored as a negative
// SETTLEMENT entry; like a discount it is never mirrored into Income/Expense. Must run inside a
// transaction: the customer row is locked so two concurrent settlements can't both pass the
// "not more than the advance" check against the same stale balance.
const settleAdvance = async ({ customerId, amount, userId }, { transaction } = {}) => {
  const parsedAmount = Math.round(Number(amount) * 100) / 100;
  if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
    const err = new Error("Settled amount must be greater than 0");
    err.statusCode = 400;
    throw err;
  }

  await Customer.findByPk(customerId, { transaction, lock: !!transaction });

  // Same double-submission defense as recordDiscount above.
  const recentDuplicate = await CustomerLedgerEntry.findOne({
    where: {
      customerId,
      type: "SETTLEMENT",
      amount: -parsedAmount,
      createdAt: { [Op.gte]: new Date(Date.now() - 10000) },
    },
    order: [["createdAt", "DESC"]],
    transaction,
  });
  if (recentDuplicate) return recentDuplicate;

  const balance = await getCustomerBalance(customerId, { transaction });
  if (balance.status !== "ADVANCE") {
    const err = new Error("This customer has no advance amount to settle");
    err.statusCode = 400;
    throw err;
  }
  if (parsedAmount - balance.amount > 0.001) {
    const err = new Error(`Settled amount cannot be more than the advance (₹${balance.amount.toLocaleString("en-IN")})`);
    err.statusCode = 400;
    throw err;
  }

  return CustomerLedgerEntry.create(
    {
      customerId,
      saleId: null,
      type: "SETTLEMENT",
      amount: -parsedAmount,
      transactionDate: todayDateOnly(),
      createdBy: userId || null,
    },
    { transaction }
  );
};

const entryIncludes = [
  {
    model: Sale,
    as: "sale",
    attributes: ["id", "invoiceNumber"],
    // Line items so the ledger's invoice link can show which products the sale was for without
    // a separate /sells/:id call (which would also require /sells read permission).
    include: [
      {
        model: SaleItem,
        as: "items",
        attributes: ["id", "quantity", "sellingPrice", "fulfillmentStatus"],
        include: [{ model: Product, attributes: ["id", "name"] }],
      },
    ],
  },
  { model: User, as: "creator", attributes: ["id", "name"] },
  { model: BankAccount, as: "bankAccount", attributes: ["id", "bankName", "accountHolderName", "accountNumber"] },
  {
    model: LedgerEntryBankAccount,
    as: "bankPayments",
    include: [{ model: BankAccount, as: "bankAccount", attributes: ["id", "bankName", "accountHolderName", "accountNumber"] }],
  },
];

// `startDate`/`endDate` narrow only the entries returned — the balance is always the full-history one.
const getCustomerLedger = async (customerId, { startDate, endDate } = {}) => {
  const customer = await Customer.findByPk(customerId);
  if (!customer) {
    const err = new Error("Customer not found");
    err.statusCode = 404;
    throw err;
  }

  const where = { customerId };
  if (startDate || endDate) {
    where.transactionDate = {};
    if (startDate) where.transactionDate[Op.gte] = startDate;
    if (endDate) where.transactionDate[Op.lte] = endDate;
  }

  const entries = await CustomerLedgerEntry.findAll({
    where,
    include: entryIncludes,
    order: [
      ["transactionDate", "ASC"],
      ["createdAt", "ASC"],
    ],
  });

  const balance = await getCustomerBalance(customerId);

  // Read-only flag for the ledger page's green "settled by payment" highlight.
  const paidOffEntryIds = (await getLedgerCycles([customer.id])).get(customer.id)?.paidOffEntryIds;
  for (const entry of entries) entry.dataValues.settledByPayment = !!paidOffEntryIds?.has(entry.id);

  return { customer, balance, entries };
};

// Edit an existing entry (§20). Balance is always derived live from SUM(), so no separate
// recalculation step is needed — every screen just re-reads the current sum. When bankPayments
// is provided, every existing bank-split row for this entry is replaced with the new set (see
// syncBankPayments above) — a caller that isn't touching payment method/bank details at all
// (e.g. editing a manual debit) simply omits it and the existing rows are left untouched.
const updateEntry = async (
  { entryId, amount, paymentMethod, bankPayments, reference, note, transactionDate },
  { transaction } = {}
) => {
  const entry = await CustomerLedgerEntry.findByPk(entryId, { transaction, lock: !!transaction });
  if (!entry) {
    const err = new Error("Ledger entry not found");
    err.statusCode = 404;
    throw err;
  }

  // A settlement's amount is the advance at the time it was settled — never editable.
  if (entry.type === "SETTLEMENT") {
    const err = new Error("A settlement cannot be edited — delete it and settle the advance again");
    err.statusCode = 400;
    throw err;
  }

  // A discount's amount was validated against the pending balance at the time it was applied —
  // editing it here would bypass that check, so it can only be deleted and re-applied. Its note
  // is the one exception: it has no financial effect, so a note-only update is allowed.
  if (entry.type === "DISCOUNT") {
    const touchesOtherFields = [amount, paymentMethod, bankPayments, reference, transactionDate].some((v) => v !== undefined);
    if (touchesOtherFields || note === undefined) {
      const err = new Error("Only a discount's note can be edited — delete it and apply a new discount to change anything else");
      err.statusCode = 400;
      throw err;
    }
    entry.note = normalizeNote(note);
    await entry.save({ transaction });
    return entry;
  }

  if (amount !== undefined) {
    const parsedAmount = parseFloat(amount);
    if (isNaN(parsedAmount) || parsedAmount <= 0) {
      const err = new Error("amount must be a positive number");
      err.statusCode = 400;
      throw err;
    }
    // Preserve the entry's sign (SALE stays negative, PAYMENT/ADJUSTMENT stays positive) —
    // editing only changes magnitude, never the transaction's fundamental direction.
    entry.amount = entry.amount < 0 ? -parsedAmount : parsedAmount;
  }
  if (paymentMethod !== undefined) entry.paymentMethod = paymentMethod || null;
  if (reference !== undefined) entry.reference = reference || null;
  if (note !== undefined) entry.note = note || null;
  if (transactionDate !== undefined) entry.transactionDate = transactionDate;

  await entry.save({ transaction });

  if (bankPayments !== undefined) {
    await syncBankPayments(entry, entry.paymentMethod, bankPayments, Math.abs(parseFloat(entry.amount)), { transaction });
  }

  return entry;
};

// Finds the ledger entry mirroring a specific Payment row (see the `paymentId` column) — used by
// order.service.js#updatePayment/deletePayment to keep the two in sync when a Sale's payment
// history is edited directly. Returns null for a Payment row that predates the column, or one
// that was never linked to a customer (no ledger entry created for it in the first place).
const findEntryByPaymentId = async (paymentId, { transaction } = {}) => {
  return CustomerLedgerEntry.findOne({ where: { paymentId }, transaction, lock: !!transaction });
};

// Hard delete — Admin-only, enforced by the controller. Financial correction here is by editing
// the entry (updateEntry) beforehand if needed; deleting permanently removes the row and its
// amount simply drops out of every future SUM().
const deleteEntry = async ({ entryId }, { transaction } = {}) => {
  const entry = await CustomerLedgerEntry.findByPk(entryId, { transaction, lock: !!transaction });
  if (!entry) {
    const err = new Error("Ledger entry not found");
    err.statusCode = 404;
    throw err;
  }

  const snapshot = entry.toJSON();
  await entry.destroy({ transaction });
  return snapshot;
};

// Account → Debited: one row per customer. `status` selects which bucket:
// - "PENDING" (default) — balance < 0.
// - "SETTLED" — every other customer with ledger history (balance >= 0, i.e. Settled ∪ Advance)
//   — the spec's Settled/History view; folding Advance in here too since the spec's Pending/
//   Settled model doesn't have a third bucket, and "not currently owing" is the least-surprising
//   read of "Settled" for that case.
// Both buckets list the latest transaction date first.
// `startDate`/`endDate` narrow WHICH customers are included (only those with a ledger entry
// dated inside the range) — the balance shown is always the true, full-history running total
// (never range-limited), matching the ledger's "balance never resets" rule.
const getDebtors = async ({ search, startDate, endDate, page, limit, status } = {}) => {
  const balanceRows = await CustomerLedgerEntry.findAll({
    attributes: [
      "customerId",
      [sequelize.fn("SUM", sequelize.col("amount")), "total"],
      [sequelize.fn("MAX", sequelize.col("transactionDate")), "lastTransactionDate"],
    ],
    group: ["customerId"],
    raw: true,
  });

  const balanceMap = new Map(balanceRows.map((row) => [row.customerId, getBalanceStatus(row.total)]));
  const lastTransactionMap = new Map(balanceRows.map((row) => [row.customerId, row.lastTransactionDate]));

  const wantSettled = (status || "PENDING").toUpperCase() === "SETTLED";
  let matchedIds = wantSettled
    ? balanceRows.filter((row) => parseFloat(row.total) >= 0).map((row) => row.customerId)
    : balanceRows.filter((row) => parseFloat(row.total) < 0).map((row) => row.customerId);

  if ((startDate || endDate) && matchedIds.length > 0) {
    const dateWhere = {};
    if (startDate) dateWhere[Op.gte] = startDate;
    if (endDate) dateWhere[Op.lte] = endDate;

    const activeRows = await CustomerLedgerEntry.findAll({
      where: { customerId: { [Op.in]: matchedIds }, transactionDate: dateWhere },
      attributes: ["customerId"],
      group: ["customerId"],
      raw: true,
    });
    const activeIds = new Set(activeRows.map((row) => row.customerId));
    matchedIds = matchedIds.filter((id) => activeIds.has(id));
  }

  const pageNum = parseInt(page, 10) || 1;
  const limitNum = parseInt(limit, 10) || 10;

  if (matchedIds.length === 0) {
    return { customers: [], page: pageNum, limit: limitNum, total: 0, totalPages: 1 };
  }

  const where = { id: { [Op.in]: matchedIds } };
  if (search && search.trim()) {
    const s = `%${search.trim()}%`;
    where[Op.or] = [{ name: { [Op.like]: s } }, { phone: { [Op.like]: s } }];
  }

  const matches = await Customer.findAll({ where, attributes: ["id", "name", "phone", "city"] });

  const withBalance = matches.map((customer) => ({
    ...customer.toJSON(),
    balance: balanceMap.get(customer.id),
    lastTransactionDate: lastTransactionMap.get(customer.id) || null,
  }));

  // Latest transaction date first; id breaks same-date ties so pages stay stable.
  withBalance.sort((a, b) => String(b.lastTransactionDate || "").localeCompare(String(a.lastTransactionDate || "")) || a.id - b.id);

  const offset = (pageNum - 1) * limitNum;
  const pageOfCustomers = withBalance.slice(offset, offset + limitNum);

  // Attach each page row's own manually-added debit (if any), so the Debited main table knows
  // whether to show its Edit action and what to pre-fill it with — only queried for the current
  // page, not every matched debtor. A customer could in theory pick up more than one MANUAL_DEBIT
  // row over time; the most recent one is "the" editable record (see recordManualDebit above).
  const pageIds = pageOfCustomers.map((c) => c.id);
  const manualDebitRows = pageIds.length
    ? await CustomerLedgerEntry.findAll({
        where: { customerId: { [Op.in]: pageIds }, type: "MANUAL_DEBIT" },
        order: [["transactionDate", "DESC"], ["createdAt", "DESC"]],
        raw: true,
      })
    : [];
  // Purchase/paid/settled totals cover the current cycle only — see getLedgerCycles.
  const cycles = await getLedgerCycles(pageIds);

  // Only a record from the current cycle is editable — an already settled one is history.
  const manualDebitMap = new Map();
  for (const row of manualDebitRows) {
    const ledger = cycles.get(row.customerId);
    if (ledger?.byEntryId.get(row.id) !== ledger?.current) continue;
    if (!manualDebitMap.has(row.customerId)) manualDebitMap.set(row.customerId, row);
  }

  const customers = pageOfCustomers.map((c) => {
    const manualDebitRow = manualDebitMap.get(c.id);
    const ledger = cycles.get(c.id);
    const cycle = ledger?.current;
    const totalPurchase = cycle?.purchase || 0;
    // Derived from the authoritative balance, so Total - Paid always equals the outstanding.
    const outstanding = Math.max(0, -c.balance.amount);
    return {
      ...c,
      totalPurchase,
      totalPaid: Math.max(0, totalPurchase - outstanding),
      totalSettled: cycle?.settled || 0,
      settledByPayment: !!ledger?.paidOffEntryIds.has(ledger.lastEntryId),
      manualDebitEntry: manualDebitRow
        ? {
            id: manualDebitRow.id,
            amount: Math.abs(parseFloat(manualDebitRow.amount) || 0),
            transactionDate: manualDebitRow.transactionDate,
            reference: manualDebitRow.reference,
            note: manualDebitRow.note,
          }
        : null,
    };
  });

  return {
    customers,
    page: pageNum,
    limit: limitNum,
    total: withBalance.length,
    totalPages: Math.max(1, Math.ceil(withBalance.length / limitNum)),
  };
};

// Total Receivable = sum of every customer's outstanding (negative) balance, i.e. the same
// "Pending" bucket getDebtors lists, collapsed to one number for the Accounts dashboard KPI.
const getReceivableTotal = async () => {
  const balanceRows = await CustomerLedgerEntry.findAll({
    attributes: ["customerId", [sequelize.fn("SUM", sequelize.col("amount")), "total"]],
    group: ["customerId"],
    raw: true,
  });

  let totalReceivable = 0;
  let debtorCount = 0;
  for (const row of balanceRows) {
    const total = parseFloat(row.total) || 0;
    if (total < 0) {
      totalReceivable += -total;
      debtorCount += 1;
    }
  }

  return { totalReceivable, debtorCount };
};

// Removes the (single) SALE entry linked to a sale, if any — used when a sale is cancelled so
// its debit no longer counts against the customer's balance. A no-op if the sale never had a
// customer (no ledger entries were ever created for it).
const removeSaleDebit = async (saleId, { transaction } = {}) => {
  const entry = await CustomerLedgerEntry.findOne({
    where: { saleId, type: "SALE" },
    transaction,
    lock: !!transaction,
  });
  if (!entry) return null;

  await entry.destroy({ transaction });
  return entry;
};

module.exports = {
  getBalanceStatus,
  getCustomerBalance,
  getCustomerBalances,
  getLedgerCycles,
  recordSaleDebit,
  updateSaleDebit,
  syncSaleLedger,
  recordPayment,
  recordAdjustment,
  recordManualDebit,
  recordDiscount,
  settleAdvance,
  getCustomerLedger,
  findEntryByPaymentId,
  updateEntry,
  deleteEntry,
  removeSaleDebit,
  getDebtors,
  getReceivableTotal,
};
