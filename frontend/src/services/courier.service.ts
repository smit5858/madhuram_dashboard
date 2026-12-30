import httpService from "./http-service";
import type { CourierStatus, ShipmentType } from "../shared/constants/courierStatus";
import type { DeliveryMode } from "../shared/constants/deliveryMode";
import type { CourierEntryType } from "../shared/constants/courierEntryType";
import type { ProductStockStatus } from "../shared/constants/productStockStatus";

export type { CourierStatus, ShipmentType, DeliveryMode, ProductStockStatus };

export interface CourierData {
    id?: number;

    // Legacy fields
    name?: string;
    email?: string;
    phone?: string;

    // Required columns per spec
    customerName?: string;
    address?: string | null;
    city?: string;
    mobileNo?: string;
    productName?: string | null;
    charge?: number | string | null;
    freePickup?: boolean;
    courierName?: string;
    trackId?: string | null;
    kg?: number | string | null;
    /** @deprecated derived server-side from `status` (status !== "DONE") — read-only */
    pending?: boolean;
    status?: CourierStatus;
    pincode?: string | null;
    note?: string | null;
    /** Why the customer sent this in (repair/replacement/inspection/service/other) — Incoming
     *  Courier records only; free text. */
    reason?: string | null;
    /** Auto-stamped server-side the moment status reaches DONE — not manually editable. */
    completedDate?: string;
    /** Date the parcel was created/handed to the courier company (defaults to today). */
    entryDate?: string;
    /** Requested quantity for this order line — see linked SaleItem for how much is allocated/fulfilled. */
    quantity?: number | string | null;
    /** Optional free-text serial number(s) — for a manual entry or a non-inventory (Quick Add /
     *  Other) line. Serial-tracked lines use the serial picker (`serialNumbers`) instead. */
    serialNumber?: string | null;
    /** OUT = we ship to the customer (outbound). IN = customer/vendor ships to us (inbound). */
    direction?: "IN" | "OUT";
    /** Independent classification of how this shipment is being handled — unset until chosen. */
    deliveryMode?: DeliveryMode | null;
    /** Snapshot of product availability at creation time — read-only, server-managed. Null for
     *  manually-created (non-sale) entries, which have no product/stock linkage to check. */
    productStockStatus?: ProductStockStatus | null;
    /** Who this shipment is being sent to/handled by. Defaults to "Madhuram Motor"; editable
     *  when an order is sent by/to another party. */
    to?: string | null;

    userId?: number;
    saleId?: number | null;
    saleItemId?: number | null;
    /** Groups every courier row created together for one physical parcel/shipment decision. */
    shipmentGroupId?: string | null;
    shipmentType?: ShipmentType | null;
    /** Exchange / Exchange Return / Return, or null for a normal entry. Read-only, server-managed. */
    entryType?: CourierEntryType | null;
    /** Set on an Incoming (IN) record once marked Done — points at the Outgoing (OUT) record
     *  auto-created for it. Read-only, server-managed. */
    linkedCourierId?: number | null;

    User?: {
        id: number;
        name: string;
        email: string;
    };
    SaleItem?: {
        id: number;
        quantity: number;
        allocatedQuantity: number;
        fulfilledQuantity: number;
        backorderedQuantity: number;
        fulfillmentStatus: string;
        /** Units of a line removed after dispatch that aren't back in the office yet. */
        returnPendingQuantity?: number;
    };
    Sale?: {
        id: number;
        invoiceNumber: string;
        customerName: string;
    };
    serialAssignment?: SerialAssignment;
    createdAt?: string;
    updatedAt?: string;
}

export interface CourierFilters {
    search?: string;
    startDate?: string;
    endDate?: string;
    deliveryMode?: string;
    /** Any CourierStatus for an exact match, "NOT_DONE" for the synthetic "still pending" bucket
     *  (status !== DONE — used by the Outgoing Pending table), or "ALL"/omit for no status filter. */
    status?: string;
    /** Courier Assignment Status — "assigned" = serialized lines with at least one serial unit
     *  picked, "unassigned" = serialized lines with at least one unit still awaiting a serial.
     *  Omit (or "all") for no assignment filter. */
    assignmentStatus?: AssignmentStatus;
    page?: number;
    limit?: number;
}

