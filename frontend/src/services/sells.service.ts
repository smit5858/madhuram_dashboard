import httpService from "./http-service";
import type { LedgerBalance } from "@/shared/utils/ledgerBalance";
import type { ProductType } from "@/shared/enum/product-type";
import type { CustomerType } from "@/shared/constants/customerType";

export interface SaleItemData {
  id?: number;
  /** Read-only (sale detail): the line went Out for Delivery / Done — its quantity can't change.
   *  It can still be removed or swapped; the old product then has to come back (returnPendingQuantity). */
  isDispatched?: boolean;
  saleId?: number;
  productId: number;
  productName?: string;
  Product?: {
    id: number;
    name: string;
    description?: string;
    productType?: ProductType;
    /** false for a Quick Add Product row (see QuickAddProductModal) — lets the Sells form
     *  identify a hydrated line as quick-added without depending on the separate active-catalog
     *  products list. */
    isMasterProduct?: boolean;
    /** false for a Quick Add item added as Software — its line gets no courier entry. */
    createsCourierEntry?: boolean;
  };
  quantity: number;
  sellingPrice: number;
  fulfillmentStatus?: "PENDING" | "PARTIALLY_FULFILLED" | "FULFILLED" | "BACKORDERED" | "CANCELLED";
  allocatedQuantity?: number;
  fulfilledQuantity?: number;
  backorderedQuantity?: number;
  returnedQuantity?: number;
  /** Units removed/swapped after dispatch that aren't back in the office yet (stock not added back). */
  returnPendingQuantity?: number;
  /** Set when the line was returned or exchanged after dispatch. */
  removedAt?: string | null;
  /** Set on every line taken back in one exchange: the first of them. */
  exchangeGroupId?: number | null;
  /** The line this one was sent in exchange for (the first, when several came back). */
  replacesSaleItemId?: number | null;
  /** Free-text line note — primarily used by Quick Add Product items (see QuickAddProductModal). */
  notes?: string | null;
  /** SerialUnit rows tied to this line item (SaleItem.hasMany(SerialUnit)) — RESERVED/SOLD
   *  units are the ones currently assigned to this order's shipment. */
  SerialUnits?: { id: number; serialNumber: string; status: string; autoPicked?: boolean; confirmedAt?: string | null }[];
  /** Shipped units with no serial unit on record (none was available when it went out). */
  serialShortfall?: number;
}

/** A product removed/swapped after dispatch that still has to come back (GET /sells/:id/pending-returns). */
export interface PendingReturn {
  saleItemId: number;
  productName: string;
  pendingQuantity: number;
  isSerialized: boolean;
  /** The exact units to expect back (serialized products only). */
  serialUnits: { id: number; serialNumber: string }[];
  removedAt: string | null;
  removedBy: string | null;
  /** Products sent instead; empty for a plain return. */
  replacedBy: { productName: string | null; quantity: number }[];
}

/** Serialized products name the units that came back; others give a quantity. */
export interface ReceiveReturnPayload {
  quantity?: number;
  serialUnitIds?: number[];
  damaged?: boolean;
}

/** Products already sent out that come back, and what goes out instead (none = return only). */
export interface ReturnExchangePayload {
  /** serialUnitIds: serialized products only, exactly the units coming back. */
  returns: { saleItemId: number; quantity: number; serialUnitIds?: number[] }[];
  newItems: { productId: number; quantity: number; sellingPrice: number; notes?: string }[];
  /** The price difference changing hands now, amounts positive. REFUND creates Expense entries,
   *  COLLECT creates Income entries. */
  settlement?: { direction: "REFUND" | "COLLECT"; payments: PaymentEntry[] };
}

/** One serial unit on a sale line, as returned by GET /sells/:id/serials. */
export interface SaleSerialUnit {
  id: number;
  serialNumber: string;
  status: "RESERVED" | "SOLD";
  /** System picked it (oldest available) because nobody chose a serial — needs confirming. */
  autoPicked: boolean;
  autoPickedAt: string | null;
  autoPickedBy: { id: number; name: string | null } | null;
  confirmedAt: string | null;
  confirmedBy: { id: number; name: string | null } | null;
}

