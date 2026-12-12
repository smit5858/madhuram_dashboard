import httpService from "./http-service";
import type { PaginationMeta } from "./courier.service";

/** A bank's id as a string, or "cash" / "unassigned" / "all". */
export type StatementAccountId = string;

export interface BankStatementAccountSummary {
  accountId: StatementAccountId;
  /** bank_accounts.id (also for Cash); null for Unassigned. */
  bankAccountId: number | null;
  /** Opening balance as saved in Manage Bank Account Details. */
  savedOpeningBalance: number;
  openingBalanceDate: string | null;
  /** Entries from openingBalanceDate up to the day before the range: openingBalance = saved + this. */
  broughtForward: number;
  accountType: "BANK" | "CASH" | "UNASSIGNED";
  name: string;
  last4: string | null;
  label: string;
  isActive: boolean;
  openingBalance: number;
  /** Approved income in the range. */
  received: number;
  /** Approved expenses paid from this account in the range. */
  paid: number;
  /** openingBalance + received − paid. */
  currentBalance: number;
  entries: number;
}

export interface BankStatementSummary {
  range: { from: string; to: string };
  accounts: BankStatementAccountSummary[];
  /** Present only when Unassigned has entries in the range. */
  unassigned: BankStatementAccountSummary | null;
  total: { openingBalance: number; received: number; paid: number; currentBalance: number; entries: number };
  /** Income still waiting for Admin approval in the range — not counted above. */
  pending: { entries: number; total: number };
  /** Expenses still waiting for Admin approval in the range — not counted above. */
  pendingExpense: { entries: number; total: number };
}

/** Where a statement line came from — drives the "fix it here" link. */
export type StatementSourceType = "sale" | "customerLedgerEntry" | "income" | "expense" | "personal";

export interface BankStatementRow {
  lineId: string;
  entryType: "INCOME" | "EXPENSE";
  date: string;
  /** INC-00076 / EXP-00012 style number of the Income or Expense entry this line belongs to. */
  receiptNo: string | null;
  /** Transaction / ledger reference, if one was recorded. */
  reference: string | null;
  /** The Income entry's id, or the Expense entry's id for an expense line. */
  incomeId: number | null;
  sourceType: StatementSourceType;
  sourceId: number | null;
  /** A Personal entry: shown amount-only (date, in/out), no party, details or link. */
  isPersonal?: boolean;
  customerId: number | null;
  customerName: string | null;
  customerPhone: string | null;
  method: string | null;
  category: string | null;
  productName: string | null;
  notes: string | null;
  accountId: StatementAccountId;
  /** Signed: positive = money in, negative = money out. */
  amount: number;
  credit: number;
  debit: number;
  runningBalance: number;
}

export interface BankStatementData {
  account: {
    accountId: StatementAccountId;
    accountType: "BANK" | "CASH" | "UNASSIGNED" | "ALL";
    name: string;
    last4: string | null;
    label: string;
  };
  /** Display name per accountId, for the All Accounts "Account" column. */
  accountLabels: Record<string, string>;
  range: { from: string; to: string };
  openingBalance: number;
  received: number;
  paid: number;
  entries: number;
  closingBalance: number;
  rows: BankStatementRow[];
}

export interface BankStatementRange {
  from: string;
  to: string;
}

export interface BankStatementFilters extends BankStatementRange {
  search?: string;
  page?: number;
  limit?: number;
}

const getSummary = (params: BankStatementRange, config?: { signal?: AbortSignal }) =>
  httpService.get<{ success: boolean; data: BankStatementSummary }>("/bank-statement/summary", {
    params,
    signal: config?.signal,
  });

const exportSummary = (format: "pdf" | "excel", params: BankStatementRange) =>
  httpService.get<Blob>("/bank-statement/summary/export", { params: { ...params, format }, responseType: "blob" });

/** Running balance is computed server-side across the whole range, so every page carries on
 *  from the previous one. */
const getStatement = (accountId: StatementAccountId, params: BankStatementFilters, config?: { signal?: AbortSignal }) =>
  httpService.get<{ success: boolean; data: BankStatementData; meta: PaginationMeta }>(
    `/bank-statement/${encodeURIComponent(accountId)}`,
    { params, signal: config?.signal }
  );

/** Unpaginated bank-statement export (opening row, entries with running balance, closing row). */
const exportStatement = (format: "pdf" | "excel", accountId: StatementAccountId, params: BankStatementFilters) =>
  httpService.get<Blob>(`/bank-statement/${encodeURIComponent(accountId)}/export`, {
    params: { from: params.from, to: params.to, search: params.search, format },
    responseType: "blob",
  });

export default { getSummary, exportSummary, getStatement, exportStatement };
