import httpService from "./http-service";
import type { PaginationMeta } from "./courier.service";
import type { PaymentMethod } from "@/shared/constants/paymentMethod";
import type { CourierStatus } from "@/shared/constants/courierStatus";

export type IncomeStatus = "PENDING" | "APPROVED" | "REJECTED";

export interface IncomeEntryData {
    id?: number;
    entryType?: "INCOME";
    category?: string;
    customerId?: number | null;
    customerName: string;
    customerPhone?: string | null;
    productName?: string | null;
    serialNumber?: string | null;
    amount: number | string;
    entryDate: string;
    paymentMethod?: PaymentMethod | null;
    /** Legacy free-text bank name — superseded by bankAccountId/bankAccount below. Still
     *  returned/displayed for an older entry created before the "Select Bank" field existed. */
    bankName?: string | null;
    /** Which configured bank account this BankTransfer/UPI entry used — set via the "Select
     *  Bank" field (see IncomeFormModal.tsx), same pattern as Sells/Customer Ledger. */
    bankAccountId?: number | null;
    bankAccount?: { id: number; bankName: string; accountHolderName: string; accountNumber: string } | null;
    /** Read-only: bank(s) a Sale / Customer Ledger synced row was paid into, resolved from the
     *  source's bank split (see income.controller.js#attachBankPayments). */
    bankPayments?: { bankName: string; accountNumber: string; amount: string | number }[];
    /** Read-only: total / paid / pending of the bill behind a Sale / Customer Ledger synced row
     *  (scope "sale" = that sale; "customer" = the customer's whole ledger), see
     *  income.controller.js#attachPaymentSummary. Absent on manual entries. */
    paymentSummary?: { scope: "sale" | "customer"; totalAmount: number; paidAmount: number; pendingAmount: number };
    /** Read-only: true when this entry's customer has Customer Ledger entries (a debited
     *  account), see income.controller.js#attachHasDebitedAccount. Drives the customer-name link. */
    hasDebitedAccount?: boolean;
    description?: string | null;
    /** Read-only: the linked Sale's own Notes (entered by the sales employee on the Sell form),
     *  attached server-side for sale-linked entries. Distinct from `description` above, which is
     *  this Income entry's own independently-editable Notes field. */
    saleNotes?: string | null;
    /** Read-only: the linked Sale's Outgoing Courier status (e.g. "Pending", "Out for Delivery",
     *  "Done"), attached server-side for sale-linked entries — drives the Income list's "Courier"
     *  column. Null for a manual (non-sale) income entry, or one whose sale has no courier yet. */
    courierStatus?: CourierStatus | null;
    /** Read-only: the record this entry was synced from, e.g. "sale" + the sale's id. */
    referenceType?: string | null;
    referenceId?: number | null;
    /** Why this entry can't move to Account → Personal (null = it can). */
    personalMoveBlockedReason?: string | null;
    status?: IncomeStatus;
    creator?: { id: number; name: string } | null;
    createdAt?: string;
    updatedAt?: string;
}

export interface IncomeFilters {
    search?: string;
    paymentMethod?: PaymentMethod | "";
    status?: IncomeStatus | "";
    startDate?: string;
    endDate?: string;
    page?: number;
    limit?: number;
}

export interface IncomeTotalsData {
    totalIncome: number;
    totalCount: number;
}

export interface DailyBalanceData {
    id: number;
    date: string;
    openingBalance: number | string;
    totalIn: number | string;
    totalOut: number | string;
    /** Approved entries moved to Account → Personal — real money, so part of the closing balance. */
    personalIn: number | string;
    personalOut: number | string;
    closingBalance: number | string;
}

export interface UpdateBalancePayload {
    password: string;
    date?: string;
    closingBalance: number;
}

const getIncomeEntries = (params?: IncomeFilters, config?: { signal?: AbortSignal }) =>
    httpService.get<{ success: boolean; data: IncomeEntryData[]; meta: PaginationMeta }>("/income", {
        params,
        signal: config?.signal,
    });

const getIncomeTotals = (params?: IncomeFilters, config?: { signal?: AbortSignal }) =>
    httpService.get<{ success: boolean; data: IncomeTotalsData }>("/income/totals", {
        params,
        signal: config?.signal,
    });

/** Unpaginated export of the filtered Income list — page/limit are ignored server-side. */
const exportIncome = (format: "pdf" | "excel", filters?: IncomeFilters) =>
    httpService.get<Blob>("/income/export", { params: { ...filters, format }, responseType: "blob" });

const getDailyBalances = (
    params?: { page?: number; limit?: number; startDate?: string; endDate?: string },
    config?: { signal?: AbortSignal }
) =>
    httpService.get<{ success: boolean; data: DailyBalanceData[]; meta: PaginationMeta }>("/income/daily-balances", {
        params,
        signal: config?.signal,
    });

const getIncomeById = (id: number) =>
    httpService.get<{ success: boolean; data: IncomeEntryData }>(`/income/${id}`);

const createIncomeEntry = (data: IncomeEntryData) =>
    httpService.post<{ success: boolean; message: string; data: IncomeEntryData }>("/income", data);

const updateIncomeEntry = (id: number, data: IncomeEntryData) =>
    httpService.put<{ success: boolean; message: string; data: IncomeEntryData }>(`/income/${id}`, data);

const deleteIncomeEntry = (id: number) =>
    httpService.delete<{ success: boolean; message: string }>(`/income/${id}`);

const updateBalance = (data: UpdateBalancePayload) =>
    httpService.post<{ success: boolean; message: string; data: DailyBalanceData }>("/income/update-balance", data);

const approveIncomeEntry = (id: number) =>
    httpService.put<{ success: boolean; message: string; data: IncomeEntryData }>(`/income/${id}/approve`, {});

const rejectIncomeEntry = (id: number) =>
    httpService.put<{ success: boolean; message: string; data: IncomeEntryData }>(`/income/${id}/reject`, {});

export default {
    getIncomeEntries,
    getIncomeTotals,
    exportIncome,
    getDailyBalances,
    getIncomeById,
    createIncomeEntry,
    updateIncomeEntry,
    deleteIncomeEntry,
    updateBalance,
    approveIncomeEntry,
    rejectIncomeEntry,
};