export interface SaleSerialLine {
  saleItemId: number;
  productId: number;
  productName: string;
  quantity: number;
  allocatedQuantity: number;
  fulfilledQuantity: number;
  returnedQuantity: number;
  fulfillmentStatus: SaleItemData["fulfillmentStatus"];
  serialShortfall: number;
  units: SaleSerialUnit[];
  /** AVAILABLE units of this product, oldest first — the choices for Change serial / Fill. */
  available: { id: number; serialNumber: string; purchaseDate: string | null }[];
}

export interface SaleSerialsData {
  saleId: number;
  invoiceNumber: string | null;
  lines: SaleSerialLine[];
}

export interface PaymentData {
  id: number;
  saleId: number;
  amount: number;
  method?: "Cash" | "UPI" | "Card" | "BankTransfer" | "Other" | null;
  bankAccountId?: number | null;
  bankAccount?: { id: number; bankName: string; accountHolderName: string; accountNumber: string } | null;
  /** Optional transaction/reference number for this specific payment — most useful for UPI/BankTransfer. */
  transactionRef?: string | null;
  notes?: string | null;
  createdAt?: string;
  creator?: { id: number; name: string };
  Sale?: { id: number; customerName: string; sellingAmount: number; paymentStatus?: string };
}

/** One entry in a multi-payment-method write payload — see PAYMENT_METHOD_OPTIONS/PaymentsEditor.
 *  A sale/order can be paid for with more than one of these at once (e.g. part Cash, part UPI). */
export interface PaymentEntry {
  method: "Cash" | "UPI" | "Card" | "BankTransfer" | "Other";
  amount: number;
  bankAccountId?: number | null;
  transactionRef?: string | null;
  notes?: string | null;
}

