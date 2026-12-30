const { DataTypes } = require("sequelize");
const sequelize = require("../config/db");

const SaleItem = sequelize.define(
  "SaleItem",
  {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: true,
    },
    saleId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: {
        model: "sells",
        key: "id",
      },
    },
    productId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: {
        model: "products",
        key: "id",
      },
    },
    quantity: {
      type: DataTypes.INTEGER,
      allowNull: false,
      validate: {
        min: 1,
      },
    },
    sellingPrice: {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: true,
      defaultValue: 0,
    },
    // PENDING              = not yet allocated
    // PARTIALLY_FULFILLED  = some units shipped/delivered, some still allocated/backordered
    // FULFILLED            = all requested units shipped/delivered
    // BACKORDERED          = some/all units awaiting stock, none shipped yet
    // CANCELLED            = line was removed from the sale (after dispatch: see returnPendingQuantity)
    fulfillmentStatus: {
      type: DataTypes.ENUM("PENDING", "PARTIALLY_FULFILLED", "FULFILLED", "BACKORDERED", "CANCELLED"),
      defaultValue: "PENDING",
    },
    // Deprecated — superseded by allocatedQuantity/fulfilledQuantity/backorderedQuantity below.
    // Kept (not renamed) because Sequelize sync(alter:true) cannot safely rename columns.
    shortageQuantity: {
      type: DataTypes.INTEGER,
      defaultValue: 0,
    },
    // Reserved for this order, not yet shipped/delivered
    allocatedQuantity: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
    },
    // Actually shipped / license delivered — immutable historical fact, never decremented by returns
    fulfilledQuantity: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
    },
    // Requested but no stock exists yet — pending a future receiveStock's FIFO sweep
    backorderedQuantity: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
    },
    // Informational counter — does not decrement fulfilledQuantity
    returnedQuantity: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
    },
    // A line removed or swapped AFTER dispatch (order.service.js#closeDispatchedLine): it's CANCELLED,
    // and this many units are still with the courier/customer. Stock only changes when they're
    // received back (order.service.js#receiveReturnedItem), which counts this down to 0.
    returnPendingQuantity: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
    },
    removedAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    // Plain column, no foreign key: history must outlive a deleted user.
    removedBy: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    // Set on a line sent in exchange for a dispatched one — the removed line's id. Plain column.
    // When several lines came back in one exchange: the first of them (see exchangeGroupId).
    replacesSaleItemId: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    // Set on every line taken back in one exchange — the id of the first of them, which is what the
    // lines sent instead carry in replacesSaleItemId. NULL = plain return. Plain column.
    exchangeGroupId: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    // Free-text line note — primarily used by Quick Add Product items from the Sells form
    // (see Sells.tsx QuickAddProductModal) to record why a one-off item was included.
    notes: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    // Whether this line's serial units were picked by a user (true) or only held by
    // reserveStock's FIFO fallback (false). FIFO-held units still back the reservation but are
    // never shown as "selected" in the Courier serial picker — the user must choose them.
    // NULL = line created before this flag existed; treated as user-picked.
    serialsManuallySelected: {
      type: DataTypes.BOOLEAN,
      allowNull: true,
      defaultValue: null,
    },
    // SERIALIZED lines only: shipped units with no serial unit on record, because none was
    // AVAILABLE when the line went out. Kept in sync by inventory.service.js#refreshSerialReview.
    // These units still count against stock until someone fills them from the serial picker.
    serialShortfall: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
    },
  },
  {
    tableName: "sells_items",
    timestamps: true,
  }
);

module.exports = SaleItem;
