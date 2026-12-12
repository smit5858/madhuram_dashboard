const { Op } = require("sequelize");
const sequelize = require("../config/db");
const { AccountEntry, User, BankAccount, PersonalAuditLog } = require("../models");
const { checkPassword, hashPassword } = require("../helper/common");
const { generatePersonalUnlockToken, PERSONAL_UNLOCK_TTL_SECONDS } = require("../helper/token");
const { moveBlockReason } = require("../helper/personalScope");
const { recalculateDay } = require("../services/dailyBalance.service");
const { logPersonalAudit } = require("../services/personalAudit.service");
const { exportAccountEntries, formatDate } = require("../services/accountExport.service");

// Account → Personal. Personal entries are ordinary account_entries rows with isPersonal = true
// (see accountEntry.model.js): hidden from every business read by the model's defaultScope, read
// here through AccountEntry.scope("personal").
//
// Access: authorize("/account/personal", read|update) on every route; everything that shows or
// changes personal data also needs a valid unlock token (middlewares/requirePersonalUnlock.js).
// Moving an entry INTO Personal deliberately doesn't (it reveals nothing).

const ROUTE_PATH = "/account/personal";
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 15 * 60 * 1000;
const MIN_PASSWORD = 6;
const MAX_PASSWORD = 72; // bcrypt ignores bytes past 72
const MAX_NOTE = 1000;
const MAX_IDS = 200;
const ENTRY_TYPES = ["INCOME", "EXPENSE"];

const httpError = (statusCode, message, extra = {}) => Object.assign(new Error(message), { statusCode, extra });
const errorResponse = (res, err) =>
  res.status(err.statusCode || 500).json({ success: false, message: err.message, ...(err.extra || {}) });

const BANK_ACCOUNT_INCLUDE = { model: BankAccount, as: "bankAccount", attributes: ["id", "bankName", "accountNumber"] };
const ENTRY_INCLUDE = [
  BANK_ACCOUNT_INCLUDE,
  { model: User, as: "creator", attributes: ["id", "name"] },
  { model: User, as: "personalMarker", attributes: ["id", "name"] },
];

const unlockResponse = (version, userId) => ({
  unlockToken: generatePersonalUnlockToken(userId, version),
  expiresAt: Date.now() + PERSONAL_UNLOCK_TTL_SECONDS * 1000,
});

const validateNewPassword = (password, confirmPassword) => {
  if (typeof password !== "string" || password.length < MIN_PASSWORD) return `Password must be at least ${MIN_PASSWORD} characters`;
  if (password.length > MAX_PASSWORD) return `Password must be at most ${MAX_PASSWORD} characters`;
  if (password !== confirmPassword) return "Passwords do not match";
  return null;
};

const lockedUntilOf = (user) =>
  user.personalLockedUntil && new Date(user.personalLockedUntil).getTime() > Date.now() ? new Date(user.personalLockedUntil) : null;

/**
 * Checks a secret against the user's row under a row lock, counting failures toward the 5-strike
 * lockout (shared by unlock, change and forgot-password so none of them can be used to brute-force
 * around the others). `check(user)` returns true when the secret is right. On success the counter
 * resets and `onSuccess(user, t)` runs in the same transaction; its return value is returned.
 */
const verifyWithLockout = async (req, { check, failureLabel, onSuccess }) => {
  // The failure itself (counter + audit row) must persist, so it commits before we throw.
  const outcome = await sequelize.transaction(async (t) => {
    const user = await User.findByPk(req.user.id, { transaction: t, lock: t.LOCK.UPDATE });
    if (!user) throw httpError(404, "User not found");
    if (!user.personalPasswordHash) throw httpError(409, "Personal password is not set yet", { code: "PERSONAL_NOT_SET" });

    const lockedUntil = lockedUntilOf(user);
    if (lockedUntil) return { locked: lockedUntil };

    if (!check(user)) {
      const attempts = (user.personalFailedAttempts || 0) + 1;
      if (attempts >= MAX_FAILED_ATTEMPTS) {
        const until = new Date(Date.now() + LOCKOUT_MS);
        await user.update({ personalFailedAttempts: 0, personalLockedUntil: until }, { transaction: t });
        await logPersonalAudit(req, { action: "UNLOCK_FAILED", detail: `${failureLabel} (${attempts}/${MAX_FAILED_ATTEMPTS}) — locked for 15 minutes` }, t);
        return { locked: until };
      }
      await user.update({ personalFailedAttempts: attempts }, { transaction: t });
      await logPersonalAudit(req, { action: "UNLOCK_FAILED", detail: `${failureLabel} (${attempts}/${MAX_FAILED_ATTEMPTS})` }, t);
      return { wrong: MAX_FAILED_ATTEMPTS - attempts };
    }

    await user.update({ personalFailedAttempts: 0, personalLockedUntil: null }, { transaction: t });
    return { ok: await onSuccess(user, t) };
  });

  if (outcome.locked) {
    throw httpError(429, "Too many wrong attempts. Personal is locked for 15 minutes.", {
      code: "PERSONAL_LOCKED_OUT",
      lockedUntil: outcome.locked,
    });
  }
  if (outcome.wrong !== undefined) {
    throw httpError(401, `${failureLabel}. ${outcome.wrong} attempt${outcome.wrong === 1 ? "" : "s"} left.`, {
      attemptsLeft: outcome.wrong,
    });
  }
  return outcome.ok;
};

