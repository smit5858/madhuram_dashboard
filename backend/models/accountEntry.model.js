const { DataTypes } = require("sequelize");
const sequelize = require("../config/db");

// One row per accounting transaction. EXPENSE rows are generated automatically from other
// modules (e.g. an Incoming Courier marked Done) and are never edited directly. INCOME rows
// back the Account / Income ledger — most are manually authored (create/edit/delete) via
// income.controller.js, but a Sale also auto-creates/syncs/removes its own INCOME row (see
// services/incomeSync.service.js) via the referenceType/referenceId link below. Both types
// feed the daily balance rollup — see services/dailyBalance.service.js.
const AccountEntry = sequelize.define(
  "AccountEntry",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    entryType: {
      type: DataTypes.ENUM("EXPENSE", "INCOME"),
      allowNull: false,
      defaultValue: "EXPENSE",
    },
    category: { type: DataTypes.STRING, allowNull: false, defaultValue: "Courier" },
    description: { type: DataTypes.TEXT, allowNull: true },
    amount: { type: DataTypes.DECIMAL(10, 2), allowNull: false, defaultValue: 0 },
    entryDate: { type: DataTypes.DATEONLY, allowNull: false },
    // e.g. referenceType: "courier", referenceId: courier.id
    referenceType: { type: DataTypes.STRING, allowNull: true },
    referenceId: { type: DataTypes.INTEGER, allowNull: true },
    courierId: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: { model: "couriers", key: "id" },
    },
    // Income-specific transaction details (null/unused for EXPENSE rows).
    customerId: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: { model: "customers", key: "id" },
    },
    customerName: { type: DataTypes.STRING, allowNull: true },
    customerPhone: { type: DataTypes.STRING, allowNull: true },
    // TEXT, not STRING/VARCHAR(255) — a multi-item Sale's joined "<name> x<qty>, ..." summary (see
    // incomeSync.service.js#buildSaleProductSummary) can easily exceed 255 characters and would
    // otherwise be silently truncated, dropping trailing products from the Income display.
    productName: { type: DataTypes.TEXT, allowNull: true },
    serialNumber: { type: DataTypes.TEXT, allowNull: true },
    // "COD" was retired in favor of "Cash" (see server.js#ensureCodPaymentMethodBackfilled).
    // "Multiple" is a derived value copied from a Sale whose collected amount was split across
    // more than one payment method — never chosen manually.
    paymentMethod: {
      type: DataTypes.ENUM("Cash", "UPI", "Card", "BankTransfer", "Other", "Multiple"),
      allowNull: true,
    },
    // Legacy free-text bank name — superseded by bankAccountId (a proper "Select Bank" picker
    // sourced from the configured Bank Accounts, same as Sells/Customer Ledger). Kept only so an
    // older entry created before this change still displays the bank it recorded.
    bankName: { type: DataTypes.STRING, allowNull: true },
    // Which configured bank account this BankTransfer/UPI entry went through — set via the
    // Income/Expense forms' "Select Bank" field (see IncomeFormModal/ExpenseFormModal.tsx).
    bankAccountId: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: { model: "bank_accounts", key: "id" },
    },
    // Approval workflow. Every manual Expense/Income entry (expense.controller.js#createExpense,
    // income.controller.js#createIncomeEntry) and every auto-created one (Sale/Courier/Customer
    // Payment/Pending Bill) starts PENDING until an Admin approves it. Only the password-gated
    // "Balance Adjustment" rows (income.controller.js#updateBalance) rely on this APPROVED
    // default. dailyBalance.service.js only sums APPROVED rows into the daily Total In/Out, so a
    // PENDING (or REJECTED) entry has zero effect on the balance.
    status: {
      type: DataTypes.ENUM("PENDING", "APPROVED", "REJECTED"),
      allowNull: false,
      defaultValue: "APPROVED",
    },
    createdBy: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: { model: "users", key: "id" },
    },
    // Personal (Account → Personal): a manual, APPROVED entry the owner moved out of business
    // accounting. It stays in this table (no copy) but is hidden from every business read by the
    // defaultScope below, and counted in daily_account_balances.personalIn/personalOut instead of
    // totalIn/totalOut. See controllers/personal.controller.js and helper/personalScope.js.
    isPersonal: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    personalMarkedAt: { type: DataTypes.DATE, allowNull: true },
    personalMarkedBy: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: { model: "users", key: "id" },
    },
    personalNote: { type: DataTypes.TEXT, allowNull: true },
  },
  {
    tableName: "account_entries",
    timestamps: true,
    // Central business filter: every Sequelize read/update/destroy on AccountEntry excludes
    // personal entries unless it explicitly opts out with AccountEntry.scope("personal") or
    // .unscoped(). Raw SQL can't see this — it uses helper/personalScope.js#BUSINESS_ENTRY_SQL.
    // Safe for the sync services (incomeSync / pendingBill / order): they only look entries up
    // by referenceType/referenceId, and a linked entry can never be personal (moveBlockReason).
    defaultScope: { where: { isPersonal: false } },
    scopes: {
      personal: { where: { isPersonal: true } },
    },
    // Defense-in-depth against duplicate auto-created entries (e.g. a Sale created twice,
    // a retried request) — at most one AccountEntry per (referenceType, referenceId) pair.
    // Rows with no reference (manual Income entries, balance adjustments) have NULL/NULL,
    // which MySQL's unique index treats as always-distinct, so they're unaffected.
    indexes: [
      { unique: true, fields: ["referenceType", "referenceId"] },
      // Bank Statement / daily balance: every query filters on entryType + status + date range.
      { name: "account_entries_type_status_date", fields: ["entryType", "status", "entryDate"] },
      // Personal page: isPersonal + type + date range.
      { name: "account_entries_personal_type_date", fields: ["isPersonal", "entryType", "entryDate"] },
    ],
  }
);

module.exports = AccountEntry;
