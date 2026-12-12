import httpService from "./http-service";
import type { PaginationMeta } from "./courier.service";
import type { PaymentMethod } from "@/shared/constants/paymentMethod";
import { getPersonalUnlockToken } from "@/shared/personal/personalUnlockStore";

// Account → Personal (backend: routes/personal.routes.js). Endpoints that show or change personal
// data need the unlock token in X-Personal-Token; without a valid one the backend answers 423.

export type PersonalEntryType = "INCOME" | "EXPENSE";

export interface PersonalStatus {
  hasPassword: boolean;
  /** Set while locked out after 5 wrong attempts. */
  lockedUntil: string | null;
  unlockTtlSeconds: number;
}

export interface PersonalUnlockData {
  unlockToken: string;
  expiresAt: number;
}

export interface PersonalEntry {
  id: number;
  entryType: PersonalEntryType;
  entryDate: string;
  category: string;
  party: string | null;
  partyPhone: string | null;
  productName: string | null;
  amount: number | string;
  paymentMethod: PaymentMethod | null;
  bankAccountId: number | null;
  /** "Bank name (XX1234)" or the legacy free-text bank name. */
  bank: string | null;
  description: string | null;
  /** Reason given when it was moved to Personal. */
  personalNote: string | null;
  personalMarkedAt: string;
  personalMarker: { id: number; name: string } | null;
  creator: { id: number; name: string } | null;
  createdAt: string;
}

export interface PersonalSummary {
  totalIncome: number;
  totalExpense: number;
  net: number;
  incomeCount: number;
  expenseCount: number;
}

export interface PersonalFilters {
  type?: PersonalEntryType;
  search?: string;
  startDate?: string;
  endDate?: string;
  page?: number;
  limit?: number;
}

export type PersonalAuditAction =
  | "MOVED_TO_PERSONAL"
  | "MOVED_TO_BUSINESS"
  | "PASSWORD_SET"
  | "PASSWORD_CHANGED"
  | "PASSWORD_RESET"
  | "UNLOCK_FAILED";

export interface PersonalAuditEntry {
  id: number;
  action: PersonalAuditAction;
  userId: number;
  user: { id: number; name: string } | null;
  entryId: number | null;
  entryType: PersonalEntryType | null;
  detail: string | null;
  ipAddress: string | null;
  createdAt: string;
}

/** Per-entry reasons returned when a move is refused (all-or-nothing). */
export interface PersonalMoveProblem {
  id: number;
  reason: string;
}

const unlockHeaders = () => {
  const token = getPersonalUnlockToken();
  return token ? { "X-Personal-Token": token } : {};
};

const personalService = {
  getStatus: () => httpService.get<{ success: boolean; data: PersonalStatus }>("/personal/status"),

  setPassword: (password: string, confirmPassword: string) =>
    httpService.post<{ success: boolean; message: string; data: PersonalUnlockData }>("/personal/password", { password, confirmPassword }),

  unlock: (password: string) =>
    httpService.post<{ success: boolean; message: string; data: PersonalUnlockData }>("/personal/unlock", { password }),

  /** Revokes every unlock token of this user on the server (Lock button, logout). */
  lock: (config?: { headers?: Record<string, string> }) =>
    httpService.post<{ success: boolean; message: string }>("/personal/lock", {}, config),

  changePassword: (currentPassword: string, newPassword: string, confirmPassword: string) =>
    httpService.put<{ success: boolean; message: string; data: PersonalUnlockData }>("/personal/password", {
      currentPassword,
      newPassword,
      confirmPassword,
    }),

  /** "Forgot password" — proven with the user's login password. Entries are never touched. */
  resetPassword: (loginPassword: string, newPassword: string, confirmPassword: string) =>
    httpService.post<{ success: boolean; message: string; data: PersonalUnlockData }>("/personal/password/reset", {
      loginPassword,
      newPassword,
      confirmPassword,
    }),

  /** Business → Personal. Needs Personal move permission, not the unlock token. */
  moveToPersonal: (ids: number[], note?: string) =>
    httpService.post<{ success: boolean; message: string; data: { ids: number[]; moved: number } }>("/personal/move", { ids, note }),

  moveBackToBusiness: (ids: number[]) =>
    httpService.post<{ success: boolean; message: string; data: { ids: number[]; moved: number } }>(
      "/personal/move-back",
      { ids },
      { headers: unlockHeaders() }
    ),

  getSummary: (filters: Omit<PersonalFilters, "type" | "page" | "limit">, config?: { signal?: AbortSignal }) =>
    httpService.get<{ success: boolean; data: PersonalSummary }>("/personal/summary", {
      params: filters,
      headers: unlockHeaders(),
      signal: config?.signal,
    }),

  getEntries: (filters: PersonalFilters, config?: { signal?: AbortSignal }) =>
    httpService.get<{ success: boolean; data: PersonalEntry[]; meta: PaginationMeta }>("/personal/entries", {
      params: filters,
      headers: unlockHeaders(),
      signal: config?.signal,
    }),

  exportEntries: (format: "pdf" | "excel", filters: Omit<PersonalFilters, "page" | "limit">) =>
    httpService.get<Blob>("/personal/export", {
      params: { ...filters, format },
      headers: unlockHeaders(),
      responseType: "blob",
    }),

  /** Admin only. */
  getAudit: (page: number, limit: number) =>
    httpService.get<{ success: boolean; data: PersonalAuditEntry[]; meta: PaginationMeta }>("/personal/audit", {
      params: { page, limit },
    }),
};

export default personalService;
