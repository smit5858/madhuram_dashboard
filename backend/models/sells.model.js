const { DataTypes } = require("sequelize");
const sequelize = require("../config/db");

const Sale = sequelize.define(
  "Sale",
  {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: true,
    },
    invoiceNumber: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    platform: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    customerId: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: {
        model: "customers",
        key: "id",
      },
    },
    customerName: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    customerNumber: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    // "Multiple" is a derived/read-only value — never chosen by a user — set automatically
    // whenever this sale's collected amount was split across more than one distinct payment
    // method (see order.service.js#recomputeSalePaymentMethod). The itemized breakdown always
    // lives in the Payment rows (sale_payments/`payments` association); this column is only a
    // quick-glance summary for lists/exports/filters.
    paymentMethod: {
      type: DataTypes.ENUM("Cash", "UPI", "Card", "BankTransfer", "Other", "Multiple"),
      allowNull: true,
    },
    // Legacy single-account column, superseded by the sale_bank_accounts join table (see
    // models/index.js) which allows selecting multiple accounts. Kept in sync as the first
    // selected account for any code that still reads it directly.
    bankAccountId: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: {
        model: "bank_accounts",
        key: "id",
      },
    },
    city: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    fromAddress: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    pincode: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    sellingAmount: {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: false,
      defaultValue: 0,
    },
    collectedAmount: {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: false,
      defaultValue: 0,
    },
    // Backend-computed: (sellingAmount + courierCharge) - collectedAmount, floored at 0 —
    // overpayment is allowed and shows up as extra collectedAmount, never a negative pendingAmount.
    pendingAmount: {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: false,
      defaultValue: 0,
    },
    // Backend-computed, refunded portion of collectedAmount
    refundedAmount: {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: false,
      defaultValue: 0,
    },
    // Backend-derived from sellingAmount/collectedAmount/refundedAmount — never set directly
    paymentStatus: {
      type: DataTypes.ENUM("UNPAID", "PARTIALLY_PAID", "PAID", "REFUNDED", "PARTIALLY_REFUNDED"),
      allowNull: false,
      defaultValue: "UNPAID",
    },
    // Backend-derived aggregate of item.fulfillmentStatus — independent of paymentStatus
    fulfillmentStatus: {
      type: DataTypes.ENUM("PENDING", "PARTIALLY_FULFILLED", "FULFILLED", "BACKORDERED", "CANCELLED"),
      allowNull: false,
      defaultValue: "PENDING",
    },
    status: {
      type: DataTypes.ENUM("PENDING", "CONFIRMED", "FULFILLED", "CANCELLED"),
      defaultValue: "PENDING",
    },
    notes: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    // The date this sale actually happened on — user-editable, defaults to today at entry time.
    // Independent of createdAt (the record's own insert timestamp, which never changes on edit).
    saleDate: {
      type: DataTypes.DATEONLY,
      allowNull: false,
      defaultValue: DataTypes.NOW,
    },
    createdBy: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: {
        model: "users",
        key: "id",
      },
    },
    // Set once, at creation, for a Sale auto-created from a Lead marked Complete (see
    // lead.controller.js#ensureSaleForLead). Null for every ordinary manually-created sale.
    // The unique index is the authoritative guard against creating a second Sale for the same
    // Lead (multiple NULLs are treated as distinct by MySQL, so it never affects other sales).
    leadId: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: {
        model: "leads",
        key: "id",
      },
    },
    // Who this order is being sent to/handled by. Defaults to "Madhuram Motor" for the
    // common case; editable when an order is sent by/to another party.
    to: {
      type: DataTypes.STRING,
      allowNull: true,
      defaultValue: "Madhuram Motor",
    },
    // Optional courier company chosen at sale-entry time — seeds Courier.courierName on the
    // record(s) auto-created for this sale (see orderService.createOrder); still freely
    // editable per-record afterward from the Courier module.
    courierName: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    // Shipping/courier charge entered on the Sale form itself — a plain additive amount on this
    // sale's header, distinct from the monthly CourierCharge aggregate shown on the Couriers page
    // (see models/courierCharge.model.js). Never negative; defaults to 0 (no charge).
    courierCharge: {
      type: DataTypes.DECIMAL(10, 2),
      allowNull: false,
      defaultValue: 0,
    },
    // Cancellation tracking — set once by order.service.js#cancelOrder, null on every active sale.
    // The full audit trail (items/stock/courier/accounts snapshots) lives in sale_cancellation_logs.
    cancelledBy: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: {
        model: "users",
        key: "id",
      },
    },
    cancelledAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    cancelReason: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    // true = units went back to stock, false = written off. Null until cancelled.
    restocked: {
      type: DataTypes.BOOLEAN,
      allowNull: true,
    },
    // True while any active line has an auto-picked serial nobody has confirmed yet, or a serial
    // shortfall. Derived, kept in sync by inventory.service.js#refreshSerialReview.
    needsSerialReview: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
  },
  {
    tableName: "sells",
    timestamps: true,
    // Named index, not inline unique:true — see role.model.js for why.
    indexes: [
      { unique: true, fields: ["invoiceNumber"] },
      { unique: true, fields: ["leadId"] },
      { name: "sells_needs_serial_review", fields: ["needsSerialReview"] },
    ],
  }
);

module.exports = Sale;
