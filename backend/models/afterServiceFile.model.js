const { DataTypes } = require("sequelize");
const sequelize = require("../config/db");

// One file attached to an After Service entry. Stored on disk at
// <UPLOAD_DIR>/after_services/<afterServiceId>/<storedName>; storedName is a random UUID + the
// validated extension, so the customer-supplied originalName never touches the filesystem.
const AfterServiceFile = sequelize.define(
  "AfterServiceFile",
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    afterServiceId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: "after_services", key: "id" },
      onDelete: "CASCADE",
    },
    originalName: { type: DataTypes.STRING(255), allowNull: false },
    storedName: { type: DataTypes.STRING(64), allowNull: false },
    mimeType: { type: DataTypes.STRING(150), allowNull: false },
    extension: { type: DataTypes.STRING(10), allowNull: false },
    // BIGINT: files may be larger than 4 GB now that there is no upload size limit.
    sizeBytes: { type: DataTypes.BIGINT.UNSIGNED, allowNull: false },
  },
  {
    tableName: "after_service_files",
    timestamps: true,
    updatedAt: false,
    indexes: [{ name: "after_service_files_after_service_id", fields: ["afterServiceId"] }],
  }
);

module.exports = AfterServiceFile;