export interface SaleData {
  id?: number;
  invoiceNumber?: string;
  platform?: string;
  customerId?: number;
  customerName: string;
  customerNumber?: string;
  /** Read-only quick-glance summary of the sale's Payment rows: null (nothing collected yet), the
   *  single method used, or "Multiple" once more than one distinct method contributed to
   *  collectedAmount. The itemized breakdown always lives in `payments`. */
  paymentMethod?: "Cash" | "UPI" | "Card" | "BankTransfer" | "Other" | "Multiple";
  /** Legacy single-account fields — superseded by `bankPayments` (amount per bank), kept for
   *  backend responses that still mirror the first allocation's bank. */
  bankAccountId?: number | null;
  bankAccount?: { id: number; bankName: string; accountHolderName: string; accountNumber: string } | null;
  /** The sale's collected amount, split across bank accounts — each row is one (bank account,
   *  amount) allocation, and the same bank account can appear more than once (rows are never
   *  merged). `id`/`bankAccount` are populated on the hydrated read shape and omitted on the
   *  write shape sent on create/update. */
  bankPayments?: { id?: number; bankAccountId: number; amount: number; bankAccount?: { id: number; bankName: string; accountHolderName: string; accountNumber: string } }[];
  city?: string;
  fromAddress?: string;
  pincode?: string;
  /** Who this order is being sent to/handled by. Defaults to "Madhuram Motor"; editable when
   *  an order is sent by/to another party. */
  to?: string;
  /** Optional courier company chosen at sale-entry time — seeds Courier.courierName on the
   *  record(s) created for this sale; still freely editable per-record from the Courier module. */
  courierName?: string;
  /** Shipping/courier charge entered on this sale's own form — a plain additive amount, never
   *  negative. Distinct from the monthly Courier Charge aggregate on the Couriers page. */
  courierCharge?: number;
  sellingAmount: number;
  collectedAmount: number;
  pendingAmount?: number;
  refundedAmount?: number;
  /** The date this sale actually happened on — user-editable, defaults to today at entry time.
   *  Independent of createdAt (the record's own insert timestamp, which never changes on edit). */
  saleDate?: string;
  status?: "PENDING" | "CONFIRMED" | "FULFILLED" | "CANCELLED";
  paymentStatus?: "UNPAID" | "PARTIALLY_PAID" | "PAID" | "REFUNDED" | "PARTIALLY_REFUNDED";
  fulfillmentStatus?: "PENDING" | "PARTIALLY_FULFILLED" | "FULFILLED" | "BACKORDERED" | "CANCELLED";
  /** Whether this sale currently has at least one active (non-cancelled) Courier record —
   *  read-only, computed by the backend (see sells.controller.js#attachCourierEntryFlags). Used
   *  to initialize the "Create Courier Entry" checkbox correctly when opening Edit Sell. */
  hasCourierEntries?: boolean;
  /** Read-only: an auto-picked serial is still unconfirmed, or a shipped unit has no serial. */
  needsSerialReview?: boolean;
  notes?: string;
  createdBy?: number;
  items?: SaleItemData[];
  payments?: PaymentData[];
  creator?: { id: number; name: string; email: string };
  customer?: {
    id: number;
    name: string;
    phone: string;
    email?: string;
    address?: string;
    city?: string;
    pincode?: string;
    customerType?: CustomerType | null;
    customerCategory?: string | null;
  };
  createdAt?: string;
  updatedAt?: string;
  /** The customer's live running account balance (advance/pending), carried across ALL of their
   *  sales — not this sale's own pendingAmount. Null when the sale has no linked customer. See
   *  backend sells.controller.js#attachLedgerBalances. */
  customerLedgerBalance?: LedgerBalance | null;
  /** Cancellation tracking — set only once the sale is CANCELLED (see PATCH /sells/:id/cancel). */
  cancelledBy?: number | null;
  cancelledAt?: string | null;
  cancelReason?: string | null;
  /** true = units went back to stock, false = written off, null = not cancelled. */
  restocked?: boolean | null;
  canceller?: { id: number; name: string } | null;
  /** Only on the single-sale detail response (GET /sells/:id). */
  cancellationLogs?: SaleCancellationLogData[];
}

export type ExternalCourierCancelStatus = "NOT_APPLICABLE" | "SUCCESS" | "FAILED";

export type SaleCancelStockChange =
  | { productId: number; name?: string; skipped: true; reason: string }
  | {
      productId: number;
      name: string;
      productType: string;
      skipped?: false;
      type: "SALE_CANCEL_RESTOCK" | "SALE_CANCEL_WRITEOFF";
      before: number;
      after: number;
      restockedQty: number;
      writtenOffQty: number;
      releasedQty?: number;
      serialNumbers?: string[];
    };

export interface SaleCancelCourierSnapshot {
  id: number;
  saleItemId: number | null;
  shipmentGroupId: string | null;
  trackId: string | null;
  courierName: string | null;
  status: string;
  entryDate: string | null;
  charge: string | number | null;
}

export interface SaleCancelAccountsSnapshot {
  removedIncomeTotal: number;
  removedReceivable: number;
  paidAmount: number;
  refundCreditAmount: number;
  refundCreditEntryId: number | null;
  refundDueWithoutCustomer: number;
}

export interface SaleCancellationLogData {
  id: number;
  reason: string;
  restocked: boolean;
  stockChanges: SaleCancelStockChange[];
  courierSnapshot: SaleCancelCourierSnapshot[];
  accountsSnapshot: SaleCancelAccountsSnapshot;
  externalCourierCancelStatus: ExternalCourierCancelStatus;
  createdAt: string;
  canceller?: { id: number; name: string } | null;
}

export interface CancelSalePayload {
  reason: string;
  restock: boolean;
}

export interface CancelSaleResponse {
  success: boolean;
  message: string;
  data: {
    sale: SaleData;
    cancellation: Omit<SaleCancellationLogData, "reason" | "createdAt" | "canceller">;
    customerBalance: LedgerBalance | null;
  };
}

