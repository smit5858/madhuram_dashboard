const { DataTypes } = require("sequelize");
const sequelize = require("../config/db");

// One row per failed delivery attempt of an Outgoing courier: when "Delivery failed" is marked
// (courier.controller.js#markDeliveryFailed), the courier row's charge / tracking number / company
// for that attempt are copied here and the row's own charge and tracking number are cleared for
// the resend. So every attempt's cost is kept — the row holds the current attempt, this table the
// earlier ones — and the monthly Courier Charge total adds both (courierCharge.service.js).
const CourierAttempt = sequelize.define(
  "CourierAttempt",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    courierId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: "couriers", key: "id" },
      onDelete: "CASCADE",
    },
    // 1 for the first failed attempt, 2 for the second, ...
    attemptNo: { type: DataTypes.INTEGER, allowNull: false },
    courierName: { type: DataTypes.STRING, allowNull: true },
    trackId: { type: DataTypes.STRING, allowNull: true },
    charge: { type: DataTypes.DECIMAL(10, 2), allowNull: true },
    freePickup: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    // The courier row's entryDate at the time — the month this attempt's charge counts in.
    entryDate: { type: DataTypes.DATEONLY, allowNull: true },
    failedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    reason: { type: DataTypes.TEXT, allowNull: true },
    createdBy: { type: DataTypes.INTEGER, allowNull: true },
  },
  {
    tableName: "courier_attempts",
    timestamps: true,
    // Named so sync({alter:true}) recognizes it on every restart instead of re-adding it.
    indexes: [{ name: "courier_attempts_courier", fields: ["courierId"] }],
  }
);

module.exports = CourierAttempt;