export type AssignmentStatus = "all" | "assigned" | "unassigned" | "review";

/** Per-unit serial counts for a serialized line — only returned while an assignmentStatus filter
 *  is active. `unassigned` = required - assigned (never negative). */
export interface SerialAssignment {
    required: number;
    assigned: number;
    unassigned: number;
}

export interface PaginationMeta {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
}

export interface CourierChargeData {
    month: number;
    year: number;
    amount: number | string;
}

/** Fetch couriers — backend applies city scope automatically for non-Admin users.
 *  `meta` is only present in the response when `page`/`limit` are passed. Pass `{ signal }`
 *  (e.g. straight from react-query's queryFn context) so an in-flight request gets aborted the
 *  moment a newer search/filter supersedes it — otherwise a slow, now-stale response could still
 *  resolve and needlessly retrigger an update after a faster, newer one already rendered. */
const getCouriers = (
    params?: { productName?: string; saleId?: number; direction?: "IN" | "OUT" } & CourierFilters,
    config?: { signal?: AbortSignal }
) => httpService.get<{ success: boolean; data: CourierData[]; meta?: PaginationMeta }>("/couriers", { params, signal: config?.signal });

export interface CourierTotalsData {
    totalDeliveries: number;
    pendingDeliveries: number;
    deliveredCount: number;
    cancelledCount: number;
    todayCount: number;
}

/** Courier dashboard KPIs — Outgoing-only, same city/ownership scope as getCouriers. */
const getCourierTotals = (config?: { signal?: AbortSignal }) =>
    httpService.get<{ success: boolean; data: CourierTotalsData }>("/couriers/totals", { signal: config?.signal });

export interface CourierDailyTrendRow {
    date: string;
    shipments: number;
}

const getCourierDailyTrend = (params: { startDate?: string; endDate?: string }, config?: { signal?: AbortSignal }) =>
    httpService.get<{ success: boolean; data: CourierDailyTrendRow[] }>("/couriers/daily-trend", {
        params,
        signal: config?.signal,
    });

/** Exports the exact same filtered dataset the list would show. Omit all filters to default
 *  to the current calendar month server-side. */
const exportCouriers = (format: "pdf" | "excel", filters?: CourierFilters & { direction?: "IN" | "OUT" }) =>
    httpService.get(`/couriers/export`, { params: { ...filters, format }, responseType: "blob" });

const getCourierById = (id: number) =>
    httpService.get<{ success: boolean; data: CourierData }>(`/couriers/${id}`);

/** One product line of a courier shipment with its serial-number state. `assigned` are the units
 *  currently held for this line (exactly `requiredCount` of them); `available` are the other
 *  AVAILABLE units of the same product that may be swapped in. */
export interface CourierSerialLine {
    courierId: number;
    saleItemId: number;
    productId: number;
    productName: string | null;
    isSerialized: boolean;
    /** Quick Add / Other line — no inventory, so `serialNumber` (optional free text) applies. */
    isNonInventory: boolean;
    serialNumber: string | null;
    quantity: number;
    allocatedQuantity: number;
    fulfilledQuantity: number;
    backorderedQuantity: number;
    requiredCount: number;
    /** Sale this line belongs to (for the serial review modal). */
    saleId?: number | null;
    /** Shipped units of this line that have no serial on record (auto-pick found none in stock). */
    serialShortfall?: number;
    /** Removed from (or swapped on) the sale after dispatch — nothing to pick or change here. */
    isRemoved?: boolean;
    /** Units of a removed line that still have to come back. */
    returnPendingQuantity?: number;
    assigned: { id: number; serialNumber: string; status: "RESERVED" | "SOLD"; autoPicked?: boolean }[];
    available: { id: number; serialNumber: string }[];
}

/** Serial-number data for a courier's whole shipment — served from the Courier module, so it
 *  needs only Courier access (not Sells/Products). */
const getCourierSerials = (id: number) =>
    httpService.get<{ success: boolean; data: CourierSerialLine[] }>(`/couriers/${id}/serials`);

