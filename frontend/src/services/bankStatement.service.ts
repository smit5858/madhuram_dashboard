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
  received: number;
  currentBalance: number;
  entries: number;
}

export interface BankStatementSummary {
  range: { from: string; to: string };
  accounts: BankStatementAccountSummary[];
  /** Present only when Unassigned has entries in the range. */
  unassigned: BankStatementAccountSummary | null;
  total: { openingBalance: number; received: number; currentBalance: number; entries: number };
  /** Income still waiting for Admin approval in the range — not counted above. */
  pending: { entries: number; total: number };
}

/** Where a statement line came from — drives the "fix it here" link. */
export type StatementSourceType = "sale" | "customerLedgerEntry" | "income";

export interface BankStatementRow {
  lineId: string;
  date: string;
  /** INC-00076 style number of the Income entry this line belongs to. */
  receiptNo: string;
  /** Transaction / ledger reference, if one was recorded. */
  reference: string | null;
  incomeId: number;
  sourceType: StatementSourceType;
  sourceId: number;
  customerId: number | null;
  customerName: string | null;
  customerPhone: string | null;
  method: string | null;
  category: string | null;
  productName: string | null;
  notes: string | null;
  accountId: StatementAccountId;
  amount: number;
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
