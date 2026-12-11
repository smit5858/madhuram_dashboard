const { BankAccount } = require("../models");
const { Op } = require("sequelize");
const sequelize = require("../config/db");

const errorResponse = (res, err) => res.status(err.statusCode || 500).json({ success: false, message: err.message });

// The system Cash row (accountType "CASH", see server.js#ensureCashAccount) is listed first.
const LIST_ORDER = [[sequelize.literal("accountType = 'CASH'"), "DESC"], ["bankName", "ASC"]];
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

// Everything on the Cash row except openingBalance/openingBalanceDate (isActive included, so it
// can't be deactivated).
const LOCKED_CASH_FIELDS = ["bankName", "accountHolderName", "accountNumber", "ifscCode", "branchName", "upiId", "notes", "isActive"];

// Validates and normalizes the Bank Statement opening-balance fields. Returns { error } or
// { values } containing only the fields actually sent, so an older client that doesn't know
// about these fields never resets them.
const parseOpeningBalance = (body) => {
  const values = {};
  const { openingBalance, openingBalanceDate } = body || {};
  if (openingBalance !== undefined) {
    const amount = openingBalance === null || openingBalance === "" ? 0 : Number(openingBalance);
    if (!Number.isFinite(amount)) return { error: "Opening balance must be a valid number" };
    values.openingBalance = Math.round(amount * 100) / 100;
  }
  if (openingBalanceDate !== undefined) {
    if (openingBalanceDate === null || openingBalanceDate === "") values.openingBalanceDate = null;
    else if (!DATE_ONLY.test(String(openingBalanceDate)) || Number.isNaN(Date.parse(openingBalanceDate))) {
      return { error: "Opening balance date must be a valid date (YYYY-MM-DD)" };
    } else values.openingBalanceDate = String(openingBalanceDate);
  }
  return { values };
};

const buildBankAccountWhere = (query) => {
  const { search, isActive } = query;
  const where = {};

  if (isActive !== undefined && isActive !== "") where.isActive = isActive === "true" || isActive === true;
  if (search && search.trim()) {
    const term = `%${search.trim()}%`;
    where[Op.or] = [
      { bankName: { [Op.like]: term } },
      { accountHolderName: { [Op.like]: term } },
      { accountNumber: { [Op.like]: term } },
      { ifscCode: { [Op.like]: term } },
    ];
  }

  return where;
};