const createCourier = (data: Partial<CourierData>) =>
    httpService.post<{ success: boolean; message: string; data: CourierData }>("/couriers", data);

/** confirmNoStockRestore: required (true) when an Admin moves a status from Out for Delivery / Done
 *  back to an earlier one — stock deducted at dispatch is not put back. */
const updateCourier = (id: number, data: Partial<CourierData> & { serialNumbers?: string[]; confirmNoStockRestore?: boolean }) =>
    httpService.put<{ success: boolean; message: string; data: CourierData }>(`/couriers/${id}`, data);

/** Sale-wide status update for a multi-product shipment — applies to every Courier row created
 *  for this sale at once (regardless of any Ship Available Products split into separate shipment
 *  groups), avoiding the per-row "Mixed" status drift a single updateCourier call would cause.
 *  `entryKey` targets a separately sent product's own entry instead (see groupCouriers.ts). */
const updateCourierBySale = (saleId: number, data: { status: CourierData["status"]; confirmNoStockRestore?: boolean; entryKey?: string }) =>
    httpService.put<{ success: boolean; message: string; data: CourierData[]; skippedWaiting?: string[] }>(`/couriers/sale/${saleId}`, data);

/** Delivery failed after Out for Delivery — stock comes back, reserved again for the same sale and
 *  serials; every Out for Delivery row of the sale goes back to Pending. Admin / Courier only. */
const markDeliveryFailed = (courierId: number, reason?: string) =>
    httpService.post<{ success: boolean; message: string; data: { courierIds: number[] } }>(`/couriers/${courierId}/delivery-failed`, { reason });

/** Ship Complete Order vs Ship Available Products — acts on the whole shipment group. */
const updateShipmentType = (id: number, shipmentType: ShipmentType) =>
    httpService.put<{ success: boolean; message: string; data: CourierData[] }>(`/couriers/${id}/shipment-type`, { shipmentType });

const deleteCourier = (id: number) =>
    httpService.delete<{ success: boolean; message: string }>(`/couriers/${id}`);

/** Deletes every Courier row created for this sale at once — the grouped entry's Delete
 *  action, since removing rows individually would orphan the rest of the shipment. `entryKey`
 *  targets a separately sent product's own entry instead of the original one. */
const deleteCourierBySale = (saleId: number, entryKey?: string) =>
    httpService.delete<{ success: boolean; message: string }>(`/couriers/sale/${saleId}`, { params: { entryKey } });

/** Marks an Incoming courier record Done — server-side transaction also creates the mirrored
 *  Outgoing Courier record and an Accounts (Expense) entry, and notifies Admin + the owning
 *  courier user. Safe to call again after success (server rejects an already-Done record). */
const completeIncomingCourier = (id: number) =>
    httpService.put<{
        success: boolean;
        message: string;
        data: { courier: CourierData; outgoingCourier: CourierData; accountEntry: unknown };
    }>(`/couriers/${id}/done`, {});

/** Fetches the current calendar month's Courier Charge (amount is 0 if unset this month). */
const getCurrentCourierCharge = () =>
    httpService.get<{ success: boolean; data: CourierChargeData }>("/couriers/charge");

/** Creates/updates the current calendar month's Courier Charge — month/year are resolved
 *  server-side from today's date, never sent from the client. */
const setCurrentCourierCharge = (amount: number) =>
    httpService.put<{ success: boolean; message: string; data: CourierChargeData }>("/couriers/charge", { amount });

/** Resets the current calendar month's Courier Charge to ₹0. Backend restricts this to Admin
 *  or the Courier-role user "Vraj" specifically, independent of the generic update permission. */
const resetCourierCharge = () =>
    httpService.put<{ success: boolean; message: string; data: CourierChargeData }>("/couriers/charge/reset", {});

export default {
    getCouriers,
    getCourierTotals,
    getCourierDailyTrend,
    getCourierById,
    getCourierSerials,
    createCourier,
    updateCourier,
    updateCourierBySale,
    markDeliveryFailed,
    updateShipmentType,
    deleteCourier,
    deleteCourierBySale,
    completeIncomingCourier,
    exportCouriers,
    getCurrentCourierCharge,
    setCurrentCourierCharge,
    resetCourierCharge,
};