export interface CancelSalePreview {
  saleId: number;
  status: SaleData["status"];
  courierCount: number;
  incomeAmount: number;
  receivableAmount: number;
  paidAmount: number;
  hasCustomer: boolean;
  restockUnits: number;
  /** Undispatched units released back to stock by either cancel option. */
  releaseUnits: number;
  writeOffUnits: number;
  skippedProducts: number;
}

export interface CreateSalePayload {
  platform?: string;
  customerId?: number;
  customerName: string;
  customerNumber?: string;
  /** Dealer / Regular — saved on the customer (created or found by phone), not on the sale. */
  customerType?: CustomerType;
  customerCategory?: string | null;
  /** The order's initial payment(s) — one entry per method (e.g. part Cash, part UPI). Omit or
   *  leave empty for an order with nothing collected yet. collectedAmount is derived as the sum. */
  payments?: PaymentEntry[];
  city?: string;
  fromAddress?: string;
  pincode?: string;
  /** Who this order is being sent to/handled by. Defaults to "Madhuram Motor"; editable when
   *  an order is sent by/to another party. */
  to?: string;
  /** Optional courier company chosen at sale-entry time — seeds Courier.courierName on the
   *  record(s) created for this sale; still freely editable per-record from the Courier module. */
  courierName?: string;
  /** Shipping/courier charge entered on this sale's own form — a plain additive amount, never
   *  negative. Distinct from the monthly Courier Charge aggregate on the Couriers page. */
  courierCharge?: number;
  sellingAmount: number;
  /** Derived from `payments` — kept for callers (e.g. a Lead's placeholder sale) that don't
   *  collect anything at creation and never send `payments` at all. */
  collectedAmount: number;
  notes?: string;
  /** The date this sale actually happened on. Defaults to today on the backend when omitted. */
  saleDate?: string;
  items: Array<{
    productId: number;
    quantity: number;
    sellingPrice: number;
    // No serialNumbers — serial numbers are assigned only in the Courier module.
    notes?: string;
  }>;
}

export interface SellsTotalsData {
  totalSellingAmount: number;
  totalCollectedAmount: number;
  totalPendingAmount: number;
  totalSalesCount: number;
  scope?: string;
}

export interface SalesFilters {
  platform?: string;
  paymentMethod?: string;
  status?: string;
  city?: string;
  customerName?: string;
  invoiceNumber?: string;
  startDate?: string;
  endDate?: string;
  search?: string;
  page?: number;
  limit?: number;
  userId?: number | string;
  createdBy?: number | string;
  /** Only sales flagged needsSerialReview. */
  needsSerialReview?: boolean;
}


const getSales = (filters: SalesFilters, config?: { signal?: AbortSignal }) =>
  httpService.get<{ success: boolean; data: SaleData[], meta: { page: number; totalPages: number; total: number }; }>("/sells", { params: filters, signal: config?.signal });

const getSellsTotals = (filters?: SalesFilters) =>
  httpService.get<{ success: boolean; data: SellsTotalsData }>("/sells/totals", { params: filters });

export interface SalesDailyTrendRow {
  date: string;
  totalSelling: number;
  salesCount: number;
}

const getSalesDailyTrend = (params: { startDate?: string; endDate?: string }, config?: { signal?: AbortSignal }) =>
  httpService.get<{ success: boolean; data: SalesDailyTrendRow[] }>("/sells/daily-trend", {
    params,
    signal: config?.signal,
  });

const getSaleById = (id: number) =>
  httpService.get<{ success: boolean; data: SaleData }>(`/sells/${id}`);

const createSale = (data: CreateSalePayload) =>
  httpService.post<{ success: boolean; message: string; data: SaleData }>("/sells", data);

