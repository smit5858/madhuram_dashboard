const { DataTypes } = require("sequelize");
const sequelize = require("../config/db");

// Append-only audit trail of which physical serial unit was tied to which sale, and who changed
// it. Written in the same transaction as the change (see inventory.service.js). Never updated.
//   AUTO_PICK       system picked the oldest AVAILABLE unit for a sale with no serial chosen
//   CONFIRM         a user confirmed an auto-picked unit is the one that actually went out
//   SWAP            a user replaced one unit on the sale with another (fromSerial -> toSerial)
//   FILL            a user assigned a unit to a shipped unit that had no serial (shortfall)
//   ASSIGN/RELEASE  serial picked / unpicked in the Courier picker before dispatch
//   CANCEL_RESTOCK  sale cancelled, unit back to AVAILABLE
//   CANCEL_WRITEOFF sale cancelled without restock, unit written off
//   DELIVERY_FAILED courier came back undelivered after Out for Delivery, unit SOLD -> RESERVED
//   RETURN_RECEIVED product removed/swapped after dispatch came back, unit back to AVAILABLE
//   RETURN_DAMAGED  same, but the unit came back damaged and was written off
const SERIAL_HISTORY_ACTIONS = [
  "AUTO_PICK",
  "CONFIRM",
  "SWAP",
  "FILL",
  "ASSIGN",
  "RELEASE",
  "CANCEL_RESTOCK",
  "CANCEL_WRITEOFF",
  // Appended last: existing rows keep their values through the startup sync({alter:true}).
  "DELIVERY_FAILED",
  "RETURN_RECEIVED",
  "RETURN_DAMAGED",
];

const SerialHistory = sequelize.define(
  "SerialHistory",
  {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: true,
    },
    // The unit this row is about (for SWAP, the unit put on the sale). Plain column, no foreign
    // key: history must outlive a unit deleted as entered-by-mistake (deleteSerialUnit).
    serialId: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    productId: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    saleId: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    saleItemId: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    action: {
      type: DataTypes.ENUM(...SERIAL_HISTORY_ACTIONS),
      allowNull: false,
    },
    fromSerial: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    toSerial: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    // NULL = done by the system.
    userId: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    at: {
      type: DataTypes.DATE,
      allowNull: false,
      defaultValue: DataTypes.NOW,
    },
  },
  {
    tableName: "serial_histories",
    timestamps: false,
    indexes: [
      { name: "serial_histories_serial", fields: ["serialId"] },
      { name: "serial_histories_sale", fields: ["saleId"] },
    ],
  }
);

SerialHistory.ACTIONS = SERIAL_HISTORY_ACTIONS;

module.exports = SerialHistory;
