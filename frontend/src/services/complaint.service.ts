import httpService from "./http-service";
import type { PaginationMeta } from "./courier.service";
import type { ComplaintCategory, ComplaintLogType, ComplaintPriority, ComplaintStatus } from "@/shared/constants/complaint";

export interface ComplaintRef {
  id: number;
  name: string;
}

export interface ComplaintData {
  id: number;
  customerId: number | null;
  customer: (ComplaintRef & { phone?: string | null; city?: string | null }) | null;
  customerName: string;
  customerPhone: string | null;
  productId: number | null;
  product: ComplaintRef | null;
  /** Catalogue product name, or the free-text "Other" product typed on the complaint. */
  productName: string | null;
  category: ComplaintCategory;
  priority: ComplaintPriority;
  /** Plain text (derived from reasonHtml when the rich editor was used). */
  reason: string;
  /** Rich reason (sanitized HTML, may contain images); null for older plain-text complaints. */
  reasonHtml: string | null;
  assigneeIds: number[];
  /** Every employee the complaint is allocated to, in allocation order. */
  assignees: ComplaintRef[];
  status: ComplaintStatus;
  resolutionNote: string | null;
  /** ISSUE work logs Admin hasn't marked solved yet. */
  openIssueCount: number;
  startedAt: string | null;
  resolvedAt: string | null;
  closedAt: string | null;
  closedBy: number | null;
  closer: ComplaintRef | null;
  createdBy: number;
  creator: ComplaintRef | null;
  createdAt: string;
  updatedAt: string;
}

export interface ComplaintActivity {
  id: number;
  action: "COMPLAINT_CREATED" | "COMPLAINT_UPDATED" | "COMPLAINT_REASSIGNED" | "STATUS_CHANGED";
  oldValue: string | null;
  newValue: string | null;
  note: string | null;
  actor: ComplaintRef | null;
  createdAt: string;
}

/** A work log entry (update / note / issue for Admin) — see backend complaintLog.model.js. */
export interface ComplaintLog {
  id: number;
  type: ComplaintLogType;
  message: string;
  author: ComplaintRef | null;
  createdAt: string;
  /** ISSUE only — set when Admin marks it solved. */
  resolvedAt: string | null;
  resolver: ComplaintRef | null;
  resolutionNote: string | null;
}

export interface ComplaintDetail extends ComplaintData {
  activity: ComplaintActivity[];
  /** Newest first. */
  logs: ComplaintLog[];
}

export interface ComplaintPayload {
  customerId?: number | null;
  customerName: string;
  customerPhone?: string | null;
  productId?: number | null;
  /** Free-text product (not in the catalogue) — used when productId is empty. */
  productName?: string | null;
  category: ComplaintCategory;
  priority: ComplaintPriority;
  reason: string;
  /** Rich reason HTML — the backend sanitizes it and derives `reason` from it. */
  reasonHtml?: string | null;
  assigneeIds: number[];
}

export type ComplaintView = "all" | "assigned" | "created";

export interface ComplaintFilters {
  search?: string;
  /** "ACTIVE" = Open + In Progress. */
  status?: ComplaintStatus | "ACTIVE";
  category?: ComplaintCategory;
  priority?: ComplaintPriority;
  assignedTo?: number | string;
  view?: ComplaintView;
  /** Only complaints with an unsolved ISSUE log. */
  hasOpenIssue?: boolean;
  startDate?: string;
  endDate?: string;
  page?: number;
  limit?: number;
}

export interface ComplaintStats {
  total: number;
  open: number;
  inProgress: number;
  resolved: number;
  closed: number;
  assignedToMe: number;
  urgent: number;
  /** Complaints with at least one unsolved ISSUE log. */
  openIssues: number;
}

export interface AssignableUser {
  id: number;
  name: string;
  role: string | null;
}

export interface CustomerLookup {
  id: number;
  name: string;
  phone: string | null;
  city: string | null;
}

export interface ProductLookup {
  id: number;
  name: string;
  productType?: string;
}

const getComplaints = (params?: ComplaintFilters, config?: { signal?: AbortSignal }) =>
  httpService.get<{ success: boolean; data: ComplaintData[]; meta: PaginationMeta }>("/complaints", { params, signal: config?.signal });

const getComplaintStats = (config?: { signal?: AbortSignal }) =>
  httpService.get<{ success: boolean; data: ComplaintStats }>("/complaints/stats", { signal: config?.signal });

const getComplaintById = (id: number) => httpService.get<{ success: boolean; data: ComplaintDetail }>(`/complaints/${id}`);

const createComplaint = (data: ComplaintPayload) =>
  httpService.post<{ success: boolean; message: string; data: ComplaintData }>("/complaints", data);

const updateComplaint = (id: number, data: ComplaintPayload) =>
  httpService.put<{ success: boolean; message: string; data: ComplaintData }>(`/complaints/${id}`, data);

const updateComplaintStatus = (id: number, status: ComplaintStatus, note?: string) =>
  httpService.patch<{ success: boolean; message: string; data: ComplaintData }>(`/complaints/${id}/status`, { status, note });

/** Uploads an image inserted into the rich reason editor; returns its API-relative path. */
const uploadReasonImage = (image: Blob) =>
  httpService.post<{ success: boolean; message: string; data: { mediaKey: string; path: string } }>("/complaints/description-media", image, {
    headers: { "Content-Type": image.type || "image/jpeg" },
  });

const addComplaintLog = (id: number, type: ComplaintLogType, message: string) =>
  httpService.post<{ success: boolean; message: string; data: ComplaintLog }>(`/complaints/${id}/logs`, { type, message });

/** Admin only — marks an ISSUE log solved. */
const resolveComplaintLog = (id: number, logId: number, note?: string) =>
  httpService.patch<{ success: boolean; message: string; data: ComplaintLog }>(`/complaints/${id}/logs/${logId}/resolve`, { note });

const deleteComplaint = (id: number) => httpService.delete<{ success: boolean; message: string }>(`/complaints/${id}`);

const getAssignableUsers = () => httpService.get<{ success: boolean; data: AssignableUser[] }>("/complaints/lookups/users");

const searchCustomers = (search: string, config?: { signal?: AbortSignal }) =>
  httpService.get<{ success: boolean; data: CustomerLookup[] }>("/complaints/lookups/customers", { params: { search }, signal: config?.signal });

const searchProducts = (search: string, config?: { signal?: AbortSignal }) =>
  httpService.get<{ success: boolean; data: ProductLookup[] }>("/complaints/lookups/products", { params: { search }, signal: config?.signal });

export default {
  getComplaints,
  getComplaintStats,
  getComplaintById,
  createComplaint,
  updateComplaint,
  updateComplaintStatus,
  addComplaintLog,
  resolveComplaintLog,
  deleteComplaint,
  uploadReasonImage,
  getAssignableUsers,
  searchCustomers,
  searchProducts,
};
