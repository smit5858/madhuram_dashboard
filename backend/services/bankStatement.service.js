const { QueryTypes } = require("sequelize");
const sequelize = require("../config/db");
const { BankAccount } = require("../models");
const { businessDateSql, getTodayIST } = require("../helper/businessDate");
const logger = require("../helper/logger");
const { BUSINESS_ENTRY_SQL, PERSONAL_ENTRY_SQL } = require("../helper/personalScope");

/**
 * Bank Statement: a read-only view of APPROVED Income (money in) and APPROVED Expenses (money
 * out) split by the account the money moved through.
 * Nothing is stored. Every figure comes from one SQL "lines" query (buildLinesSql), which turns
 * each Income row into one or more (account, amount, date) lines:
 *
 *  A. Income rows that carry their own bankAccountId, or aren't Sale/Customer-Ledger synced
 *     (manual entries, courier, ...): one line for the whole amount. Account: that bank if
 *     set, else Cash when paymentMethod = 'Cash', else Unassigned.
 *     A Return / Exchange payment has its own Income / Expense row (referenceType 'salePayment',
 *     sale_payments.separateEntry = 1), so it comes through here / F and is left out of B and C.
 *  B. Sale-synced rows: one line per sale_payments row, dated by the IST date of the
 *     payment (helper/businessDate.js#businessDateSql), so a later instalment shows on the day
 *     it was received rather than on the sale date. Account: payment's bank, else Cash for a
 *     Cash payment, else Unassigned.
 *  C. Sale-synced rows: whatever part of the Income amount the payments don't account for
 *     (legacy sales recorded before sale_payments existed), on the Income row's date. Cash when
 *     the sale's method is Cash, else Unassigned.
 *  D. Customer-Ledger-synced rows: one line per ledger_entry_bank_accounts split.
 *  E. Customer-Ledger-synced rows: the unsplit remainder (Cash payments, legacy UPI/Card).
 *  F. Expense rows: one line each, as a NEGATIVE amount. Account: its bank if set, else Cash
 *     when paymentMethod = 'Cash', else Unassigned.
 *
 * Personal entries (Account → Personal, isPersonal = 1) stay in: the money really moved through
 * that bank/cash drawer, so balances must keep matching the real bank. They are always manual
 * entries, so they only ever come through branches A and F, where every detail (party,
 * category, method, notes, entry id/link) is blanked in SQL — the line shows only date, amount,
 * direction and account, labelled "Personal". Blanking in SQL (not in JS) also keeps them out of
 * search matches and exports.
 *
 * Every line carries entryType ('INCOME' / 'EXPENSE') and a signed amount, so any SUM over
 * lines is a net balance (money in − money out).
 *
 * B+C and D+E always add up to the Income row's amount, so the grand income total over all
 * time equals the Income total (see logReconciliation).
 *
 * Account keys: a bank's id as a string, "cash" or "unassigned".
 */

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const PAYMENT_BUSINESS_DATE = businessDateSql("p.createdAt");
const APPROVED_INCOME = "a.entryType = 'INCOME' AND a.status = 'APPROVED'";
const APPROVED_EXPENSE = "a.entryType = 'EXPENSE' AND a.status = 'APPROVED'";
const TOLERANCE = 0.005;

const badRequest = (message) => Object.assign(new Error(message), { statusCode: 400 });
const notFound = (message) => Object.assign(new Error(message), { statusCode: 404 });

const toAmount = (value) => Math.round((parseFloat(value) || 0) * 100) / 100;