const updateSale = (
  id: number,
  data: Omit<Partial<SaleData>, "payments"> & {
    payments?: PaymentEntry[];
    customerType?: CustomerType;
    customerCategory?: string | null;
  }
) =>
  httpService.put<{ success: boolean; message: string; data: SaleData }>(`/sells/${id}`, data);

const cancelSale = (id: number, payload: CancelSalePayload) =>
  httpService.patch<CancelSaleResponse>(`/sells/${id}/cancel`, payload);

const getCancelPreview = (id: number) =>
  httpService.get<{ success: boolean; data: CancelSalePreview }>(`/sells/${id}/cancel-preview`);

const exportSales = (format: "pdf" | "excel", filters?: SalesFilters) =>
  httpService.get(`/sells/export`, { params: { ...filters, format }, responseType: "blob",});

/** Single-sale customer receipt PDF (not a GST invoice) — backs the Sells table's Share action. */
const downloadInvoicePdf = (id: number) =>
  httpService.get<Blob>(`/sells/${id}/invoice.pdf`, { responseType: "blob" });

const getPayments = (saleId: number) =>
  httpService.get<{ success: boolean; data: PaymentData[] }>(`/sells/${saleId}/payments`);

const recordPayment = (saleId: number, data: { amount: number; method?: string; bankAccountId?: number | null; transactionRef?: string; notes?: string }) =>
  httpService.post<{ success: boolean; message: string; data: SaleData }>(`/sells/${saleId}/payments`, data);

// Records one or more new payments against an existing sale in one call — e.g. the remaining
// balance collected as part Cash/part UPI at once. See PaymentEntry.
const recordPayments = (saleId: number, payments: PaymentEntry[]) =>
  httpService.post<{ success: boolean; message: string; data: SaleData }>(`/sells/${saleId}/payments`, { payments });

// Edits one existing payment entry already recorded against a sale (amount/method/bank
// account/ref) — e.g. correcting a mistyped amount. Returns the sale with recomputed totals.
const updatePayment = (
  saleId: number,
  paymentId: number,
  data: { amount?: number; method?: string; bankAccountId?: number | null; transactionRef?: string | null; notes?: string | null }
) => httpService.put<{ success: boolean; message: string; data: SaleData }>(`/sells/${saleId}/payments/${paymentId}`, data);

// Removes one existing payment entry outright. Returns the sale with recomputed totals.
const deletePayment = (saleId: number, paymentId: number) =>
  httpService.delete<{ success: boolean; message: string; data: SaleData }>(`/sells/${saleId}/payments/${paymentId}`);

// Creates the one-off, non-master Product backing a "Quick Add Product" line (see
// QuickAddProductModal) — a dedicated /sells endpoint rather than POST /products so it only needs
// /sells permission (create or update), not a separate Products-module grant, since it's a
// sells-flow action and never touches the master product catalog.
// itemType SOFTWARE: no courier entry for the line (fulfilled directly); HARDWARE gets one.
export type QuickAddItemType = "HARDWARE" | "SOFTWARE";
const quickAddProduct = (data: { name: string; itemType: QuickAddItemType }) =>
  httpService.post<{
    success: boolean;
    message: string;
    data: { id: number; name: string; productType: string; isMasterProduct: boolean; createsCourierEntry: boolean };
  }>(
    `/sells/quick-add-product`,
    data
  );

// Adds a new product line to an existing sale — lets a Sales member finish filling in a sale
// after the fact (e.g. a Lead-originated sale that started with just one placeholder line).
const addSaleItem = (
  saleId: number,
  data: { productId: number; quantity: number; sellingPrice: number; notes?: string }
) => httpService.post<{ success: boolean; message: string; data: SaleItemData }>(`/sells/${saleId}/items`, data);

// Edits an existing line's price and/or quantity — the other half of addSaleItem above.
const updateSaleItem = (
  saleId: number,
  itemId: number,
  data: { quantity?: number; sellingPrice?: number; notes?: string }
) => httpService.put<{ success: boolean; message: string; data: SaleItemData }>(`/sells/${saleId}/items/${itemId}`, data);

