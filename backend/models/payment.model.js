const { DataTypes } = require("sequelize");
const sequelize = require("../config/db");

// One row per payment/deposit received against a Sale — the itemized history that
// Sale.collectedAmount is the running total of. Created by orderService.createOrder
// (initial payment, if any) and orderService.recordPayment (every subsequent payment).
const Payment = sequelize.define(
  "Payment",
  {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: true,
    },
    saleId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: {
        model: "sells",
        key: "id",
      },
    },
    amount: {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: false,
    },
    method: {
      type: DataTypes.ENUM("Cash", "UPI", "Card", "BankTransfer", "Other"),
      allowNull: true,
    },
    bankAccountId: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: {
        model: "bank_accounts",
        key: "id",
      },
    },
    // Optional transaction/reference number for this specific payment entry — most useful for
    // UPI/BankTransfer entries, but never enforced, since not every payment channel produces one.
    transactionRef: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    notes: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    // Money settled at a Return / Exchange (order.service.js#returnExchange): positive = extra collected,
    // negative = given back. It has its OWN Income / Expense entry (referenceType "salePayment"), so
    // it is left out of the sale's Income entry — see incomeSync.service.js#getSaleIncomeAmount.
    separateEntry: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    createdBy: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: {
        model: "users",
        key: "id",
      },
    },
  },
  {
    tableName: "sale_payments",
    timestamps: true,
    // Bank Statement dates each payment by the business date of createdAt and prefilters on a
    // createdAt range (see services/bankStatement.service.js). saleId/bankAccountId already have
    // FK indexes.
    indexes: [{ name: "sale_payments_created_at", fields: ["createdAt"] }],
  }
);

module.exports = Payment;
