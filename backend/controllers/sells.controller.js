const { Sale, SaleItem, Product, Customer, User, SerialUnit, Courier, Payment, BankAccount, SaleBankAccount, SaleCancellationLog, Route, UserPermission } = require("../models");
const sequelize = require("../config/db");
const { Op } = require("sequelize");
const orderService = require("../services/order.service");
const inventoryService = require("../services/inventory.service");
const { generateSalesExcel, generateSalesPdf } = require("../services/salesExport.service");
const { generateSaleInvoicePdf } = require("../services/saleInvoice.service");
const { canViewAllRecords, canReturnExchange } = require("../helper/permissionScope");
const { syncIncomeForSaleUpdate } = require("../services/incomeSync.service");
const { recalculateDay } = require("../services/dailyBalance.service");
const customerLedgerService = require("../services/customerLedger.service");
const { normalizeCustomerType } = require("../helper/customerType");

// Attaches each sale's live customer-account balance (advance/pending, carried across ALL of
// that customer's sales — not this sale's own pendingAmount) as `customerLedgerBalance`. One
// batched query for the whole list, not N+1 — see customerLedger.service.js#getCustomerBalances.
const attachLedgerBalances = async (sales) => {
  const customerIds = sales.map((s) => s.customerId).filter(Boolean);
  const balances = await customerLedgerService.getCustomerBalances(customerIds);
  return sales.map((sale) => {
    const json = sale.toJSON ? sale.toJSON() : sale;
    json.customerLedgerBalance = sale.customerId
      ? balances.get(sale.customerId) || { amount: 0, status: "SETTLED", label: "Settled" }
      : null;
    return json;
  });
};

// Attaches `hasCourierEntries` (whether the sale currently has at least one active,
// non-CANCELLED Courier record). One batched query for the whole list, not N+1. (Every new sale
// gets courier entries — see orderService.ensureCourierEntriesForSale; this flag is informational.)
const attachCourierEntryFlags = async (sales) => {
  const saleIds = sales.map((s) => s.id).filter(Boolean);
  if (saleIds.length === 0) return sales;

  const rows = await Courier.findAll({
    where: { saleId: { [Op.in]: saleIds }, status: { [Op.ne]: "CANCELLED" } },
    attributes: ["saleId"],
    group: ["saleId"],
    raw: true,
  });
  const withCourier = new Set(rows.map((r) => r.saleId));

  return sales.map((sale) => {
    sale.hasCourierEntries = withCourier.has(sale.id);
    return sale;
  });
};

const errorResponse = (res, err) => {
  const status = err.statusCode || 500;
  return res.status(status).json({ success: false, message: err.message });
};

/**
 * Builds the Sells list where-clause (ownership scope + platform/paymentMethod/status/city/
 * customerName/date-range filters). Used identically by getSales (list) and exportSales
 * (export) so the table and the exported file can never diverge.
 */
const buildSalesWhere = async (user, query) => {
  const canViewAll = user && (await canViewAllRecords(user, "/sells"));
  const { platform, paymentMethod, status, city, startDate, endDate, customerName, invoiceNumber, search, userId, createdBy } = query;

  const where = {};

  // Ownership filter: a viewAllRecords-granted user (Admin or otherwise) can filter by
  // userId/createdBy; everyone else is locked to req.user.id
  if (canViewAll) {
    const targetUser = userId || createdBy;
    if (targetUser) {
      where.createdBy = targetUser;
    }
  } else {
    where.createdBy = user.id;
  }

  if (platform) where.platform = { [Op.like]: `%${platform}%` };
  // Matches any sale that used this method for at least one of its (possibly several) payments —
  // not just a sale whose header paymentMethod is an exact match — so filtering by "Cash" still
  // finds a split Cash+UPI order (header value "Multiple") that included a Cash payment.
  if (paymentMethod) {
    const matchingSaleIds = await Payment.findAll({
      where: { method: paymentMethod },
      attributes: ["saleId"],
      group: ["saleId"],
      raw: true,
    });
    where.id = { [Op.in]: matchingSaleIds.map((row) => row.saleId).concat([-1]) };
  }
  if (status) where.status = status;
  if (city) where.city = { [Op.like]: `%${city}%` };
  // "Needs serial review": auto-picked serial not yet confirmed, or a shipped unit without one.
  if (query.needsSerialReview === "true" || query.needsSerialReview === true) where.needsSerialReview = true;

  const searchTerms = [];
  const customerSearch = (customerName || search || "").trim();
  const invoiceSearch = (invoiceNumber || search || "").trim();
  const productSearch = (search || "").trim();

  if (customerSearch) {
    searchTerms.push(
      { customerName: { [Op.like]: `%${customerSearch}%` } },
      { customerNumber: { [Op.like]: `%${customerSearch}%` } }
    );
  }
  if (invoiceSearch) {
    searchTerms.push({ invoiceNumber: { [Op.like]: `%${invoiceSearch}%` } });
  }
  if (productSearch) {
    const matchingProductSaleIds = await SaleItem.findAll({
      include: [{ model: Product, where: { name: { [Op.like]: `%${productSearch}%` } }, attributes: [] }],
      attributes: ["saleId"],
      group: ["saleId"],
      raw: true,
    });
    if (matchingProductSaleIds.length) {
      searchTerms.push({ id: { [Op.in]: matchingProductSaleIds.map((row) => row.saleId).concat([-1]) } });
    }
  }

  if (searchTerms.length) {
    where[Op.or] = searchTerms;
  }

  if (startDate || endDate) {
    where.createdAt = {};
    if (startDate) where.createdAt[Op.gte] = new Date(startDate);
    if (endDate) {
      const end = new Date(endDate);
      end.setHours(23, 59, 59, 999);
      where.createdAt[Op.lte] = end;
    }
  }

  return where;
};