// Replaces a line's product (new product reserved, sale total adjusted). Before dispatch the same line
// is updated and the old stock released. After dispatch the response is a NEW line with its own
// courier entry, and the old product stays "return pending" until receiveReturnedItem.
const swapSaleItem = (
  saleId: number,
  itemId: number,
  data: { productId: number; quantity: number; sellingPrice: number; notes?: string }
) => httpService.post<{ success: boolean; message: string; data: SaleItemData }>(`/sells/${saleId}/items/${itemId}/swap`, data);

// Removes a line from a sale and takes its value off the sale total. Before dispatch its stock/serials
// are released at once; after dispatch they come back only via receiveReturnedItem.
const cancelSaleItem = (saleId: number, itemId: number, data: { reason?: string } = {}) =>
  httpService.post<{ success: boolean; message: string; data: SaleItemData }>(`/sells/${saleId}/items/${itemId}/cancel`, data);

/** Return / Exchange in one step — see backend order.service.js#returnExchange. */
const returnExchange = (saleId: number, data: ReturnExchangePayload) =>
  httpService.post<{ success: boolean; message: string; data: { returnedItemIds: number[]; newItemIds: number[] } }>(
    `/sells/${saleId}/return-exchange`,
    data
  );

// ---- Products removed/swapped after dispatch that still have to come back (Sales or Courier team) ----
const getPendingReturns = (saleId: number) =>
  httpService.get<{ success: boolean; data: PendingReturn[] }>(`/sells/${saleId}/pending-returns`);

/** The product is physically back: adds it to stock, or writes it off when damaged. */
const receiveReturnedItem = (saleId: number, saleItemId: number, data: ReceiveReturnPayload) =>
  httpService.post<{ success: boolean; message: string }>(`/sells/${saleId}/items/${saleItemId}/receive-return`, data);

// ---- Serial review: auto-picked serials and shortfalls (Sales or Courier team) ----
const getSaleSerials = (saleId: number) =>
  httpService.get<{ success: boolean; data: SaleSerialsData }>(`/sells/${saleId}/serials`);

/** The auto-picked unit is the one that actually went out. */
const confirmSaleSerial = (saleId: number, saleItemId: number, serialUnitId: number) =>
  httpService.post<{ success: boolean; message: string }>(`/sells/${saleId}/items/${saleItemId}/serials/${serialUnitId}/confirm`);

/** Replace a unit on the line with an AVAILABLE unit of the same product (old one goes back to stock). */
const swapSaleSerial = (saleId: number, saleItemId: number, serialUnitId: number, newSerialUnitId: number) =>
  httpService.post<{ success: boolean; message: string }>(`/sells/${saleId}/items/${saleItemId}/serials/${serialUnitId}/swap`, {
    newSerialUnitId,
  });

/** Assign AVAILABLE units to shipped units that have no serial (shortfall). */
const fillSaleSerials = (saleId: number, saleItemId: number, serialUnitIds: number[]) =>
  httpService.post<{ success: boolean; message: string }>(`/sells/${saleId}/items/${saleItemId}/serials/fill`, { serialUnitIds });

const getSerialReviewCount = () =>
  httpService.get<{ success: boolean; data: { count: number } }>(`/sells/serial-review/count`);

export default {
  returnExchange,
  getPendingReturns,
  receiveReturnedItem,
  getSaleSerials,
  confirmSaleSerial,
  swapSaleSerial,
  fillSaleSerials,
  getSerialReviewCount,
  getSales,
  getSellsTotals,
  getSalesDailyTrend,
  getSaleById,
  createSale,
  updateSale,
  cancelSale,
  getCancelPreview,
  exportSales,
  downloadInvoicePdf,
  getPayments,
  recordPayment,
  recordPayments,
  updatePayment,
  deletePayment,
  quickAddProduct,
  addSaleItem,
  updateSaleItem,
  cancelSaleItem,
  swapSaleItem,
};