const addDays = (dateStr, days) => {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

// Midnight IST at the end of `dateStr` as a UTC DATETIME string, i.e. where that day ends.
const businessDayEndUtc = (dateStr) => `${dateStr} 18:30:00`;

// A branch A/F column that must not reveal anything about a personal entry.
const hideIfPersonal = (expr) => `CASE WHEN ${PERSONAL_ENTRY_SQL} THEN NULL ELSE ${expr} END`;

const accountKeySql = (bankColumn, methodColumn) =>
  `CASE WHEN ${bankColumn} IS NOT NULL THEN CAST(${bankColumn} AS CHAR) WHEN ${methodColumn} = 'Cash' THEN 'cash' ELSE 'unassigned' END`;

/**
 * Builds the UNION ALL of every statement line within [from, to] (both YYYY-MM-DD; `from` may
 * be null for "from the beginning"). The date bounds sit inside each branch so every branch
 * can use its own date index. Uses the :from / :to / :fromTs / :toTs replacements returned
 * alongside.
 */
const buildLinesSql = ({ from, to }, { fromOpeningDates = true } = {}) => {
  const replacements = { to, toTs: businessDayEndUtc(to) };
  const entryDateCond = from ? "a.entryDate BETWEEN :from AND :to" : "a.entryDate <= :to";
  // Date D covers createdAt from 00:00 IST on D up to the end of D in IST. The createdAt bounds
  // use the index; the exact date check then trims the edges.
  let paymentDateCond = `p.createdAt < :toTs AND ${PAYMENT_BUSINESS_DATE} <= :to`;
  if (from) {
    replacements.from = from;
    replacements.fromTs = businessDayEndUtc(addDays(from, -1));
    paymentDateCond = `p.createdAt >= :fromTs AND ${paymentDateCond} AND ${PAYMENT_BUSINESS_DATE} >= :from`;
  }

  const salePaid = "COALESCE((SELECT SUM(p2.amount) FROM sale_payments p2 WHERE p2.saleId = a.referenceId AND p2.separateEntry = 0), 0)";
  const ledgerSplit = "COALESCE((SELECT SUM(l2.amount) FROM ledger_entry_bank_accounts l2 WHERE l2.ledgerEntryId = a.referenceId), 0)";

  // Column order must be identical in every branch.
  const sql = `
    SELECT 'A' AS branch, 'INCOME' AS entryType, a.id AS lineId, a.entryDate AS date, a.createdAt AS ts,
      ${accountKeySql("a.bankAccountId", "a.paymentMethod")} AS accountKey,
      a.amount AS amount, ${hideIfPersonal("a.id")} AS incomeId,
      CASE WHEN ${PERSONAL_ENTRY_SQL} THEN 'personal'
        WHEN a.referenceType IN ('sale', 'customerLedgerEntry') THEN a.referenceType ELSE 'income' END AS sourceType,
      CASE WHEN ${PERSONAL_ENTRY_SQL} THEN NULL
        WHEN a.referenceType IN ('sale', 'customerLedgerEntry') THEN a.referenceId ELSE a.id END AS sourceId,
      ${hideIfPersonal("a.customerId")} AS customerId, ${hideIfPersonal("a.customerName")} AS customerName,
      ${hideIfPersonal("a.customerPhone")} AS customerPhone, NULL AS reference, ${hideIfPersonal("a.paymentMethod")} AS method,
      CASE WHEN ${PERSONAL_ENTRY_SQL} THEN 'Personal' ELSE a.category END AS category,
      ${hideIfPersonal("a.productName")} AS productName, ${hideIfPersonal("a.description")} AS notes
    FROM account_entries a
    WHERE ${APPROVED_INCOME} AND ${entryDateCond}
      AND (a.bankAccountId IS NOT NULL OR a.referenceType IS NULL OR a.referenceType NOT IN ('sale', 'customerLedgerEntry'))

    UNION ALL
    SELECT 'B', 'INCOME', p.id, ${PAYMENT_BUSINESS_DATE}, p.createdAt,
      ${accountKeySql("p.bankAccountId", "p.method")},
      p.amount, a.id, 'sale', a.referenceId,
      a.customerId, a.customerName, a.customerPhone, p.transactionRef, p.method,
      a.category, a.productName, p.notes
    FROM sale_payments p
    JOIN account_entries a ON a.referenceType = 'sale' AND a.referenceId = p.saleId
    WHERE ${APPROVED_INCOME} AND a.bankAccountId IS NULL AND p.separateEntry = 0 AND ${paymentDateCond}

    UNION ALL
    SELECT 'C', 'INCOME', a.id, a.entryDate, a.createdAt,
      CASE WHEN a.paymentMethod = 'Cash' THEN 'cash' ELSE 'unassigned' END,
      a.amount - ${salePaid}, a.id, 'sale', a.referenceId,
      a.customerId, a.customerName, a.customerPhone, NULL, a.paymentMethod,
      a.category, a.productName, a.description
    FROM account_entries a
    WHERE ${APPROVED_INCOME} AND a.referenceType = 'sale' AND a.bankAccountId IS NULL AND ${entryDateCond}
      AND ABS(a.amount - ${salePaid}) >= ${TOLERANCE}

    UNION ALL
    SELECT 'D', 'INCOME', l.id, a.entryDate, a.createdAt,
      CAST(l.bankAccountId AS CHAR),
      l.amount, a.id, 'customerLedgerEntry', a.referenceId,
      a.customerId, a.customerName, a.customerPhone, cle.reference, a.paymentMethod,
      a.category, a.productName, cle.note
    FROM account_entries a
    JOIN ledger_entry_bank_accounts l ON l.ledgerEntryId = a.referenceId
    LEFT JOIN customer_ledger_entries cle ON cle.id = a.referenceId
    WHERE ${APPROVED_INCOME} AND a.referenceType = 'customerLedgerEntry' AND a.bankAccountId IS NULL AND ${entryDateCond}

    UNION ALL
    SELECT 'E', 'INCOME', a.id, a.entryDate, a.createdAt,
      CASE WHEN a.paymentMethod = 'Cash' THEN 'cash' ELSE 'unassigned' END,
      a.amount - ${ledgerSplit}, a.id, 'customerLedgerEntry', a.referenceId,
      a.customerId, a.customerName, a.customerPhone, cle.reference, a.paymentMethod,
      a.category, a.productName, cle.note
    FROM account_entries a
    LEFT JOIN customer_ledger_entries cle ON cle.id = a.referenceId
    WHERE ${APPROVED_INCOME} AND a.referenceType = 'customerLedgerEntry' AND a.bankAccountId IS NULL AND ${entryDateCond}
      AND ABS(a.amount - ${ledgerSplit}) >= ${TOLERANCE}

    UNION ALL
    SELECT 'F', 'EXPENSE', a.id, a.entryDate, a.createdAt,
      ${accountKeySql("a.bankAccountId", "a.paymentMethod")},
      -a.amount, ${hideIfPersonal("a.id")}, CASE WHEN ${PERSONAL_ENTRY_SQL} THEN 'personal' ELSE 'expense' END, ${hideIfPersonal("a.id")},
      ${hideIfPersonal("a.customerId")}, ${hideIfPersonal("a.customerName")}, ${hideIfPersonal("a.customerPhone")}, NULL,
      ${hideIfPersonal("a.paymentMethod")},
      CASE WHEN ${PERSONAL_ENTRY_SQL} THEN 'Personal' ELSE a.category END, ${hideIfPersonal("a.productName")},
      ${hideIfPersonal("a.description")}
    FROM account_entries a
    WHERE ${APPROVED_EXPENSE} AND ${entryDateCond}`;

  if (!fromOpeningDates) return { sql, replacements };

  // The statement starts at each account's opening-balance date: lines dated before it are left
  // out everywhere (lists, totals, exports). Nothing is deleted; Income / Expense / customer
  // ledger keep every row. Unassigned has no date of its own, so it starts at the earliest one
  // set on any account. A bank row that no longer exists keeps all its lines.
  const startsSql = `
    SELECT u.* FROM (${sql}) u
    LEFT JOIN bank_accounts sba ON (u.accountKey = 'cash' AND sba.accountType = 'CASH')
      OR (u.accountKey NOT IN ('cash', 'unassigned') AND sba.id = CAST(u.accountKey AS UNSIGNED))
    WHERE CASE
      WHEN u.accountKey = 'unassigned' THEN
        u.date >= COALESCE((SELECT MIN(b2.openingBalanceDate) FROM bank_accounts b2), u.date)
      ELSE sba.openingBalanceDate IS NULL OR u.date >= sba.openingBalanceDate
    END`;
  return { sql: startsSql, replacements };
};

const query = (sql, replacements) => sequelize.query(sql, { replacements, type: QueryTypes.SELECT });

/** Validates ?from=&to= (default: today in IST). */
const parseRange = ({ from, to } = {}) => {
  const today = getTodayIST();
  const range = { from: from || today, to: to || from || today };
  for (const value of [range.from, range.to]) {
    if (!DATE_ONLY.test(value) || Number.isNaN(Date.parse(value))) throw badRequest("Dates must be valid (YYYY-MM-DD)");
  }
  if (range.from > range.to) throw badRequest("'from' date must be on or before 'to' date");
  return range;
};

const accountLabel = (account) => {
  const last4 = account.accountNumber ? String(account.accountNumber).slice(-4) : null;
  return { name: account.bankName, last4, label: last4 ? `${account.bankName} (XX${last4})` : account.bankName };
};

const loadAccounts = async () => {
  const rows = await BankAccount.findAll({
    attributes: ["id", "bankName", "accountNumber", "isActive", "accountType", "openingBalance", "openingBalanceDate"],
    order: [["bankName", "ASC"]],
    raw: true,
  });
  const cash = rows.find((r) => r.accountType === "CASH") || null;
  const banks = rows.filter((r) => r.accountType === "BANK");
  return { banks, cash };
};

/**
 * Opening balance per account key at the start of `from`: openingBalance + every line from
 * openingBalanceDate (or the beginning, when it's null) to the day before `from`. Lines dated
 * before openingBalanceDate are ignored. Unassigned is not a real account, so it has no
 * opening balance.
 */
const getOpeningBalances = async (from, { banks, cash }) => {
  const { sql, replacements } = buildLinesSql({ from: null, to: addDays(from, -1) });
  const rows = await query(
    `SELECT l.accountKey, SUM(l.amount) AS total
     FROM (${sql}) l
     JOIN bank_accounts ba ON ba.id = CASE WHEN l.accountKey = 'cash' THEN :cashId ELSE CAST(l.accountKey AS UNSIGNED) END
     WHERE l.accountKey <> 'unassigned' AND (ba.openingBalanceDate IS NULL OR l.date >= ba.openingBalanceDate)
     GROUP BY l.accountKey`,
    { ...replacements, cashId: cash ? cash.id : 0 }
  );
  const prior = new Map(rows.map((r) => [r.accountKey, toAmount(r.total)]));

  const opening = new Map();
  for (const bank of banks) opening.set(String(bank.id), toAmount(toAmount(bank.openingBalance) + (prior.get(String(bank.id)) || 0)));
  if (cash) opening.set("cash", toAmount(toAmount(cash.openingBalance) + (prior.get("cash") || 0)));
  return opening;
};

/**
 * Dev-only check that the statement's grand total matches the Income total. Both sides include
 * personal income on purpose (the statement keeps it so bank balances stay real; this raw SQL
 * doesn't apply the business filter), so they still reconcile. Sale instalments
 * are dated by payment date here but by sale date in Income, so a date range can legitimately
 * differ. Over all time the two must match exactly, and a mismatch there is a real bug.
 */
const logReconciliation = async (range, statementTotal) => {
  if (process.env.NODE_ENV === "production") return;
  try {
    const incomeTotal = async (where) => {
      const [row] = await query(
        `SELECT COALESCE(SUM(a.amount), 0) AS total FROM account_entries a WHERE ${APPROVED_INCOME} ${where}`,
        range
      );
      return toAmount(row.total);
    };
    const rangeIncome = await incomeTotal("AND a.entryDate BETWEEN :from AND :to");
    if (Math.abs(rangeIncome - statementTotal) < TOLERANCE) return;

    const farFuture = "9999-12-31";
    // Every line, ignoring opening-balance dates, so it can be compared with the whole Income total.
    const { sql, replacements } = buildLinesSql({ from: null, to: farFuture }, { fromOpeningDates: false });
    const [allLines] = await query(`SELECT COALESCE(SUM(l.amount), 0) AS total FROM (${sql}) l WHERE l.entryType = 'INCOME'`, replacements);
    const allIncome = await incomeTotal("");
    if (Math.abs(toAmount(allLines.total) - allIncome) >= TOLERANCE) {
      logger.warn(
        `[bank-statement] all-time total ${toAmount(allLines.total)} != Income total ${allIncome}: an Income row is not mapped to exactly one set of lines`
      );
    } else {
      logger.info(
        `[bank-statement] ${range.from}..${range.to}: statement ${statementTotal} vs Income ${rangeIncome}; all-time totals match, so the gap is sale instalments dated by payment date`
      );
    }
  } catch (err) {
    logger.warn(`[bank-statement] reconciliation check failed: ${err.message}`);
  }
};

/**
 * GET /bank-statement/summary: one row per bank, Cash, and Unassigned (only when it has
 * entries in range), plus the grand total and the pending (not yet approved) Income that the
 * figures leave out.
 */
const getSummary = async (params) => {
  const range = parseRange(params);
  const accounts = await loadAccounts();
  const { sql, replacements } = buildLinesSql(range);

  const [received, opening, [pending]] = await Promise.all([
    query(
      `SELECT l.accountKey, COUNT(*) AS entries,
         COALESCE(SUM(CASE WHEN l.entryType = 'INCOME' THEN l.amount END), 0) AS received,
         COALESCE(SUM(CASE WHEN l.entryType = 'EXPENSE' THEN -l.amount END), 0) AS paid
       FROM (${sql}) l GROUP BY l.accountKey`,
      replacements
    ),
    getOpeningBalances(range.from, accounts),
    query(
      `SELECT
         COALESCE(SUM(a.entryType = 'INCOME'), 0) AS incomeEntries,
         COALESCE(SUM(CASE WHEN a.entryType = 'INCOME' THEN a.amount END), 0) AS incomeTotal,
         COALESCE(SUM(a.entryType = 'EXPENSE'), 0) AS expenseEntries,
         COALESCE(SUM(CASE WHEN a.entryType = 'EXPENSE' THEN a.amount END), 0) AS expenseTotal
       FROM account_entries a
       WHERE a.status = 'PENDING' AND ${BUSINESS_ENTRY_SQL} AND a.entryDate BETWEEN :from AND :to`,
      range
    ),
  ]);
  const receivedByKey = new Map(
    received.map((r) => [r.accountKey, { entries: Number(r.entries), received: toAmount(r.received), paid: toAmount(r.paid) }])
  );

  const buildRow = (key, account, type) => {
    const got = receivedByKey.get(key) || { entries: 0, received: 0, paid: 0 };
    receivedByKey.delete(key);
    const openingBalance = opening.get(key) || 0;
    // The opening balance saved in Manage Bank Account Details, and what earlier entries add on
    // top of it before `from`, so the UI can explain e.g. "₹0 set + ₹8,000 brought forward".
    const savedOpeningBalance = account ? toAmount(account.openingBalance) : 0;
    return {
      accountId: key,
      bankAccountId: account ? account.id : null,
      savedOpeningBalance,
      openingBalanceDate: account ? account.openingBalanceDate || null : null,
      broughtForward: account ? toAmount(openingBalance - savedOpeningBalance) : 0,
      accountType: type,
      ...(account ? accountLabel(account) : { name: "Unassigned", last4: null, label: "Unassigned" }),
      isActive: account ? !!account.isActive : true,
      openingBalance,
      received: got.received,
      paid: got.paid,
      currentBalance: toAmount(openingBalance + got.received - got.paid),
      entries: got.entries,
    };
  };

  const rows = accounts.banks.map((bank) => buildRow(String(bank.id), bank, "BANK"));
  if (accounts.cash) rows.push(buildRow("cash", accounts.cash, "CASH"));
  const unassigned = buildRow("unassigned", null, "UNASSIGNED");

  // Lines still pointing at a bank row that no longer exists stay in the totals so the grand
  // total always matches Income, but they get no row of their own.
  let orphan = { entries: 0, received: 0, paid: 0 };
  for (const value of receivedByKey.values()) {
    orphan = {
      entries: orphan.entries + value.entries,
      received: toAmount(orphan.received + value.received),
      paid: toAmount(orphan.paid + value.paid),
    };
  }

  const sum = (field) => toAmount(rows.reduce((acc, r) => acc + r[field], 0));
  const total = {
    openingBalance: sum("openingBalance"),
    received: toAmount(sum("received") + unassigned.received + orphan.received),
    paid: toAmount(sum("paid") + unassigned.paid + orphan.paid),
    entries: rows.reduce((acc, r) => acc + r.entries, 0) + unassigned.entries + orphan.entries,
  };
  total.currentBalance = toAmount(total.openingBalance + total.received - total.paid);

  await logReconciliation(range, total.received);

  return {
    range,
    // Only active accounts get a row. An inactive account's money still counts in `total` (like
    // orphan lines above), so the grand total keeps matching Income.
    accounts: rows.filter((r) => r.isActive),
    unassigned: unassigned.entries > 0 ? unassigned : null,
    total,
    // Income / expenses still waiting for Admin approval in the range — not counted above.
    pending: { entries: Number(pending.incomeEntries), total: toAmount(pending.incomeTotal) },
    pendingExpense: { entries: Number(pending.expenseEntries), total: toAmount(pending.expenseTotal) },
  };
};

/** Resolves :accountId ("cash" | "unassigned" | "all" | a bank id) to its key and display info. */
const resolveAccount = async (accountId) => {
  const id = String(accountId || "").toLowerCase();
  if (id === "all") return { key: null, accountType: "ALL", name: "All Accounts", last4: null, label: "All Accounts" };
  if (id === "unassigned") return { key: "unassigned", accountType: "UNASSIGNED", name: "Unassigned", last4: null, label: "Unassigned" };

  const where = id === "cash" ? { accountType: "CASH" } : /^\d+$/.test(id) ? { id: Number(id) } : null;
  if (!where) throw notFound("Account not found");
  const account = await BankAccount.findOne({ where, raw: true });
  if (!account) throw notFound("Account not found");
  const isCash = account.accountType === "CASH";
  return { key: isCash ? "cash" : String(account.id), accountType: account.accountType, ...accountLabel(account) };
};

/**
 * One account's statement for [from, to]: opening balance, lines with a running balance and
 * closing balance. The running balance is a window SUM over every line in the range, worked
 * out before search and pagination, so page 2 carries on from page 1 and a search result
 * still shows the true balance after each entry. `paginate: false` returns every matching
 * line (export).
 */
const getStatement = async (accountId, params, { paginate = true } = {}) => {
  const range = parseRange(params);
  const account = await resolveAccount(accountId);
  const accounts = await loadAccounts();
  const opening = await getOpeningBalances(range.from, accounts);
  const openingBalance =
    account.key === null
      ? toAmount([...opening.values()].reduce((acc, v) => acc + v, 0))
      : toAmount(opening.get(account.key) || 0);

  const { sql, replacements } = buildLinesSql(range);
  const scopeCond = account.key === null ? "" : "WHERE l.accountKey = :accountKey";
  const search = params.search && String(params.search).trim();
  const searchCond = search
    ? "WHERE (r.customerName LIKE :term OR r.customerPhone LIKE :term OR r.reference LIKE :term OR r.receiptNo LIKE :term)"
    : "";

  const ranked = `
    SELECT l.*, CONCAT(IF(l.entryType = 'EXPENSE', 'EXP-', 'INC-'), LPAD(l.incomeId, GREATEST(5, CHAR_LENGTH(l.incomeId)), '0')) AS receiptNo,
      CAST(:openingBalance AS DECIMAL(14, 2)) + SUM(l.amount) OVER (
        ORDER BY l.date, l.ts, l.branch, l.lineId ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
      ) AS runningBalance
    FROM (${sql}) l ${scopeCond}`;
  const allReplacements = {
    ...replacements,
    accountKey: account.key,
    openingBalance: openingBalance.toFixed(2),
    term: search ? `%${search}%` : null,
  };

  const pageNum = Math.max(parseInt(params.page, 10) || 1, 1);
  const limitNum = Math.min(Math.max(parseInt(params.limit, 10) || 10, 1), 100);
  const pageSql = paginate ? `LIMIT ${limitNum} OFFSET ${(pageNum - 1) * limitNum}` : "";

  const [[totals], rows] = await Promise.all([
    query(
      `SELECT COUNT(*) AS entries,
         COALESCE(SUM(CASE WHEN r.entryType = 'INCOME' THEN r.amount END), 0) AS received,
         COALESCE(SUM(CASE WHEN r.entryType = 'EXPENSE' THEN -r.amount END), 0) AS paid,
         SUM(${search ? "CASE WHEN (r.customerName LIKE :term OR r.customerPhone LIKE :term OR r.reference LIKE :term OR r.receiptNo LIKE :term) THEN 1 ELSE 0 END" : "1"}) AS matched
       FROM (${ranked}) r`,
      allReplacements
    ),
    // Newest first. runningBalance was already computed chronologically in `ranked`, so each row
    // still shows the balance right after that entry.
    query(
      `SELECT r.* FROM (${ranked}) r ${searchCond} ORDER BY r.date DESC, r.ts DESC, r.branch DESC, r.lineId DESC ${pageSql}`,
      allReplacements
    ),
  ]);

  const received = toAmount(totals.received);
  const paid = toAmount(totals.paid);
  const matched = Number(totals.matched) || 0;

  // Display name per accountKey, for the All Accounts "Account" column.
  const accountLabels = { unassigned: "Unassigned" };
  for (const bank of accounts.banks) accountLabels[String(bank.id)] = accountLabel(bank).label;
  if (accounts.cash) accountLabels.cash = accountLabel(accounts.cash).label;

  return {
    account: { accountId: account.key || "all", accountType: account.accountType, name: account.name, last4: account.last4, label: account.label },
    accountLabels,
    range,
    openingBalance,
    received,
    paid,
    entries: Number(totals.entries) || 0,
    closingBalance: toAmount(openingBalance + received - paid),
    rows: rows.map((r) => ({
      lineId: `${r.branch}${r.lineId}`,
      entryType: r.entryType,
      date: r.date,
      receiptNo: r.receiptNo,
      reference: r.reference,
      // The Income entry, or for an expense line the Expense entry (same account_entries id).
      incomeId: r.incomeId,
      sourceType: r.sourceType,
      sourceId: r.sourceId,
      // Account → Personal line: amount/date/account only, every detail above is null.
      isPersonal: r.sourceType === "personal",
      customerId: r.customerId,
      customerName: r.customerName,
      customerPhone: r.customerPhone,
      method: r.method,
      category: r.category,
      productName: r.productName,
      notes: r.notes,
      accountId: r.accountKey,
      // Signed: positive = money in (credit), negative = money out (debit) for an expense.
      amount: toAmount(r.amount),
      credit: r.entryType === "INCOME" ? toAmount(r.amount) : 0,
      debit: r.entryType === "EXPENSE" ? toAmount(-r.amount) : 0,
      runningBalance: toAmount(r.runningBalance),
    })),
    meta: paginate
      ? { page: pageNum, limit: limitNum, total: matched, totalPages: Math.ceil(matched / limitNum) || 1 }
      : { page: 1, limit: rows.length, total: rows.length, totalPages: 1 },
  };
};

module.exports = { getSummary, getStatement, parseRange, buildLinesSql };
