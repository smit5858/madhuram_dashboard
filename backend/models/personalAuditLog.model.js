const { DataTypes } = require("sequelize");
const sequelize = require("../config/db");

// Append-only audit trail for Account → Personal (see controllers/personal.controller.js): every
// move in/out, Personal password set/change/reset, and failed unlock attempt. Holds no amounts or
// party details — only who, what, when and which entry id — so Admin can review it without
// unlocking Personal. updatedAt is disabled: a row is never edited.
const PersonalAuditLog = sequelize.define(
  "PersonalAuditLog",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    action: {
      type: DataTypes.ENUM(
        "MOVED_TO_PERSONAL",
        "MOVED_TO_BUSINESS",
        "PASSWORD_SET",
        "PASSWORD_CHANGED",
        "PASSWORD_RESET",
        "UNLOCK_FAILED"
      ),
      allowNull: false,
    },
    userId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: "users", key: "id" },
    },
    // MOVED_* only.
    entryId: { type: DataTypes.INTEGER, allowNull: true },
    entryType: { type: DataTypes.ENUM("INCOME", "EXPENSE"), allowNull: true },
    // e.g. "Wrong password (3/5)" / "Locked for 15 minutes" / "via forgot password".
    detail: { type: DataTypes.STRING(255), allowNull: true },
    ipAddress: { type: DataTypes.STRING(64), allowNull: true },
  },
  {
    tableName: "personal_audit_logs",
    timestamps: true,
    updatedAt: false,
    indexes: [{ fields: ["createdAt"] }, { fields: ["userId"] }, { fields: ["entryId"] }],
  }
);

module.exports = PersonalAuditLog;
