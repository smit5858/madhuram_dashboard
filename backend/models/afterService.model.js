const { DataTypes } = require("sequelize");
const sequelize = require("../config/db");

// After Service message: a reusable WhatsApp message (title + text) with files — e.g. "UPA — how to
// use" with a few photos. Staff press Share and pick the customer inside WhatsApp; the app keeps no
// recipient list. Soft-deleted (paranoid → deletedAt); files stay on disk.
const AfterService = sequelize.define(
  "AfterService",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    title: { type: DataTypes.STRING(200), allowNull: false },
    description: { type: DataTypes.TEXT, allowNull: true },
    createdBy: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: { model: "users", key: "id" },
    },
  },
  {
    tableName: "after_services",
    timestamps: true,
    paranoid: true,
    // Named index so sync({alter:true}) recognizes it on every restart (see role.model.js).
    indexes: [{ name: "after_services_created_at", fields: ["createdAt"] }],
  }
);

module.exports = AfterService;
