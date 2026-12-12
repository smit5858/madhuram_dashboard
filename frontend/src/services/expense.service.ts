import httpService from "./http-service";
import type { PaginationMeta } from "./courier.service";
import type { PaymentMethod } from "@/shared/constants/paymentMethod";

export type ExpenseStatus = "PENDING" | "APPROVED" | "REJECTED";

export interface ExpenseEntryData {
    id?: number;
    entryType?: "EXPENSE";
    category?: string;
    customerId?: number | null;
    name: string;
    mobile?: string | null;
    product?: string | null;
    amount: number | string;
    entryDate: string;
    paymentMethod?: PaymentMethod | null;
    /** Legacy free-text bank name — superseded by bankAccountId/bankAccount below. Still
     *  returned/displayed for an older entry created before the "Select Bank" field existed. */
    bankName?: string | null;
    /** Which configured bank account this BankTransfer/UPI entry used — set via the "Select
     *  Bank" field (see ExpenseFormModal.tsx), same pattern as Sells/Customer Ledger. */
    bankAccountId?: number | null;
    bankAccount?: { id: number; bankName: string; accountHolderName: string; accountNumber: string } | null;
    description?: string | null;
    status?: ExpenseStatus;
    /** Why this entry can't move to Account → Personal (null = it can). */
    personalMoveBlockedReason?: string | null;
    creator?: { id: number; name: string } | null;
    createdAt?: string;
    updatedAt?: string;
}

export interface ExpenseFilters {
    search?: string;
    status?: ExpenseStatus | "";
    startDate?: string;
    endDate?: string;
    page?: number;
    limit?: number;
}

export interface ExpenseTotalsData {
    totalExpense: number;
    totalCount: number;
}

const getExpenseEntries = (params?: ExpenseFilters, config?: { signal?: AbortSignal }) =>
    httpService.get<{ success: boolean; data: ExpenseEntryData[]; meta: PaginationMeta }>("/expense", {
        params,
        signal: config?.signal,
    });

const getExpenseTotals = (config?: { signal?: AbortSignal }) =>
    httpService.get<{ success: boolean; data: ExpenseTotalsData }>("/expense/totals", { signal: config?.signal });

/** Unpaginated export of the filtered Expense list — page/limit are ignored server-side. */
const exportExpenses = (format: "pdf" | "excel", filters?: ExpenseFilters) =>
    httpService.get<Blob>("/expense/export", { params: { ...filters, format }, responseType: "blob" });

const getExpenseById = (id: number) =>
    httpService.get<{ success: boolean; data: ExpenseEntryData }>(`/expense/${id}`);

const createExpenseEntry = (data: ExpenseEntryData) =>
    httpService.post<{ success: boolean; message: string; data: ExpenseEntryData }>("/expense", data);

const updateExpenseEntry = (id: number, data: ExpenseEntryData) =>
    httpService.put<{ success: boolean; message: string; data: ExpenseEntryData }>(`/expense/${id}`, data);

const deleteExpenseEntry = (id: number) =>
    httpService.delete<{ success: boolean; message: string }>(`/expense/${id}`);

const approveExpenseEntry = (id: number) =>
    httpService.put<{ success: boolean; message: string; data: ExpenseEntryData }>(`/expense/${id}/approve`, {});

const rejectExpenseEntry = (id: number) =>
    httpService.put<{ success: boolean; message: string; data: ExpenseEntryData }>(`/expense/${id}/reject`, {});

export interface EmployeeSuggestion {
    id: number;
    name: string;
    phone?: string | null;
    Role?: { name: string } | null;
}

const getEmployeeSuggestions = (search: string, config?: { signal?: AbortSignal }) =>
    httpService.get<{ success: boolean; data: EmployeeSuggestion[] }>("/expense/employee-suggestions", {
        params: { search },
        signal: config?.signal,
    });

export default {
    getEmployeeSuggestions,
    getExpenseEntries,
    getExpenseTotals,
    exportExpenses,
    getExpenseById,
    createExpenseEntry,
    updateExpenseEntry,
    deleteExpenseEntry,
    approveExpenseEntry,
    rejectExpenseEntry,
};
