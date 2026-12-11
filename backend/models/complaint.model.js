const { DataTypes } = require("sequelize");
const sequelize = require("../config/db");

// A customer complaint (software installation request, device not working, courier issue, …)
// logged by any employee and allocated to the employee(s) who have to handle it.
//
// Lifecycle (enforced in complaint.controller.js#updateComplaintStatus):
//   OPEN → IN_PROGRESS → RESOLVED   — moved by any allocated employee (or Admin)
//   RESOLVED → CLOSED               — Admin only, the final sign-off
// Admin may also move a complaint back to any earlier status (reopen).
//
// Customer details are snapshotted on the row (customerName/customerPhone) so a complaint can be
// logged for a walk-in who isn't in the Customers table yet; customerId links it when they are.
// Every change is recorded in activity_logs (entityType "COMPLAINT") for the timeline.
const Complaint = sequelize.define(
  "Complaint",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },

    customerId: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: { model: "customers", key: "id" },
    },
    customerName: { type: DataTypes.STRING, allowNull: false },
    customerPhone: { type: DataTypes.STRING(15), allowNull: true },

    // Optional — e.g. a courier complaint has no specific product.
    productId: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: { model: "products", key: "id" },
    },
    // Product name snapshot: the catalogue name when productId is set, or free text ("Other") for
    // a product that isn't in the catalogue — never creates a Product row.
    productName: { type: DataTypes.STRING(150), allowNull: true },

    category: {
      type: DataTypes.ENUM("SOFTWARE_INSTALLATION", "DEVICE_NOT_WORKING", "COURIER", "PAYMENT", "OTHER"),
      allowNull: false,
      defaultValue: "OTHER",
    },
    priority: {
      type: DataTypes.ENUM("LOW", "MEDIUM", "HIGH", "URGENT"),
      allowNull: false,
      defaultValue: "MEDIUM",
    },
    // Plain text — DERIVED from reasonHtml when the rich editor is used (search, list cards and
    // notifications read this); older complaints only have this column.
    reason: { type: DataTypes.TEXT, allowNull: false },
    // Rich reason (sanitized HTML from the complaint form's editor, may embed images stored in
    // product_media — see services/productDescription.service.js). Null for plain-text complaints.
    reasonHtml: { type: DataTypes.TEXT("medium"), allowNull: true },

    // The FIRST allocated employee — kept for older rows/reports only. The full allocation lives in
    // complaint_assignees (complaintAssignee.model.js), which is what every read uses. Nullable
    // (see server.js#ensureComplaintAssignedToNullable).
    assignedTo: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: { model: "users", key: "id" },
    },

    status: {
      type: DataTypes.ENUM("OPEN", "IN_PROGRESS", "RESOLVED", "CLOSED"),
      allowNull: false,
      defaultValue: "OPEN",
    },
    // What the assignee did to fix it — captured when moving to RESOLVED.
    resolutionNote: { type: DataTypes.TEXT, allowNull: true },

    startedAt: { type: DataTypes.DATE, allowNull: true },
    resolvedAt: { type: DataTypes.DATE, allowNull: true },
    closedAt: { type: DataTypes.DATE, allowNull: true },
    closedBy: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: { model: "users", key: "id" },
    },

    createdBy: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: "users", key: "id" },
    },
  },
  {
    tableName: "complaints",
    timestamps: true,
    indexes: [
      { fields: ["status"] },
      { fields: ["category"] },
      { fields: ["assignedTo"] },
      { fields: ["createdBy"] },
      { fields: ["customerId"] },
      { fields: ["productId"] },
    ],
  }
);

module.exports = Complaint;