// Bumps personalTokenVersion so every unlock token issued so far is rejected.
const bumpTokenVersion = (user, t) => user.increment("personalTokenVersion", { by: 1, transaction: t }).then(() => user.reload({ transaction: t }));

// ---------------------------------------------------------------------------------------------
// Password & lock
// ---------------------------------------------------------------------------------------------

// GET /personal/status — which screen to show (set password / lock screen). No unlock needed.
exports.getStatus = async (req, res) => {
  try {
    const user = await User.findByPk(req.user.id, { attributes: ["id", "personalPasswordHash", "personalLockedUntil"] });
    if (!user) return res.status(404).json({ success: false, message: "User not found" });
    return res.status(200).json({
      success: true,
      data: {
        hasPassword: Boolean(user.personalPasswordHash),
        lockedUntil: lockedUntilOf(user),
        unlockTtlSeconds: PERSONAL_UNLOCK_TTL_SECONDS,
      },
    });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// POST /personal/password — { password, confirmPassword }. First visit only; returns an unlock token.
exports.setPassword = async (req, res) => {
  try {
    const { password, confirmPassword } = req.body || {};
    const invalid = validateNewPassword(password, confirmPassword);
    if (invalid) return res.status(400).json({ success: false, message: invalid });

    const data = await sequelize.transaction(async (t) => {
      const user = await User.findByPk(req.user.id, { transaction: t, lock: t.LOCK.UPDATE });
      if (!user) throw httpError(404, "User not found");
      if (user.personalPasswordHash) throw httpError(409, "Personal password is already set — use Change or Forgot password");
      await user.update(
        { personalPasswordHash: hashPassword(password), personalFailedAttempts: 0, personalLockedUntil: null },
        { transaction: t }
      );
      await bumpTokenVersion(user, t);
      await logPersonalAudit(req, { action: "PASSWORD_SET" }, t);
      return unlockResponse(user.personalTokenVersion, user.id);
    });

    return res.status(201).json({ success: true, message: "Personal password set", data });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// POST /personal/unlock — { password } → short-lived unlock token.
exports.unlock = async (req, res) => {
  try {
    const { password } = req.body || {};
    if (!password) return res.status(400).json({ success: false, message: "Password is required" });

    const data = await verifyWithLockout(req, {
      check: (user) => checkPassword(password, user.personalPasswordHash),
      failureLabel: "Wrong Personal password",
      onSuccess: (user) => unlockResponse(user.personalTokenVersion, user.id),
    });
    return res.status(200).json({ success: true, message: "Personal unlocked", data });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// POST /personal/lock — revokes every unlock token of this user (the "Lock" button).
exports.lock = async (req, res) => {
  try {
    await User.increment("personalTokenVersion", { by: 1, where: { id: req.user.id } });
    return res.status(200).json({ success: true, message: "Personal locked" });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// PUT /personal/password — { currentPassword, newPassword, confirmPassword }. A wrong current
// password counts toward the lockout. Revokes old tokens and returns a fresh one.
exports.changePassword = async (req, res) => {
  try {
    const { currentPassword, newPassword, confirmPassword } = req.body || {};
    if (!currentPassword) return res.status(400).json({ success: false, message: "Current Personal password is required" });
    const invalid = validateNewPassword(newPassword, confirmPassword);
    if (invalid) return res.status(400).json({ success: false, message: invalid });

    const data = await verifyWithLockout(req, {
      check: (user) => checkPassword(currentPassword, user.personalPasswordHash),
      failureLabel: "Wrong current Personal password",
      onSuccess: async (user, t) => {
        await user.update({ personalPasswordHash: hashPassword(newPassword) }, { transaction: t });
        await bumpTokenVersion(user, t);
        await logPersonalAudit(req, { action: "PASSWORD_CHANGED" }, t);
        return unlockResponse(user.personalTokenVersion, user.id);
      },
    });
    return res.status(200).json({ success: true, message: "Personal password changed", data });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// POST /personal/password/reset — { loginPassword, newPassword, confirmPassword }. "Forgot
// password": proven with the user's own LOGIN password. Personal entries are never touched.
exports.resetPassword = async (req, res) => {
  try {
    const { loginPassword, newPassword, confirmPassword } = req.body || {};
    if (!loginPassword) return res.status(400).json({ success: false, message: "Your login password is required" });
    const invalid = validateNewPassword(newPassword, confirmPassword);
    if (invalid) return res.status(400).json({ success: false, message: invalid });

    const data = await verifyWithLockout(req, {
      check: (user) => checkPassword(loginPassword, user.password),
      failureLabel: "Wrong login password on Personal reset",
      onSuccess: async (user, t) => {
        await user.update({ personalPasswordHash: hashPassword(newPassword) }, { transaction: t });
        await bumpTokenVersion(user, t);
        await logPersonalAudit(req, { action: "PASSWORD_RESET", detail: "Verified with login password" }, t);
        return unlockResponse(user.personalTokenVersion, user.id);
      },
    });
    return res.status(200).json({ success: true, message: "Personal password reset", data });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// ---------------------------------------------------------------------------------------------
// Moving entries
// ---------------------------------------------------------------------------------------------

const readIds = (body) => {
  const raw = Array.isArray(body && body.ids) ? body.ids : [];
  const ids = [...new Set(raw.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (ids.length === 0) throw httpError(400, "Select at least one entry");
  if (ids.length > MAX_IDS) throw httpError(400, `You can move at most ${MAX_IDS} entries at once`);
  return ids;
};

// Recomputes each affected day inside the move's transaction. The amount only shifts between
// totalIn/Out and personalIn/Out, so closingBalance is unchanged and nothing cascades forward.
const recalculateDays = async (rows, t) => {
  for (const date of [...new Set(rows.map((r) => r.entryDate))]) await recalculateDay(date, { transaction: t });
};

// POST /personal/move — { ids: number[], note? }. Business → Personal, all or nothing.
// Needs Personal canUpdate, NOT the unlock token.
exports.moveToPersonal = async (req, res) => {
  try {
    const ids = readIds(req.body);
    const note = req.body.note === undefined || req.body.note === null ? null : String(req.body.note).trim() || null;
    if (note && note.length > MAX_NOTE) return res.status(400).json({ success: false, message: `Note must be under ${MAX_NOTE} characters` });

    const moved = await sequelize.transaction(async (t) => {
      // unscoped: an id that's already personal must come back as "Already in Personal", not "not found".
      const rows = await AccountEntry.unscoped().findAll({ where: { id: { [Op.in]: ids } }, transaction: t, lock: t.LOCK.UPDATE });
      const found = new Set(rows.map((r) => r.id));
      const problems = [
        ...ids.filter((id) => !found.has(id)).map((id) => ({ id, reason: "Entry not found" })),
        ...rows.map((r) => ({ id: r.id, reason: moveBlockReason(r) })).filter((p) => p.reason),
      ];
      if (problems.length) {
        throw httpError(400, problems.length === 1 ? problems[0].reason : `${problems.length} of the selected entries can't be moved`, { problems });
      }

      const now = new Date();
      for (const row of rows) {
        await row.update({ isPersonal: true, personalMarkedAt: now, personalMarkedBy: req.user.id, personalNote: note }, { transaction: t });
        await logPersonalAudit(req, { action: "MOVED_TO_PERSONAL", entryId: row.id, entryType: row.entryType }, t);
      }
      await recalculateDays(rows, t);
      return rows.length;
    });

    return res.status(200).json({
      success: true,
      message: `${moved} entr${moved === 1 ? "y" : "ies"} moved to Personal`,
      data: { ids, moved },
    });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// POST /personal/move-back — { ids: number[] }. Personal → its original Income/Expense list.
// Needs Personal canUpdate AND the unlock token.
exports.moveBackToBusiness = async (req, res) => {
  try {
    const ids = readIds(req.body);

    const moved = await sequelize.transaction(async (t) => {
      const rows = await AccountEntry.scope("personal").findAll({ where: { id: { [Op.in]: ids } }, transaction: t, lock: t.LOCK.UPDATE });
      const found = new Set(rows.map((r) => r.id));
      const missing = ids.filter((id) => !found.has(id));
      if (missing.length) {
        throw httpError(404, "Some entries are not in Personal", { problems: missing.map((id) => ({ id, reason: "Not in Personal" })) });
      }

      for (const row of rows) {
        await row.update({ isPersonal: false, personalMarkedAt: null, personalMarkedBy: null, personalNote: null }, { transaction: t });
        await logPersonalAudit(req, { action: "MOVED_TO_BUSINESS", entryId: row.id, entryType: row.entryType }, t);
      }
      await recalculateDays(rows, t);
      return rows.length;
    });

    return res.status(200).json({
      success: true,
      message: `${moved} entr${moved === 1 ? "y" : "ies"} moved back to Business`,
      data: { ids, moved },
    });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// ---------------------------------------------------------------------------------------------
// Reading personal entries (all need the unlock token)
// ---------------------------------------------------------------------------------------------

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

// Same filter shape as income.controller.js#buildIncomeWhere, for the Personal list/summary/export.
const buildPersonalWhere = (query, { withType = true } = {}) => {
  const { type, search, startDate, endDate } = query;
  const where = {};
  if (withType && type) {
    if (!ENTRY_TYPES.includes(type)) throw httpError(400, "type must be INCOME or EXPENSE");
    where.entryType = type;
  }
  if (startDate || endDate) {
    if ((startDate && !DATE_ONLY.test(startDate)) || (endDate && !DATE_ONLY.test(endDate))) throw httpError(400, "Dates must be YYYY-MM-DD");
    where.entryDate = {};
    if (startDate) where.entryDate[Op.gte] = startDate;
    if (endDate) where.entryDate[Op.lte] = endDate;
  }
  if (search && String(search).trim()) {
    const term = `%${String(search).trim()}%`;
    where[Op.or] = [
      { customerName: { [Op.like]: term } },
      { customerPhone: { [Op.like]: term } },
      { productName: { [Op.like]: term } },
      { category: { [Op.like]: term } },
      { description: { [Op.like]: term } },
      { personalNote: { [Op.like]: term } },
    ];
  }
  return where;
};

const bankText = (row) => {
  const bank = row.bankAccount;
  if (bank) return `${bank.bankName}${bank.accountNumber ? ` (XX${String(bank.accountNumber).slice(-4)})` : ""}`;
  return row.bankName || null;
};

const serializePersonal = (row) => ({
  id: row.id,
  entryType: row.entryType,
  entryDate: row.entryDate,
  category: row.category,
  party: row.customerName,
  partyPhone: row.customerPhone,
  productName: row.productName,
  amount: row.amount,
  paymentMethod: row.paymentMethod,
  bankAccountId: row.bankAccountId,
  bank: bankText(row),
  description: row.description,
  personalNote: row.personalNote,
  personalMarkedAt: row.personalMarkedAt,
  personalMarker: row.personalMarker || null,
  creator: row.creator || null,
  createdAt: row.createdAt,
});

// GET /personal/entries?type=INCOME|EXPENSE&startDate=&endDate=&search=&page=&limit=
exports.getEntries = async (req, res) => {
  try {
    const where = buildPersonalWhere(req.query);
    const pageNum = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const limitNum = Math.min(Math.max(parseInt(req.query.limit, 10) || 10, 1), 100);

    const { rows, count } = await AccountEntry.scope("personal").findAndCountAll({
      where,
      include: ENTRY_INCLUDE,
      order: [["entryDate", "DESC"], ["createdAt", "DESC"]],
      limit: limitNum,
      offset: (pageNum - 1) * limitNum,
      distinct: true,
    });

    return res.status(200).json({
      success: true,
      data: rows.map(serializePersonal),
      meta: { page: pageNum, limit: limitNum, total: count, totalPages: Math.ceil(count / limitNum) || 1 },
    });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// GET /personal/summary?startDate=&endDate=&search= — both types, same filters as the list.
exports.getSummary = async (req, res) => {
  try {
    const where = buildPersonalWhere(req.query, { withType: false });
    const sums = await AccountEntry.scope("personal").findAll({
      where,
      attributes: ["entryType", [sequelize.fn("SUM", sequelize.col("amount")), "total"], [sequelize.fn("COUNT", sequelize.col("id")), "count"]],
      group: ["entryType"],
      raw: true,
    });
    const of = (type, field) => {
      const row = sums.find((s) => s.entryType === type);
      return row ? Number(row[field]) || 0 : 0;
    };
    const totalIncome = Math.round(of("INCOME", "total") * 100) / 100;
    const totalExpense = Math.round(of("EXPENSE", "total") * 100) / 100;
    return res.status(200).json({
      success: true,
      data: {
        totalIncome,
        totalExpense,
        net: Math.round((totalIncome - totalExpense) * 100) / 100,
        incomeCount: of("INCOME", "count"),
        expenseCount: of("EXPENSE", "count"),
      },
    });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// GET /personal/entries/:id
exports.getEntryById = async (req, res) => {
  try {
    const row = await AccountEntry.scope("personal").findOne({ where: { id: req.params.id }, include: ENTRY_INCLUDE });
    if (!row) return res.status(404).json({ success: false, message: "Personal entry not found" });
    return res.status(200).json({ success: true, data: serializePersonal(row) });
  } catch (err) {
    return errorResponse(res, err);
  }
};

const PERSONAL_EXPORT_COLUMNS = [
  { key: "entryDate", header: "Date", width: 13, pdfWidth: 58, get: (r) => formatDate(r.entryDate) },
  { key: "entryType", header: "Original Type", width: 12, pdfWidth: 55, get: (r) => (r.entryType === "INCOME" ? "Income" : "Expense") },
  { key: "category", header: "Category", width: 16, pdfWidth: 65, get: (r) => r.category || "" },
  { key: "party", header: "Party", width: 22, pdfWidth: 95, get: (r) => r.customerName || "" },
  {
    key: "method",
    header: "Payment Method / Bank",
    width: 24,
    pdfWidth: 110,
    get: (r) => [r.paymentMethod, bankText(r)].filter(Boolean).join(" · "),
  },
  { key: "note", header: "Note", width: 30, pdfWidth: 130, get: (r) => r.personalNote || r.description || "" },
  { key: "movedOn", header: "Moved On", width: 13, pdfWidth: 58, get: (r) => formatDate(r.personalMarkedAt) },
  { key: "amount", header: "Amount", width: 14, pdfWidth: 62, isAmount: true, get: (r) => Number(r.amount || 0).toFixed(2) },
];

// GET /personal/export?format=pdf|excel&type=&startDate=&endDate=&search=
// type given → that tab (with a Total row); no type → both, with Income/Expense/Net rows.
exports.exportEntries = async (req, res) => {
  try {
    const where = buildPersonalWhere(req.query);
    const rows = await AccountEntry.scope("personal").findAll({
      where,
      include: ENTRY_INCLUDE,
      order: [["entryDate", "DESC"], ["createdAt", "DESC"]],
    });
    const plain = rows.map((r) => r.get({ plain: true }));
    const type = req.query.type;
    const sumOf = (t) => plain.filter((r) => r.entryType === t).reduce((s, r) => s + Number(r.amount || 0), 0);

    return await exportAccountEntries(
      req.query.format === "pdf" ? "pdf" : "excel",
      {
        title: type === "INCOME" ? "Personal Income" : type === "EXPENSE" ? "Personal Expense" : "Personal",
        filePrefix: type ? `personal-${type.toLowerCase()}` : "personal",
        columns: PERSONAL_EXPORT_COLUMNS,
        rows: plain,
        filters: req.query,
        showTotal: Boolean(type),
        trailingRows: type
          ? []
          : [
              { label: "Total Personal Income", values: { amount: sumOf("INCOME") } },
              { label: "Total Personal Expense", values: { amount: sumOf("EXPENSE") } },
              { label: "Net", values: { amount: sumOf("INCOME") - sumOf("EXPENSE") } },
            ],
      },
      res
    );
  } catch (err) {
    return errorResponse(res, err);
  }
};

// ---------------------------------------------------------------------------------------------
// Audit (Admin only, no unlock needed — holds no amounts or party details)
// ---------------------------------------------------------------------------------------------

// GET /personal/audit?page=&limit=&action=
exports.getAuditLog = async (req, res) => {
  try {
    if (req.user.roleName !== "Admin") {
      return res.status(403).json({ success: false, message: "Forbidden: only Admin can view the Personal audit log" });
    }
    const pageNum = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const limitNum = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 100);
    const where = {};
    if (req.query.action) where.action = String(req.query.action);

    const { rows, count } = await PersonalAuditLog.findAndCountAll({
      where,
      include: [{ model: User, as: "user", attributes: ["id", "name"] }],
      order: [["createdAt", "DESC"], ["id", "DESC"]],
      limit: limitNum,
      offset: (pageNum - 1) * limitNum,
    });
    return res.status(200).json({
      success: true,
      data: rows,
      meta: { page: pageNum, limit: limitNum, total: count, totalPages: Math.ceil(count / limitNum) || 1 },
    });
  } catch (err) {
    return errorResponse(res, err);
  }
};

exports.ROUTE_PATH = ROUTE_PATH;
