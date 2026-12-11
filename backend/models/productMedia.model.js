const { DataTypes } = require("sequelize");
const sequelize = require("../config/db");

// Images embedded inside a product's rich description (separate from the product_images gallery,
// which is capped at 4). They're referenced from descriptionHtml as /public/product-media/<mediaKey>
// and served without login, because the description is shown on the public product page and copied
// into messages. mediaKey is random (128-bit), so a link can't be guessed.
//
// Uploaded before the product is saved (the create form has no id yet), so productId starts null and
// is set when a description that references the image is saved. Rows never linked are removed after
// a day — see services/productDescription.service.js#cleanupOrphanProductMedia.
// Like ProductImage, never load `data` in list queries.
const ProductMedia = sequelize.define(
  "ProductMedia",
  {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: true,
    },
    mediaKey: {
      type: DataTypes.STRING(32),
      allowNull: false,
    },
    productId: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    // Set instead of productId when the image is embedded in a complaint's rich reason
    // (complaints.reasonHtml) — the same store and public URL are reused for complaints.
    complaintId: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    data: {
      type: DataTypes.BLOB("long"),
      allowNull: false,
    },
    mimeType: {
      type: DataTypes.STRING(32),
      allowNull: false,
    },
    size: {
      type: DataTypes.INTEGER,
      allowNull: false,
    },
    createdBy: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
  },
  {
    tableName: "product_media",
    timestamps: true,
    // Named unique index (not inline unique:true) — same sync({alter:true}) reason as product.model.js.
    indexes: [{ name: "product_media_media_key_unique", unique: true, fields: ["mediaKey"] }, { fields: ["productId"] }, { fields: ["complaintId"] }],
  }
);

module.exports = ProductMedia;
