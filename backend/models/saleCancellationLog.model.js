const { DataTypes } = require("sequelize");
const sequelize = require("../config/db");

// Immutable audit row written inside the same transaction as a sale cancellation (see
// order.service.js#cancelOrder). One row per cancelled sale — a sale can only be cancelled once.
const SaleCancellationLog = sequelize.define(
  "SaleCancellationLog",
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
    cancelledBy: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: {
        model: "users",
        key: "id",
      },
    },
    reason: {
      type: DataTypes.TEXT,
      allowNull: false,
    },
    restocked: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
    },
    // [{ saleItemId, productId, name, qty, price, fulfilledQty, allocatedQty, returnedQty }]
    itemsSnapshot: {
      type: DataTypes.JSON,
      allowNull: false,
    },
    // [{ productId, type, before, after, ... }] or [{ productId, skipped: true, reason }]
    stockChanges: {
      type: DataTypes.JSON,
      allowNull: false,
    },
    // [{ id, shipmentGroupId, trackId, courierName, status, entryDate, charge }]
    courierSnapshot: {
      type: DataTypes.JSON,
      allowNull: false,
    },
    // { removedEntries: [...full rows], removedTotal, refundCreditEntryId, refundCreditAmount, paidAmount }
    accountsSnapshot: {
      type: DataTypes.JSON,
      allowNull: false,
    },
    externalCourierCancelStatus: {
      type: DataTypes.ENUM("NOT_APPLICABLE", "SUCCESS", "FAILED"),
      allowNull: false,
      defaultValue: "NOT_APPLICABLE",
    },
    ipAddress: {
      type: DataTypes.STRING(64),
      allowNull: true,
    },
  },
  {
    tableName: "sale_cancellation_logs",
    timestamps: true,
    updatedAt: false,
    indexes: [{ fields: ["saleId"] }],
  }
);

module.exports = SaleCancellationLog;
