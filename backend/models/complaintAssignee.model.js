const { DataTypes } = require("sequelize");
const sequelize = require("../config/db");

// The employees a Complaint is allocated to (one or more). Rows are replaced as a set when the
// allocation is edited — the history of who was allocated when lives in activity_logs
// (COMPLAINT_REASSIGNED), same split as complaint.model.js's other changes.
const ComplaintAssignee = sequelize.define(
  "ComplaintAssignee",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    complaintId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: "complaints", key: "id" },
      onDelete: "CASCADE",
    },
    userId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: "users", key: "id" },
    },
  },
  {
    tableName: "complaint_assignees",
    timestamps: true,
    indexes: [{ unique: true, fields: ["complaintId", "userId"] }, { fields: ["userId"] }],
  }
);

module.exports = ComplaintAssignee;
