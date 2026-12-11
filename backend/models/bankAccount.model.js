const { DataTypes } = require("sequelize");
const sequelize = require("../config/db");

// Admin-managed lookup table for the business's bank accounts — consumed as a dropdown from
// the Sells module when Payment Method = BankTransfer (see order.service.js). Also holds one
// system Cash row (accountType "CASH") so Cash has an opening balance for Bank Statement.
const BankAccount = sequelize.define(
  "BankAccount",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    bankName: { type: DataTypes.STRING, allowNull: false },
    accountHolderName: { type: DataTypes.STRING, allowNull: true },
    accountNumber: { type: DataTypes.STRING, allowNull: true },
    ifscCode: { type: DataTypes.STRING, allowNull: true },
    branchName: { type: DataTypes.STRING, allowNull: true },
    upiId: { type: DataTypes.STRING, allowNull: true },
    notes: { type: DataTypes.TEXT, allowNull: true },
    isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    // Bank Statement: balance on openingBalanceDate. A statement's opening balance for a range =
    // openingBalance + entries from openingBalanceDate (or from the beginning, if null) up to
    // the day before the range — see services/bankStatement.service.js.
    openingBalance: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
    openingBalanceDate: { type: DataTypes.DATEONLY, allowNull: true },
    // "CASH" marks the single system Cash account (created by server.js#ensureCashAccount). It
    // can't be deleted or deactivated, only its opening balance can be edited, and it's left out
    // of every "Select Bank" picker (see bankAccount.controller.js).
    accountType: { type: DataTypes.ENUM("BANK", "CASH"), allowNull: false, defaultValue: "BANK" },
  },
  {
    tableName: "bank_accounts",
    timestamps: true,
    // Named (not inline column-level unique:true) so sync({alter:true}) recognizes this
    // index as already existing on every restart — see courierCompany.model.js for why.
    indexes: [{ unique: true, fields: ["accountNumber"] }],
  }
);

module.exports = BankAccount;