// GET /account/bank-accounts?search=&isActive=&page=&limit=
// Omitting page/limit returns every matching row (unpaginated) — used by the Sells module to
// populate the Bank Account dropdown, same pattern as courierCompany.controller.js.
exports.getBankAccounts = async (req, res) => {
  try {
    const where = buildBankAccountWhere(req.query);

    if (req.query.page || req.query.limit) {
      const pageNum = Math.max(parseInt(req.query.page, 10) || 1, 1);
      const limitNum = Math.min(Math.max(parseInt(req.query.limit, 10) || 10, 1), 100);

      const { rows, count } = await BankAccount.findAndCountAll({
        where,
        order: LIST_ORDER,
        limit: limitNum,
        offset: (pageNum - 1) * limitNum,
      });

      return res.status(200).json({
        success: true,
        data: rows,
        meta: { page: pageNum, limit: limitNum, total: count, totalPages: Math.ceil(count / limitNum) || 1 },
      });
    }

    const accounts = await BankAccount.findAll({ where, order: LIST_ORDER });
    return res.status(200).json({ success: true, data: accounts });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// GET /account/bank-accounts/active — active bank accounts only, no pagination. Gated by Sells
// read access (not the Admin-only bank-accounts permission) since any Sales user recording a
// BankTransfer sale needs this list to populate the Bank Account dropdown — same reasoning as
// courierCompany.controller.js's plain getCourierCompanies being readable by the couriers module.
// Real banks only: the system Cash row is never a "Select Bank" option.
exports.getActiveBankAccounts = async (req, res) => {
  try {
    const accounts = await BankAccount.findAll({ where: { isActive: true, accountType: "BANK" }, order: [["bankName", "ASC"]] });
    return res.status(200).json({ success: true, data: accounts });
  } catch (err) {
    return errorResponse(res, err);
  }
};

const validateBankAccountPayload = (body) => {
  const { bankName } = body || {};
  if (!bankName || !String(bankName).trim()) return "Bank name is required";
  return null;
};

// POST /account/bank-accounts — Admin only (enforced by route-level permission)
exports.createBankAccount = async (req, res) => {
  try {
    const validationError = validateBankAccountPayload(req.body);
    if (validationError) return res.status(400).json({ success: false, message: validationError });
    const opening = parseOpeningBalance(req.body);
    if (opening.error) return res.status(400).json({ success: false, message: opening.error });

    const { bankName, accountHolderName, accountNumber, ifscCode, branchName, upiId, notes, isActive } = req.body;

    const account = await BankAccount.create({
      ...opening.values,
      // Never "CASH": the only Cash row is the system one (server.js#ensureCashAccount).
      accountType: "BANK",
      bankName: bankName.trim(),
      accountHolderName: accountHolderName ? accountHolderName.trim() : null,
      accountNumber: accountNumber ? accountNumber.trim() : null,
      ifscCode: ifscCode ? ifscCode.trim() : null,
      branchName: branchName ? branchName.trim() : null,
      upiId: upiId ? upiId.trim() : null,
      notes: notes ? notes.trim() : null,
      isActive: isActive !== undefined ? !!isActive : true,
    });

    return res.status(201).json({ success: true, message: "Bank account created successfully", data: account });
  } catch (err) {
    if (err.name === "SequelizeUniqueConstraintError") {
      return res.status(409).json({ success: false, message: "A bank account with this account number already exists" });
    }
    return errorResponse(res, err);
  }
};

// PUT /account/bank-accounts/:id — Admin only (enforced by route-level permission)
exports.updateBankAccount = async (req, res) => {
  try {
    const account = await BankAccount.findByPk(req.params.id);
    if (!account) return res.status(404).json({ success: false, message: "Bank account not found" });

    const opening = parseOpeningBalance(req.body);
    if (opening.error) return res.status(400).json({ success: false, message: opening.error });

    // Opening-balance-only update (Bank Statement's "Set opening balance"): leave every other
    // field as it is instead of requiring the full form.
    const bodyKeys = Object.keys(req.body || {});
    const isOpeningOnly = bodyKeys.length > 0 && bodyKeys.every((key) => key === "openingBalance" || key === "openingBalanceDate");
    if (isOpeningOnly && account.accountType === "BANK") {
      await account.update(opening.values);
      return res.status(200).json({ success: true, message: "Opening balance updated successfully", data: account });
    }

    // System Cash account: only its opening balance is editable. Other fields may be echoed
    // back unchanged (the shared form sends them), but any attempt to change one is rejected.
    if (account.accountType === "CASH") {
      const changed = LOCKED_CASH_FIELDS.filter((field) => {
        if (req.body?.[field] === undefined) return false;
        const current = account[field] ?? null;
        const raw = req.body[field];
        const incoming = field === "isActive" ? !!raw : raw === "" ? null : typeof raw === "string" ? raw.trim() : raw;
        return incoming !== current;
      });
      if (changed.length > 0) {
        return res.status(400).json({ success: false, message: "Only the opening balance of the Cash account can be changed" });
      }
      await account.update(opening.values);
      return res.status(200).json({ success: true, message: "Cash opening balance updated successfully", data: account });
    }

    const validationError = validateBankAccountPayload(req.body);
    if (validationError) return res.status(400).json({ success: false, message: validationError });

    const { bankName, accountHolderName, accountNumber, ifscCode, branchName, upiId, notes, isActive } = req.body;

    account.bankName = bankName.trim();
    account.accountHolderName = accountHolderName ? accountHolderName.trim() : null;
    account.accountNumber = accountNumber ? accountNumber.trim() : null;
    account.ifscCode = ifscCode ? ifscCode.trim() : null;
    account.branchName = branchName ? branchName.trim() : null;
    account.upiId = upiId ? upiId.trim() : null;
    account.notes = notes ? notes.trim() : null;
    if (isActive !== undefined) account.isActive = !!isActive;
    Object.assign(account, opening.values);

    await account.save();

    return res.status(200).json({ success: true, message: "Bank account updated successfully", data: account });
  } catch (err) {
    if (err.name === "SequelizeUniqueConstraintError") {
      return res.status(409).json({ success: false, message: "A bank account with this account number already exists" });
    }
    return errorResponse(res, err);
  }
};

// DELETE /account/bank-accounts/:id — Admin only (enforced by route-level permission)
exports.deleteBankAccount = async (req, res) => {
  try {
    const account = await BankAccount.findByPk(req.params.id);
    if (!account) return res.status(404).json({ success: false, message: "Bank account not found" });
    if (account.accountType === "CASH") {
      return res.status(400).json({ success: false, message: "The system Cash account can't be deleted" });
    }

    await account.destroy();

    return res.status(200).json({ success: true, message: "Bank account deleted successfully" });
  } catch (err) {
    return errorResponse(res, err);
  }
};
