const { Op } = require("sequelize");
const sequelize = require("../config/db");
const { AccountEntry, DailyAccountBalance } = require("../models");

const toAmount = (value) => Math.round((parseFloat(value) || 0) * 100) / 100;

const addDays = (dateStr, days) => {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

// Latest existing row strictly before `date`, or 0 if this is the first-ever record.
const getPreviousClosing = async (date, { transaction } = {}) => {
  const previous = await DailyAccountBalance.findOne({
    where: { date: { [Op.lt]: date } },
    order: [["date", "DESC"]],
    transaction,
  });
  return previous ? toAmount(previous.closingBalance) : 0;
};

// Recomputes one day from account_entries. Returns true when the day's closingBalance changed
// (or the row was just created) — the only value the next day depends on, so recalculateDay
// cascades forward only then. Moving an entry to/from Personal shifts its amount between
// totalIn/Out and personalIn/Out on the same day, leaving closingBalance unchanged, so it never
// cascades.
const recalculateOne = async (date, transaction) => {
  // unscoped(): personal entries are excluded from AccountEntry's defaultScope, but they're real
  // money through the bank/cash drawer, so they're summed here into personalIn/personalOut.
  const sums = await AccountEntry.unscoped().findAll({
    // Only APPROVED rows count — a PENDING Expense must not affect the balance until an Admin
    // approves it (see accountEntry.model.js#status).
    where: { entryDate: date, status: "APPROVED" },
    attributes: ["entryType", "isPersonal", [sequelize.fn("SUM", sequelize.col("amount")), "total"]],
    group: ["entryType", "isPersonal"],
    raw: true,
    transaction,
  });

  let totalIn = 0;
  let totalOut = 0;
  let personalIn = 0;
  let personalOut = 0;
  for (const row of sums) {
    const personal = Boolean(Number(row.isPersonal));
    if (row.entryType === "INCOME") {
      if (personal) personalIn = toAmount(row.total);
      else totalIn = toAmount(row.total);
    } else if (row.entryType === "EXPENSE") {
      if (personal) personalOut = toAmount(row.total);
      else totalOut = toAmount(row.total);
    }
  }

  const opening = await getPreviousClosing(date, { transaction });
  const closing = toAmount(opening + totalIn - totalOut + personalIn - personalOut);

  const existing = await DailyAccountBalance.findOne({
    where: { date },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });

  if (!existing) {
    await DailyAccountBalance.create(
      { date, openingBalance: opening, totalIn, totalOut, personalIn, personalOut, closingBalance: closing },
      { transaction }
    );
    return true;
  }

  const closingChanged = toAmount(existing.closingBalance) !== closing;
  const rowChanged =
    closingChanged ||
    toAmount(existing.openingBalance) !== opening ||
    toAmount(existing.totalIn) !== totalIn ||
    toAmount(existing.totalOut) !== totalOut ||
    toAmount(existing.personalIn) !== personalIn ||
    toAmount(existing.personalOut) !== personalOut;
  if (rowChanged) {
    existing.openingBalance = opening;
    existing.totalIn = totalIn;
    existing.totalOut = totalOut;
    existing.personalIn = personalIn;
    existing.personalOut = personalOut;
    existing.closingBalance = closing;
    await existing.save({ transaction });
  }

  return closingChanged;
};

/**
 * Recomputes a single day's Income/Expense totals and opening/closing balance, then cascades
 * forward to the next day ONLY if a row for it already exists (a future day with no activity
 * yet has nothing to cascade into — it will pick up the right opening balance the first time
 * it is itself recalculated). Safe to call repeatedly/concurrently: the unique index on `date`
 * plus a per-call transaction + row lock prevent duplicate rows or lost updates.
 */
const recalculateDay = async (date, { transaction: outerTransaction } = {}) => {
  const cascade = async (transaction) => {
    let cursor = date;
    // Bounded by existing rows only — never manufactures balance rows for days with no activity.
    // eslint-disable-next-line no-constant-condition
    while (true) {
      const changed = await recalculateOne(cursor, transaction);
      if (!changed) break;
      const nextDate = addDays(cursor, 1);
      const nextExists = await DailyAccountBalance.findOne({ where: { date: nextDate }, transaction });
      if (!nextExists) break;
      cursor = nextDate;
    }
  };

  if (outerTransaction) {
    await cascade(outerTransaction);
    return;
  }
  await sequelize.transaction((transaction) => cascade(transaction));
};

module.exports = { recalculateDay, getPreviousClosing };
