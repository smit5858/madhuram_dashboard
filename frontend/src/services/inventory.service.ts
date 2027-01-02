import httpService from "./http-service";
import type { DealerRef, CreateUnitInput } from "./product.service";

export type SerialStatus = "AVAILABLE" | "RESERVED" | "SOLD" | "RETURNED" | "DAMAGED" | "LOST";

export interface SerialUnitData {
  id: number;
  productId: number;
  productName?: string | null;
  serialNumber: string;
  status: SerialStatus;
  purchasePrice: number | null;
  sellingPrice: number | null;
  purchaseDate: string | null;
  dealer: DealerRef | null;
  receivedAt?: string | null;
  soldAt?: string | null;
  returnedAt?: string | null;
  notes?: string | null;
  createdAt?: string;
  // Populated on the single-unit lookup (getSerialById) once the unit has sold.
  sellingDate?: string | null;
  customerName?: string | null;
  invoiceNumber?: string | null;
  saleItemId?: number | null;
  /** Auto-pick review (internal only): unit picked by the system, not yet confirmed by staff. */
  autoPicked?: boolean;
  confirmedAt?: string | null;
  saleId?: number | null;
}

export interface SerialFilters {
  productId?: number;
  status?: SerialStatus;
  serialNumber?: string;
}

export interface ReceiveNonSerialPayload {
  productId: number;
  quantity: number;
  purchasePrice?: number;
  dealerId?: number;
  purchaseDate?: string;
  notes?: string;
}

export interface ReceiveSerializedPayload {
  productId: number;
  units: CreateUnitInput[];
  notes?: string;
}

const getSerials = (filters: SerialFilters, config?: { signal?: AbortSignal }) =>
  httpService.get<{ success: boolean; data: SerialUnitData[] }>("/inventory/serials", {
    params: filters,
    signal: config?.signal,
  });

const getSerialById = (id: number, config?: { signal?: AbortSignal }) =>
  httpService.get<{ success: boolean; data: SerialUnitData }>(`/inventory/serials/${id}`, {
    signal: config?.signal,
  });

const receiveStock = (data: ReceiveNonSerialPayload | ReceiveSerializedPayload) =>
  httpService.post<{ success: boolean; message: string; data: unknown }>("/inventory/receive", data);

const updateSerialStatus = (id: number, data: { status: "AVAILABLE" | "DAMAGED" | "LOST"; notes?: string }) =>
  httpService.put<{ success: boolean; message: string; data: SerialUnitData }>(`/inventory/serials/${id}`, data);

export interface UpdateSerialUnitPayload {
  serialNumber?: string;
  purchasePrice?: number | null;
  sellingPrice?: number | null;
  purchaseDate?: string | null;
  dealerId?: number | null;
  /** Status + assigned customer's sale line — RESERVED/SOLD need a saleItemId, AVAILABLE has none. */
  status?: SerialStatus;
  saleItemId?: number | null;
}

/** A sale line of a SERIALIZED product a unit can be assigned to (its customer). */
export interface AssignableSaleLine {
  saleItemId: number;
  saleId: number;
  invoiceNumber: string | null;
  customerName: string | null;
  quantity: number;
  requiredCount: number;
  heldCount: number;
}

const getAssignableSaleLines = (productId: number, config?: { signal?: AbortSignal }) =>
  httpService.get<{ success: boolean; data: AssignableSaleLine[] }>(`/inventory/products/${productId}/sale-lines`, {
    signal: config?.signal,
  });

const updateSerialUnit = (id: number, data: UpdateSerialUnitPayload) =>
  httpService.put<{ success: boolean; message: string; data: SerialUnitData }>(`/inventory/serials/${id}/details`, data);

/** Releases everything a sale line has reserved; the order goes back to waiting for stock. */
const freeReservation = (saleItemId: number) =>
  httpService.put<{ success: boolean; message: string; data: { saleItemId: number; freed: number } }>(
    `/inventory/reservations/${saleItemId}/free`
  );

const deleteSerialUnit = (id: number) =>
  httpService.delete<{ success: boolean; message: string; data: { id: number } }>(`/inventory/serials/${id}`);

export interface HistoricalSerialRow {
  serialNumber: string;
  customerName?: string;
  date?: string;
}

export interface AddHistoricalSerialsPayload {
  productId: number;
  status: "SOLD" | "RETURNED";
  rows: HistoricalSerialRow[];
}

export interface AddHistoricalSerialsResult {
  created: SerialUnitData[];
  skipped: { serialNumber: string; reason: string }[];
}

const addHistoricalSerials = (data: AddHistoricalSerialsPayload) =>
  httpService.post<{ success: boolean; message: string; data: AddHistoricalSerialsResult }>(
    "/inventory/historical-serials",
    data
  );

export default {
  getSerials,
  getSerialById,
  receiveStock,
  updateSerialStatus,
  getAssignableSaleLines,
  updateSerialUnit,
  freeReservation,
  deleteSerialUnit,
  addHistoricalSerials,
};