// POST /sells
exports.createSale = async (req, res) => {
  try {
    const user = req.user;
    // Every sale gets courier entries (Courier and Office Pickup alike): the Courier Worker picks
    // serials there and stock is deducted at dispatch. A client-sent createCourierEntry is ignored.
    const sale = await orderService.createOrder({ ...req.body, createCourierEntry: true, userId: user.id });
    return res.status(201).json({ success: true, message: "Sale created successfully", data: sale });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// GET /sells
exports.getSales = async (req, res) => {
  try {
    const user = req.user;
    const where = await buildSalesWhere(user, req.query);
    const pageNum = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const limitNum = Math.max(parseInt(req.query.limit, 10) || 10, 1);
    const offset = (pageNum - 1) * limitNum;

    const { count, rows } = await Sale.findAndCountAll({
      where,
      include: [
        { model: Customer, as: "customer", attributes: ["id", "name", "phone", "email", "address", "city", "pincode", "customerType", "customerCategory"] },
        {
          model: SaleItem,
          as: "items",
          include: [{ model: Product, attributes: ["id", "name", "productType"] }],
        },
        { model: User, as: "creator", attributes: ["id", "name", "email"] },
        { model: User, as: "canceller", attributes: ["id", "name"] },
        { model: BankAccount, as: "bankAccount", attributes: ["id", "bankName", "accountHolderName", "accountNumber"] },
        {
          model: SaleBankAccount,
          as: "bankPayments",
          attributes: ["id", "bankAccountId", "amount"],
          include: [{ model: BankAccount, as: "bankAccount", attributes: ["id", "bankName", "accountHolderName", "accountNumber"] }],
        },
      ],
      order: [["createdAt", "DESC"]],
      limit: limitNum,
      offset,
      distinct: true,
    });

    const data = await attachCourierEntryFlags(await attachLedgerBalances(rows));
    return res.status(200).json({
      success: true,
      data,
      meta: {
        page: pageNum,
        limit: limitNum,
        total: count,
        totalPages: Math.ceil(count / limitNum) || 1,
      },
    });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// GET /sells/export?format=pdf|excel — exports the same filtered dataset as getSales (via
// buildSalesWhere) so the table and the exported file can never diverge.
exports.exportSales = async (req, res) => {
  try {
    const user = req.user;
    const where = await buildSalesWhere(user, req.query);

    const sales = await Sale.findAll({
      where,
      include: [
        { model: Customer, as: "customer", attributes: ["id", "name", "phone", "email", "address", "city", "pincode", "customerType", "customerCategory"] },
        {
          model: SaleItem,
          as: "items",
          include: [{ model: Product, attributes: ["id", "name", "productType"] }],
        },
        { model: User, as: "creator", attributes: ["id", "name", "email"] },
        { model: User, as: "canceller", attributes: ["id", "name"] },
        { model: BankAccount, as: "bankAccount", attributes: ["id", "bankName", "accountHolderName", "accountNumber"] },
        { model: Payment, as: "payments", attributes: ["id", "amount", "method"] },
      ],
      order: [["createdAt", "DESC"]],
    });

    const format = req.query.format === "pdf" ? "pdf" : "excel";
    if (format === "pdf") {
      return generateSalesPdf(sales, res);
    }
    return await generateSalesExcel(sales, res);
  } catch (err) {
    return errorResponse(res, err);
  }
};

// GET /sells/totals — accepts the same filters as the list (search, status, userId, date
// range, ...) via buildSalesWhere, so the Sells page summary cards always match the table's
// current filters. Date range is optional (all-time totals when absent), so a dashboard can
// reuse this one endpoint for "Today"/"This month" KPIs instead of a separate aggregate.
exports.getSellsTotals = async (req, res) => {
  try {
    const user = req.user;
    const canViewAll = user && (await canViewAllRecords(user, "/sells"));
    const where = await buildSalesWhere(user, req.query);
    // CANCELLED sales are excluded unless the caller explicitly filters for them.
    if (!where.status) where.status = { [Op.ne]: "CANCELLED" };

    const totals = await Sale.findAll({
      where,
      attributes: [
        [sequelize.fn("SUM", sequelize.col("sellingAmount")), "totalSellingAmount"],
        [sequelize.fn("SUM", sequelize.col("collectedAmount")), "totalCollectedAmount"],
        [sequelize.fn("SUM", sequelize.col("pendingAmount")), "totalPendingAmount"],
        [sequelize.fn("COUNT", sequelize.col("id")), "totalSalesCount"],
      ],
      raw: true,
    });

    const result = totals[0] || {};
    return res.status(200).json({
      success: true,
      data: {
        totalSellingAmount: parseFloat(result.totalSellingAmount) || 0,
        totalCollectedAmount: parseFloat(result.totalCollectedAmount) || 0,
        totalPendingAmount: parseFloat(result.totalPendingAmount) || 0,
        totalSalesCount: parseInt(result.totalSalesCount, 10) || 0,
        scope: canViewAll ? (where.createdBy ? "USER_FILTERED" : "ALL") : "OWN_ONLY",
      },
    });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// GET /sells/daily-trend?startDate=&endDate= — Sales dashboard revenue trend chart. Same
// ownership scope as getSellsTotals (a non-viewAll user must only ever see their own sales
// here too), grouped by calendar date of createdAt, excluding CANCELLED like every other
// sells total.
exports.getSalesDailyTrend = async (req, res) => {
  try {
    const user = req.user;
    const canViewAll = user && (await canViewAllRecords(user, "/sells"));
    const { startDate, endDate } = req.query;
    const where = { status: { [Op.ne]: "CANCELLED" } };

    if (!canViewAll) {
      where.createdBy = user.id;
    }

    if (startDate || endDate) {
      where.createdAt = {};
      if (startDate) where.createdAt[Op.gte] = new Date(startDate);
      if (endDate) {
        const end = new Date(endDate);
        end.setHours(23, 59, 59, 999);
        where.createdAt[Op.lte] = end;
      }
    }

    const rows = await Sale.findAll({
      where,
      attributes: [
        [sequelize.fn("DATE", sequelize.col("createdAt")), "date"],
        [sequelize.fn("SUM", sequelize.col("sellingAmount")), "totalSelling"],
        [sequelize.fn("COUNT", sequelize.col("id")), "salesCount"],
      ],
      group: [sequelize.fn("DATE", sequelize.col("createdAt"))],
      order: [[sequelize.fn("DATE", sequelize.col("createdAt")), "ASC"]],
      raw: true,
    });

    return res.status(200).json({
      success: true,
      data: rows.map((row) => ({
        date: row.date,
        totalSelling: parseFloat(row.totalSelling) || 0,
        salesCount: parseInt(row.salesCount, 10) || 0,
      })),
    });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// GET /sells/:id
exports.getSaleById = async (req, res) => {
  try {
    const { id } = req.params;
    const user = req.user;
    const canViewAll = user && (await canViewAllRecords(user, "/sells"));

    const sale = await Sale.findByPk(id, {
      include: [
        { model: Customer, as: "customer", attributes: ["id", "name", "phone", "email", "address", "city", "pincode", "customerType", "customerCategory"] },
        {
          model: SaleItem,
          as: "items",
          include: [
            { model: Product, attributes: ["id", "name", "description", "productType", "isMasterProduct", "createsCourierEntry"] },
            { model: SerialUnit, attributes: ["id", "serialNumber", "status", "autoPicked", "confirmedAt"] },
            { model: Courier, attributes: ["id", "courierName", "trackId", "pending", "completedDate", "quantity", "status"] },
          ],
        },
        { model: User, as: "creator", attributes: ["id", "name", "email"] },
        { model: User, as: "canceller", attributes: ["id", "name"] },
        {
          model: SaleCancellationLog,
          as: "cancellationLogs",
          attributes: ["id", "reason", "restocked", "stockChanges", "courierSnapshot", "accountsSnapshot", "externalCourierCancelStatus", "createdAt"],
          include: [{ model: User, as: "canceller", attributes: ["id", "name"] }],
        },
        { model: BankAccount, as: "bankAccount", attributes: ["id", "bankName", "accountHolderName", "accountNumber"] },
        {
          model: SaleBankAccount,
          as: "bankPayments",
          attributes: ["id", "bankAccountId", "amount"],
          include: [{ model: BankAccount, as: "bankAccount", attributes: ["id", "bankName", "accountHolderName", "accountNumber"] }],
        },
        {
          model: Payment,
          as: "payments",
          include: [
            { model: User, as: "creator", attributes: ["id", "name"] },
            { model: BankAccount, as: "bankAccount", attributes: ["id", "bankName", "accountHolderName", "accountNumber"] },
          ],
        },
      ],
      order: [[{ model: Payment, as: "payments" }, "createdAt", "ASC"]],
    });

    if (!sale) {
      return res.status(404).json({ success: false, message: "Sale not found" });
    }

    if (!canViewAll && sale.createdBy !== user.id) {
      return res.status(403).json({ success: false, message: "Forbidden: You do not have permission to view this sale" });
    }

    const [data] = await attachCourierEntryFlags(await attachLedgerBalances([sale]));
    // Per-item: a dispatched line's quantity is fixed, and removing or swapping it means the product
    // has to come back (orderService.closeDispatchedLine) — lets the Edit form lock and warn.
    for (const item of data.items || []) {
      item.isDispatched = orderService.isLineDispatched(item, item.Product, item.Couriers);
    }
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// GET /sells/:id/invoice.pdf — simple customer receipt (not a GST invoice) for one sale, used by
// the Sells page Share action. Same read permission + ownership scope as getSaleById.
exports.getSaleInvoicePdf = async (req, res) => {
  try {
    const { id } = req.params;
    const user = req.user;
    const canViewAll = user && (await canViewAllRecords(user, "/sells"));

    const sale = await Sale.findByPk(id, {
      include: [
        { model: Customer, as: "customer", attributes: ["id", "name", "phone", "address", "city", "pincode"] },
        { model: SaleItem, as: "items", include: [{ model: Product, attributes: ["id", "name"] }] },
        { model: Payment, as: "payments", attributes: ["id", "amount", "method", "transactionRef", "createdAt"] },
      ],
      order: [
        [{ model: SaleItem, as: "items" }, "id", "ASC"],
        [{ model: Payment, as: "payments" }, "createdAt", "ASC"],
      ],
    });

    if (!sale) {
      return res.status(404).json({ success: false, message: "Sale not found" });
    }
    if (!canViewAll && sale.createdBy !== user.id) {
      return res.status(403).json({ success: false, message: "Forbidden: You do not have permission to view this sale" });
    }

    return generateSaleInvoicePdf(sale, res);
  } catch (err) {
    if (res.headersSent) return res.destroy(err);
    return errorResponse(res, err);
  }
};

// PUT /sells/:id — header edits only, never touches items/stock/fulfillment
exports.updateSale = async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const { id } = req.params;
    const user = req.user;
    const canViewAll = user && (await canViewAllRecords(user, "/sells"));

    const {
      platform,
      customerId,
      customerName,
      customerNumber,
      bankPayments,
      payments,
      city,
      fromAddress,
      pincode,
      sellingAmount,
      status,
      notes,
      saleDate,
      to,
      courierName,
      courierCharge,
      customerType,
      customerCategory,
    } = req.body || {};

    let typeFields;
    try {
      typeFields = normalizeCustomerType(customerType, customerCategory);
    } catch (typeErr) {
      await t.rollback();
      return res.status(400).json({ success: false, message: typeErr.message });
    }

    const sale = await Sale.findByPk(id, { transaction: t, lock: true });
    if (!sale) {
      await t.rollback();
      return res.status(404).json({ success: false, message: "Sale not found" });
    }

    if (!canViewAll && sale.createdBy !== user.id) {
      await t.rollback();
      return res.status(403).json({ success: false, message: "Forbidden: You do not have permission to update this sale" });
    }

    if (platform !== undefined) sale.platform = platform;
    if (customerId !== undefined) sale.customerId = customerId;
    if (customerName !== undefined) sale.customerName = customerName;
    if (customerNumber !== undefined) sale.customerNumber = customerNumber;
    if (city !== undefined) sale.city = city;
    if (fromAddress !== undefined) sale.fromAddress = fromAddress;
    if (pincode !== undefined) sale.pincode = pincode;
    // Dealer / Regular lives on the customer, not the sale — save it on the linked customer.
    if (typeFields && sale.customerId) {
      await Customer.update(typeFields, { where: { id: sale.customerId }, transaction: t });
    }
    // Cancelling (or un-cancelling) must go through PATCH /sells/:id/cancel so stock, courier,
    // accounts and the audit log change together — a plain status edit would skip all of that.
    if (status !== undefined && status !== sale.status && (status === "CANCELLED" || sale.status === "CANCELLED")) {
      await t.rollback();
      return res.status(400).json({ success: false, message: "Use the Cancel Sale action to cancel a sale; a cancelled sale cannot be reactivated" });
    }
    if (status !== undefined) sale.status = status;
    if (notes !== undefined) sale.notes = notes;
    if (saleDate !== undefined) sale.saleDate = saleDate;
    if (to !== undefined) sale.to = to || "Madhuram Motor";
    if (courierName !== undefined) sale.courierName = courierName || null;

    const previousCourierCharge = parseFloat(sale.courierCharge) || 0;
    if (courierCharge !== undefined) {
      const parsedCourierCharge = courierCharge === null || courierCharge === "" ? 0 : parseFloat(courierCharge);
      if (isNaN(parsedCourierCharge) || parsedCourierCharge < 0) {
        await t.rollback();
        return res.status(400).json({ success: false, message: "Courier charge must be a non-negative number" });
      }
      sale.courierCharge = parsedCourierCharge;
    }

    if (sellingAmount !== undefined) sale.sellingAmount = parseFloat(sellingAmount);
    // Recomputed again below if `payments` adds/corrects a payment — this covers the
    // sellingAmount/courierCharge-only edit case (no new payment) so pendingAmount/paymentStatus
    // never go stale. Order total = sellingAmount + courierCharge, not sellingAmount alone.
    sale.pendingAmount = Math.max(0, orderService.computeOrderTotal(sale.sellingAmount, sale.courierCharge) - parseFloat(sale.collectedAmount));
    sale.paymentStatus = orderService.computePaymentStatus({
      sellingAmount: parseFloat(sale.sellingAmount),
      collectedAmount: parseFloat(sale.collectedAmount),
      refundedAmount: parseFloat(sale.refundedAmount),
      courierCharge: parseFloat(sale.courierCharge) || 0,
    });

    // Bank Account field — shown every time regardless of Payment Method, optional, and lets
    // the sale's collected amount be split across multiple bank accounts (each with its own
    // amount — see saleBankAccount.model.js). Validated against the sale's (possibly
    // just-updated) collectedAmount so the rows never claim more than was actually paid.
    // bankAccountId stays in sync as the first allocation's bank for any reader that still
    // uses the legacy single-account column.
    let bankPaymentRows;
    if (bankPayments !== undefined) {
      bankPaymentRows = orderService.normalizeBankPayments(bankPayments, parseFloat(sale.collectedAmount) || 0, sale.paymentMethod);
      sale.bankAccountId = bankPaymentRows[0]?.bankAccountId || null;
    }

    // Keep the customer's ledger debit in sync with this sale's own order total (selling amount +
    // courier charge) — otherwise editing either here leaves the original CustomerLedgerEntry
    // stale and the two screens (Sells vs. Debited/CustomerLedger) silently disagree on how much
    // the customer owes.
    if (sellingAmount !== undefined || courierCharge !== undefined) {
      await customerLedgerService.updateSaleDebit(sale.id, sale.customerId, orderService.computeOrderTotal(sale.sellingAmount, sale.courierCharge), {
        transaction: t,
        userId: user.id,
      });
    }

    // New payment entries submitted with this edit — e.g. the Sales member finishing a
    // Lead-originated sale that started at ₹0 fills in the actual amount(s) collected right in
    // this form, possibly split across more than one method. Each entry becomes its own Payment
    // row and customer-ledger entry (see orderService.applyPaymentsToSale) — a positive amount is
    // a real payment received, a negative one corrects an earlier over-collection. Mutates
    // collectedAmount/pendingAmount/paymentStatus/paymentMethod on `sale` in-memory; persisted by
    // the single sale.save() below together with every other header edit in this request.
    if (payments !== undefined) {
      await orderService.applyPaymentsToSale(sale, payments, { userId: user.id }, { transaction: t });
    }

    // A sale that was fully paid (so had no ledger rows) but now owes something after this edit
    // enters Account → Debited here; a no-op otherwise.
    await customerLedgerService.syncSaleLedger(sale, { transaction: t, userId: user.id });

    await sale.save({ transaction: t });

    if (bankPaymentRows !== undefined) {
      await SaleBankAccount.destroy({ where: { saleId: sale.id }, transaction: t });
      if (bankPaymentRows.length > 0) {
        await SaleBankAccount.bulkCreate(
          bankPaymentRows.map((row) => ({ saleId: sale.id, bankAccountId: row.bankAccountId, amount: row.amount })),
          { transaction: t }
        );
      }
    }

    // Every line with stock still to go out has a courier entry — creates them on a Lead's
    // placeholder sale's first save; a no-op otherwise. See orderService.ensureCourierEntriesForSale.
    if (sale.status !== "CANCELLED") {
      await orderService.ensureCourierEntriesForSale({ saleId: sale.id, userId: user.id }, { transaction: t });
    }

    // Edited courier charge → update the linked Outgoing Courier row (and the monthly Courier
    // Charge total) to match. Only on an actual change, so an unrelated sale edit never
    // overwrites a charge adjusted in the Courier module. See orderService.syncSaleCourierCharge.
    if ((parseFloat(sale.courierCharge) || 0) !== previousCourierCharge) {
      await orderService.syncSaleCourierCharge(sale.id, { transaction: t });
    }

    // Keep the linked Account → Income entry in sync with this edit (customer/payment/amount,
    // or removed outright if this update just cancelled the sale) — see
    // incomeSync.service.js#syncIncomeForSaleUpdate.
    const incomeEntryDate = await syncIncomeForSaleUpdate(sale, { transaction: t });

    await t.commit();

    if (incomeEntryDate) await recalculateDay(incomeEntryDate);

    return res.status(200).json({ success: true, message: "Sale updated successfully", data: sale });
  } catch (err) {
    if (!t.finished) await t.rollback();
    return errorResponse(res, err);
  }
};

// POST /sells/:id/items — adds a new product line to an existing sale, e.g. a Sales member
// finishing a Lead-originated sale that started with just one placeholder line (see
// lead.controller.js#ensureSaleForLead). Same ownership guard as updateSale.
// POST /sells/quick-add-product — backs the "Quick Add Product" modal on the Sells form (both new
// and edit). Not scoped to a saleId: a brand-new sale doesn't have one yet when this fires, so the
// created product is just handed back for the form to add as a local line item, same as any other
// product picked from the catalog.
exports.quickAddProduct = async (req, res) => {
  try {
    const { name, itemType } = req.body || {};
    const product = await orderService.quickAddProduct({ name, itemType });
    return res.status(201).json({ success: true, message: "Product saved for this sale only — not added to the master product catalog", data: product });
  } catch (err) {
    return errorResponse(res, err);
  }
};

exports.addSaleItem = async (req, res) => {
  try {
    const { id } = req.params;
    const user = req.user;
    const canViewAll = user && (await canViewAllRecords(user, "/sells"));

    const sale = await Sale.findByPk(id);
    if (!sale) {
      return res.status(404).json({ success: false, message: "Sale not found" });
    }
    if (!canViewAll && sale.createdBy !== user.id) {
      return res.status(403).json({ success: false, message: "Forbidden: You do not have permission to update this sale" });
    }

    // serialNumbers is deliberately not read — serials are assigned only in the Courier module.
    const { productId, quantity, sellingPrice, notes } = req.body || {};
    const item = await orderService.addOrderItem({ saleId: sale.id, productId, quantity, sellingPrice, notes, userId: user.id });
    return res.status(201).json({ success: true, message: "Product added to sale", data: item });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// PUT /sells/:id/items/:itemId — edits an existing line's price and/or quantity (the other half
// of finishing a Sale's product details after the fact — see addSaleItem above).
exports.updateSaleItem = async (req, res) => {
  try {
    const { id, itemId } = req.params;
    const user = req.user;
    const canViewAll = user && (await canViewAllRecords(user, "/sells"));

    const sale = await Sale.findByPk(id);
    if (!sale) {
      return res.status(404).json({ success: false, message: "Sale not found" });
    }
    if (!canViewAll && sale.createdBy !== user.id) {
      return res.status(403).json({ success: false, message: "Forbidden: You do not have permission to update this sale" });
    }

    const { quantity, sellingPrice, notes } = req.body || {};
    const item = await orderService.updateOrderItem({ saleId: sale.id, saleItemId: itemId, quantity, sellingPrice, notes, userId: user.id });
    return res.status(200).json({ success: true, message: "Sale item updated", data: item });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// POST /sells/:id/items/:itemId/swap — replaces the line's product before dispatch (see
// orderService.swapOrderItem).
exports.swapSaleItem = async (req, res) => {
  try {
    const owned = await findOwnedSale(req, res, "Forbidden: You do not have permission to update this sale");
    if (!owned) return;
    const { productId, quantity, sellingPrice, notes } = req.body || {};
    const item = await orderService.swapOrderItem({
      saleId: owned.id,
      saleItemId: req.params.itemId,
      productId,
      quantity,
      sellingPrice,
      notes,
      userId: req.user.id,
      canReturnExchange: await canReturnExchange(req.user),
    });
    return res.status(200).json({ success: true, message: "Product swapped", data: item });
  } catch (err) {
    return errorResponse(res, err);
  }
};

const CANCEL_REASON_MIN = 5;
const CANCEL_REASON_MAX = 500;

// Returns an error message, or null when the cancel body is valid.
const validateCancelBody = ({ reason, restock }) => {
  if (typeof reason !== "string" || !reason.trim()) return "Reason is required";
  const trimmed = reason.trim();
  if (trimmed.length < CANCEL_REASON_MIN) return `Reason must be at least ${CANCEL_REASON_MIN} characters`;
  if (trimmed.length > CANCEL_REASON_MAX) return `Reason must be at most ${CANCEL_REASON_MAX} characters`;
  if (typeof restock !== "boolean") return "restock must be true or false";
  return null;
};

// Same ownership rule as every other per-sale action: a viewAllRecords user may act on any sale,
// everyone else only on sales they created. The route's authorize("/sells", "delete") runs first.
const findOwnedSale = async (req, res, forbiddenMessage) => {
  const user = req.user;
  const canViewAll = user && (await canViewAllRecords(user, "/sells"));
  const sale = await Sale.findByPk(req.params.id);
  if (!sale) {
    res.status(404).json({ success: false, message: "Sale not found" });
    return null;
  }
  if (!canViewAll && sale.createdBy !== user.id) {
    res.status(403).json({ success: false, message: forbiddenMessage });
    return null;
  }
  return sale;
};

const runCancel = async (req, res, { reason, restock }) => {
  const validationError = validateCancelBody({ reason, restock });
  if (validationError) {
    return res.status(400).json({ success: false, message: validationError });
  }

  const owned = await findOwnedSale(req, res, "Forbidden: You do not have permission to cancel this sale");
  if (!owned) return;
  if (owned.status === "CANCELLED") {
    return res.status(409).json({ success: false, message: "This sale is already cancelled" });
  }

  const { sale, log, customerBalance } = await orderService.cancelOrder({
    saleId: owned.id,
    userId: req.user.id,
    reason: reason.trim(),
    restock,
    ipAddress: req.ip || req.socket?.remoteAddress || null,
  });

  const canceller = await User.findByPk(req.user.id, { attributes: ["id", "name"] });
  const plain = sale.get({ plain: true });
  return res.status(200).json({
    success: true,
    message: restock ? "Sale cancelled and items restocked" : "Sale cancelled without restocking",
    data: {
      sale: { ...plain, canceller: canceller ? { id: canceller.id, name: canceller.name } : null },
      cancellation: {
        id: log.id,
        restocked: log.restocked,
        stockChanges: log.stockChanges,
        courierSnapshot: log.courierSnapshot,
        accountsSnapshot: log.accountsSnapshot,
        externalCourierCancelStatus: log.externalCourierCancelStatus,
      },
      customerBalance,
    },
  });
};

// PATCH /sells/:id/cancel — body: { reason: string (5–500 chars), restock: boolean }.
// Cancels the sale in one transaction (stock, courier, accounts, audit log) — see
// order.service.js#cancelOrder. 404 if missing, 409 if already cancelled (also re-checked under
// the row lock inside the transaction, so two concurrent cancels can't both succeed).
exports.cancelSale = async (req, res) => {
  try {
    const { reason, restock } = req.body || {};
    return await runCancel(req, res, { reason, restock });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// DELETE /sells/:id — legacy alias of PATCH /sells/:id/cancel kept for older clients.
// body: { reason, restock } or the old { reason, defective } shape (defective = !restock).
exports.deleteSale = async (req, res) => {
  try {
    const { reason, restock, defective } = req.body || {};
    return await runCancel(req, res, { reason, restock: typeof restock === "boolean" ? restock : !defective });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// GET /sells/:id/cancel-preview — read-only impact summary for the Cancel Sale modal.
exports.getCancelPreview = async (req, res) => {
  try {
    const owned = await findOwnedSale(req, res, "Forbidden: You do not have permission to cancel this sale");
    if (!owned) return;
    const data = await orderService.getCancelPreview({ saleId: owned.id });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// GET /sells/:id/payments
exports.getPayments = async (req, res) => {
  try {
    const { id } = req.params;
    const user = req.user;
    const canViewAll = user && (await canViewAllRecords(user, "/sells"));

    const sale = await Sale.findByPk(id);
    if (!sale) {
      return res.status(404).json({ success: false, message: "Sale not found" });
    }
    if (!canViewAll && sale.createdBy !== user.id) {
      return res.status(403).json({ success: false, message: "Forbidden: You do not have permission to view this sale's payments" });
    }

    const payments = await Payment.findAll({
      where: { saleId: id },
      include: [
        { model: User, as: "creator", attributes: ["id", "name"] },
        { model: BankAccount, as: "bankAccount", attributes: ["id", "bankName", "accountHolderName", "accountNumber"] },
      ],
      order: [["createdAt", "ASC"]],
    });

    return res.status(200).json({ success: true, data: payments });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// POST /sells/:id/payments — accepts either a `payments` array (one or more entries, e.g. the
// remaining balance collected as part Cash/part UPI in one go) or the older single
// {amount, method, bankAccountId, notes} shape, for backward compatibility.
exports.recordPayment = async (req, res) => {
  try {
    const { id } = req.params;
    const user = req.user;
    const { amount, method, bankAccountId, transactionRef, notes, payments } = req.body || {};

    const sale = Array.isArray(payments)
      ? await orderService.recordPayments({ saleId: id, payments, userId: user.id })
      : await orderService.recordPayment({ saleId: id, amount, method, bankAccountId, transactionRef, userId: user.id, notes });
    return res.status(200).json({ success: true, message: "Payment recorded successfully", data: sale });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// PUT /sells/:id/payments/:paymentId — edits one existing payment entry (amount/method/bank
// account/ref), e.g. correcting a mistyped amount. Recomputes the sale's collectedAmount/
// pendingAmount/paymentStatus and keeps the mirrored customer-ledger entry in sync — see
// orderService.updatePayment.
exports.updatePayment = async (req, res) => {
  try {
    const { id, paymentId } = req.params;
    const user = req.user;
    const canViewAll = user && (await canViewAllRecords(user, "/sells"));
    const { amount, method, bankAccountId, transactionRef, notes } = req.body || {};

    const sale = await orderService.updatePayment({
      saleId: id,
      paymentId,
      amount,
      method,
      bankAccountId,
      transactionRef,
      notes,
      canViewAll,
      userId: user.id,
    });
    return res.status(200).json({ success: true, message: "Payment updated successfully", data: sale });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// DELETE /sells/:id/payments/:paymentId — removes one existing payment entry outright and
// recomputes the sale's collectedAmount/pendingAmount/paymentStatus — see orderService.deletePayment.
exports.deletePayment = async (req, res) => {
  try {
    const { id, paymentId } = req.params;
    const user = req.user;
    const canViewAll = user && (await canViewAllRecords(user, "/sells"));

    const sale = await orderService.deletePayment({ saleId: id, paymentId, canViewAll, userId: user.id });
    return res.status(200).json({ success: true, message: "Payment deleted successfully", data: sale });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// POST /sells/:id/items/:itemId/return
exports.returnOrderItem = async (req, res) => {
  try {
    const { itemId } = req.params;
    const user = req.user;
    const { quantity, reason, refundAmount, serialNumbers, defective } = req.body || {};

    const item = await orderService.returnItem({
      saleItemId: itemId,
      quantity,
      reason,
      refundAmount,
      serialNumbers,
      defective: !!defective,
      userId: user.id,
    });
    return res.status(200).json({ success: true, message: "Return recorded successfully", data: item });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// POST /sells/:id/items/:itemId/cancel
exports.cancelOrderItem = async (req, res) => {
  try {
    const { itemId } = req.params;
    const user = req.user;
    const { reason, defective } = req.body || {};
    const owned = await findOwnedSale(req, res, "Forbidden: You do not have permission to update this sale");
    if (!owned) return;

    const item = await orderService.cancelOrderItem({
      saleId: owned.id,
      saleItemId: itemId,
      reason,
      defective: !!defective,
      userId: user.id,
      canReturnExchange: await canReturnExchange(user),
    });
    return res.status(200).json({ success: true, message: "Product removed from the sale", data: item });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// POST /sells/:id/return-exchange — products already sent out come back, new ones may go out instead.
// Body: { returns: [{ saleItemId, quantity, serialUnitIds? }], newItems?: [{ productId, quantity, sellingPrice, notes? }],
//         settlement?: { direction: "REFUND" | "COLLECT", payments: [{ method, amount, bankAccountId?, transactionRef? }] } }
exports.returnExchange = async (req, res) => {
  try {
    const owned = await findOwnedSale(req, res, "Forbidden: You do not have permission to update this sale");
    if (!owned) return;
    const { returns, newItems, settlement } = req.body || {};
    const data = await orderService.returnExchange({ saleId: owned.id, returns, newItems, settlement, userId: req.user.id });
    const message =
      data.newItemIds.length > 0
        ? "Exchange created. The new products have their own courier entry."
        : "Return created. Mark it as received when the product is back.";
    return res.status(200).json({ success: true, message, data });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// ---- Returns of products removed/swapped after dispatch ----------------------------------------
// Shared by the Sales and Courier teams, same access rule as serial review (loadSaleForSerials).

// GET /sells/:id/pending-returns
exports.getPendingReturns = async (req, res) => {
  try {
    const sale = await loadSaleForSerials(req, { write: false });
    return res.status(200).json({ success: true, data: await orderService.getPendingReturns(sale.id) });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// POST /sells/:id/items/:itemId/receive-return — { quantity } or { serialUnitIds }, damaged?
exports.receiveReturnedItem = async (req, res) => {
  try {
    const sale = await loadSaleForSerials(req, { write: true });
    const { quantity, serialUnitIds, damaged } = req.body || {};
    const data = await orderService.receiveReturnedItem({
      saleId: sale.id,
      saleItemId: Number(req.params.itemId),
      quantity,
      serialUnitIds,
      damaged: damaged === true,
      userId: req.user.id,
    });
    return res.status(200).json({
      success: true,
      message: damaged === true ? "Received as damaged. Not added to stock." : "Received. Stock updated.",
      data,
    });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// ---- Serial review (auto-picked serials, shortfalls) ------------------------------------------
// Open to the Sales team and the Courier team (routes use authorizeAny). On top of the route
// permission, a Sales user without "view all records" may only touch their own sales; the Courier
// team (and Products, for reads from the Inventory unit view) works across all sales.
const hasRoutePermission = async (user, path, key) => {
  const route = await Route.findOne({ where: { path } });
  if (!route) return false;
  const permission = await UserPermission.findOne({ where: { userId: user.id, routeId: route.id } });
  return !!(permission && permission[key]);
};

const loadSaleForSerials = async (req, { write }) => {
  const user = req.user;
  const sale = await Sale.findByPk(req.params.id, { attributes: ["id", "createdBy", "status", "invoiceNumber"] });
  if (!sale) throw Object.assign(new Error("Sale not found"), { statusCode: 404 });
  if (user.roleName === "Admin" || sale.createdBy === user.id || (await canViewAllRecords(user, "/sells"))) return sale;
  const crossSalePaths = write ? ["/couriers"] : ["/couriers", "/products"];
  for (const path of crossSalePaths) {
    if (await hasRoutePermission(user, path, write ? "canUpdate" : "canRead")) return sale;
  }
  throw Object.assign(new Error("Forbidden: You do not have access to this sale"), { statusCode: 403 });
};

// GET /sells/:id/serials — serialized lines with their units (auto-picked/confirmed), shortfall
// and the AVAILABLE units Change serial / Fill can choose from.
exports.getSaleSerials = async (req, res) => {
  try {
    const sale = await loadSaleForSerials(req, { write: false });
    const lines = await inventoryService.getSaleSerialLines(sale.id);
    return res.status(200).json({ success: true, data: { saleId: sale.id, invoiceNumber: sale.invoiceNumber, lines } });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// POST /sells/:id/items/:itemId/serials/:unitId/confirm
exports.confirmSaleSerial = async (req, res) => {
  try {
    const sale = await loadSaleForSerials(req, { write: true });
    const data = await inventoryService.confirmSerial({
      saleId: sale.id,
      saleItemId: Number(req.params.itemId),
      serialUnitId: Number(req.params.unitId),
      userId: req.user.id,
    });
    return res.status(200).json({ success: true, message: "Serial confirmed", data });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// POST /sells/:id/items/:itemId/serials/:unitId/swap — body: { newSerialUnitId }
exports.swapSaleSerial = async (req, res) => {
  try {
    const sale = await loadSaleForSerials(req, { write: true });
    const { newSerialUnitId } = req.body || {};
    if (!newSerialUnitId) return res.status(400).json({ success: false, message: "newSerialUnitId is required" });
    const data = await inventoryService.swapSerial({
      saleId: sale.id,
      saleItemId: Number(req.params.itemId),
      serialUnitId: Number(req.params.unitId),
      newSerialUnitId: Number(newSerialUnitId),
      userId: req.user.id,
    });
    return res.status(200).json({ success: true, message: "Serial changed", data });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// POST /sells/:id/items/:itemId/serials/fill — body: { serialUnitIds: number[] }
exports.fillSaleSerials = async (req, res) => {
  try {
    const sale = await loadSaleForSerials(req, { write: true });
    const { serialUnitIds } = req.body || {};
    if (!Array.isArray(serialUnitIds)) return res.status(400).json({ success: false, message: "serialUnitIds must be an array" });
    const data = await inventoryService.fillSerialShortfall({
      saleId: sale.id,
      saleItemId: Number(req.params.itemId),
      serialUnitIds,
      userId: req.user.id,
    });
    return res.status(200).json({ success: true, message: "Missing serials filled", data });
  } catch (err) {
    return errorResponse(res, err);
  }
};

// GET /sells/serial-review/count — sales still needing serial review, same ownership scope as the
// Sells list. Feeds the sidebar badge.
exports.getSerialReviewCount = async (req, res) => {
  try {
    const user = req.user;
    const where = { needsSerialReview: true, status: { [Op.ne]: "CANCELLED" } };
    if (!(await canViewAllRecords(user, "/sells"))) where.createdBy = user.id;
    const count = await Sale.count({ where });
    return res.status(200).json({ success: true, data: { count } });
  } catch (err) {
    return errorResponse(res, err);
  }
};
