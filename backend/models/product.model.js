const { DataTypes } = require("sequelize");
const sequelize = require("../config/db");

const Product = sequelize.define(
  "Product",
  {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: true,
    },
    name: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    // Plain-text description. For products edited with the rich text editor this is DERIVED from
    // descriptionHtml on save (services/productDescription.service.js) so search, the Excel export,
    // the share PDF and the WhatsApp text keep working; older products only have this column.
    description: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    // Rich description (sanitized HTML from the product form's editor). Null for products saved
    // before the editor existed — those render `description` as plain text instead.
    descriptionHtml: {
      type: DataTypes.TEXT("medium"),
      allowNull: true,
    },
    // Customer-facing public product page (/p/<shareKey>) is only served while this is true and the
    // product is active. shareKey is random (never the numeric id) so the catalogue can't be walked,
    // and is kept when unpublishing so re-publishing restores the same link.
    isPublished: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    shareKey: {
      type: DataTypes.STRING(32),
      allowNull: true,
    },
    productType: {
      type: DataTypes.ENUM("NON_SERIAL", "SERIALIZED", "SOFTWARE", "HARDWARE_ORDER_BASED"),
      allowNull: false,
      defaultValue: "NON_SERIAL",
    },
    isActive: {
      type: DataTypes.BOOLEAN,
      defaultValue: true,
    },
    // false for products quick-added from the Sells form without "Save as New Product" — the
    // row still exists (a SaleItem needs a real productId to track stock/fulfillment) but it's
    // scoped to that one transaction and left out of the master product catalog and its filters.
    isMasterProduct: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: true,
    },
    // Only read for non-catalog products (isMasterProduct: false — "Other" and Quick Add): whether
    // a sale line of it gets an Outgoing Courier entry. The Quick Add modal sets it false for a
    // Software item (nothing to ship — the line is fulfilled directly, like a SOFTWARE product).
    // See inventory.service.js#shipsViaCourier.
    createsCourierEntry: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: true,
    },
    // SOFTWARE only: the one PDF attached to this item (services/softwarePdf.service.js). Stored at
    // <UPLOAD_DIR>/software/<pdfKey>.pdf; pdfKey is a random UUID and also the public link's key, so
    // replacing or removing the PDF makes the old link stop working.
    pdfKey: {
      type: DataTypes.STRING(36),
      allowNull: true,
    },
    pdfName: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    pdfSize: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    // LEGACY — photos now live in the product_images table (models/productImage.model.js). This
    // column only holds a file name under backend/uploads/products that hasn't been moved into the
    // DB yet; migrateLegacyProductImageFiles (services/productImage.service.js) moves it on server
    // start and nulls it. Kept in the model so sync({alter:true}) doesn't drop it before that runs.
    imageFile: {
      type: DataTypes.STRING,
      allowNull: true,
    },
  },
  {
    tableName: "products",
    timestamps: true,
    // Named (not inline column-level unique:true) so sync({alter:true}) recognizes this index on
    // restart instead of adding a duplicate each time. NULLs (never published) are always distinct.
    indexes: [{ name: "products_share_key_unique", unique: true, fields: ["shareKey"] }],
  }
);

module.exports = Product;
