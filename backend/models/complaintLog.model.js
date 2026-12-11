const { DataTypes } = require("sequelize");
const sequelize = require("../config/db");

// Work log on a Complaint — what happened while working it, typed:
//   WORK_UPDATE — progress made ("visited customer, reinstalled driver")
//   NOTE        — anything else worth recording
//   ISSUE       — a blocker the employee can't fix themselves (e.g. the product itself is not
//                 working). Notifies Admin; stays "open" until Admin marks it solved
//                 (resolvedAt/resolvedBy/resolutionNote).
// Written by an allocated employee, the complaint's creator, or Admin (complaint.controller.js#addComplaintLog).
const ComplaintLog = sequelize.define(
  "ComplaintLog",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    complaintId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: "complaints", key: "id" },
      onDelete: "CASCADE",
    },
    type: {
      type: DataTypes.ENUM("WORK_UPDATE", "NOTE", "ISSUE"),
      allowNull: false,
      defaultValue: "WORK_UPDATE",
    },
    message: { type: DataTypes.TEXT, allowNull: false },

    // ISSUE only — Admin's sign-off that the blocker is handled.
    resolvedAt: { type: DataTypes.DATE, allowNull: true },
    resolvedBy: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: { model: "users", key: "id" },
    },
    resolutionNote: { type: DataTypes.TEXT, allowNull: true },

    createdBy: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: "users", key: "id" },
    },
  },
  {
    tableName: "complaint_logs",
    timestamps: true,
    indexes: [{ fields: ["complaintId"] }, { fields: ["type", "resolvedAt"] }],
  }
);

module.exports = ComplaintLog;
