import { useMemo, useState } from "react";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { useSelector } from "react-redux";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { AlertTriangle, ArrowLeft } from "lucide-react";
import type { RootState } from "@/store/store";
import bankStatementService, { type BankStatementRow } from "@/services/bankStatement.service";
import ExportDropdown from "@/shared/components/ExportDropdown";
import InfiniteScrollFooter from "@/shared/components/InfiniteScrollFooter";
import { FEED_BATCH_SIZE } from "@/shared/constants/pagination";
import { formatINR } from "@/shared/utils/currency";
import { formatDisplayDate } from "@/shared/utils/date";
import { PAYMENT_METHOD_LABEL, type PaymentMethod } from "@/shared/constants/paymentMethod";
import { Routing } from "@/routes/routing";
import BankStatementFilterBar from "./components/BankStatementFilterBar";
import { readRangeFromParams, writeRangeToParams, type StatementRangeState } from "./utils/bankStatementRange";

interface ApiErrorLike {
  response?: { data?: { message?: string } };
  message?: string;
}

const describe = (row: BankStatementRow) =>
  [row.category, row.method ? PAYMENT_METHOD_LABEL[row.method as PaymentMethod] ?? row.method : null, row.productName]
    .filter(Boolean)
    .join(" · ");

const BankStatementAccount = () => {
  const { accountId = "all" } = useParams<{ accountId: string }>();
  const { permissions, allowedRoutes } = useSelector((state: RootState) => state.auth);

  const pagePermission = useMemo(() => {
    const fallback = { canRead: false, canCreate: false, canUpdate: false, canDelete: false };
    if (!permissions) return fallback;
    return (
      permissions.find(
        (p) => p.routePath.toLowerCase() === "/account/bank-statement" || p.routeName.toLowerCase() === "bank statement"
      ) ?? fallback
    );
  }, [permissions]);

  // The receipt number only renders as a link when the user can open the source page (Income or Expense).
  const { canOpenIncome, canOpenExpense } = useMemo(() => {
    const paths = new Set((allowedRoutes ?? []).map((r) => r.path.toLowerCase()));
    return { canOpenIncome: paths.has("/account/income"), canOpenExpense: paths.has("/account/expense") };
  }, [allowedRoutes]);

  const [searchParams, setSearchParams] = useSearchParams();
  const range = useMemo(() => readRangeFromParams(searchParams), [searchParams]);
  const search = searchParams.get("search") ?? "";
  const [scrollRoot, setScrollRoot] = useState<HTMLDivElement | null>(null);

  const setRange = (nextRange: StatementRangeState) => {
    setSearchParams(writeRangeToParams(searchParams, nextRange), { replace: true });
  };
  const setSearch = (value: string) => {
    if (value === search) return;
    const next = new URLSearchParams(searchParams);
    if (value) next.set("search", value);
    else next.delete("search");
    setSearchParams(next, { replace: true });
  };

  // Filters for the export (and the query key) — the export always covers every matching row.
  const filters = { from: range.from, to: range.to, search: search || undefined };
  const {
    data,
    isLoading,
    isError,
    error,
    isFetching,
    isFetchingNextPage,
    isFetchNextPageError,
    hasNextPage,
    fetchNextPage,
  } = useInfiniteQuery({
    queryKey: ["bank-statement", accountId, "infinite", filters],
    queryFn: ({ pageParam, signal }) =>
      bankStatementService.getStatement(accountId, { ...filters, page: pageParam, limit: FEED_BATCH_SIZE }, { signal }),
    initialPageParam: 1,
    getNextPageParam: (lastPage) => {
      const meta = lastPage.data?.meta;
      if (!meta || meta.page >= meta.totalPages) return undefined;
      if ((lastPage.data?.data?.rows.length ?? 0) < FEED_BATCH_SIZE) return undefined;
      return meta.page + 1;
    },
    enabled: pagePermission.canRead,
    placeholderData: keepPreviousData,
  });

  // Header figures (opening, totals, closing) are the same on every batch; take them from the first.
  const statement = data?.pages[0]?.data?.data;
  const total = data?.pages.at(-1)?.data?.meta?.total ?? 0;
  // Newest first across every loaded batch; drop a repeat row if an entry landed mid-scroll.
  const rows = useMemo(() => {
    const seen = new Set<string>();
    const result: BankStatementRow[] = [];
    for (const page of data?.pages ?? []) {
      for (const row of page.data?.data?.rows ?? []) {
        if (seen.has(row.lineId)) continue;
        seen.add(row.lineId);
        result.push(row);
      }
    }
    return result;
  }, [data]);
  // A failed later batch keeps the loaded rows and retries from the footer instead.
  const initialLoadError = isError && !statement;
  const isAll = statement?.account.accountType === "ALL";
  const isUnassigned = statement?.account.accountType === "UNASSIGNED";
  const columnCount = isAll ? 8 : 7;

  const backHref = `${Routing.AccountBankStatement}?${writeRangeToParams(new URLSearchParams(), range).toString()}`;

  if (!pagePermission.canRead) {
    return (
      <div className="p-6 bg-white rounded-xl shadow-md">
        <div className="flex h-48 items-center justify-center text-sm text-gray-500">You do not have permission to view the bank statement.</div>
      </div>
    );
  }

  return (
    <div className="p-6 bg-white rounded-xl shadow-md flex flex-col gap-6">
      {/* Header: account on the left, highlighted Current Balance on the right. */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex flex-col gap-1">
          <Link to={backHref} className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-[#3d6fe0]">
            <ArrowLeft className="h-3.5 w-3.5" /> Bank Statement
          </Link>
          <h2 className="text-lg font-bold text-slate-900">
            {statement?.account.name ?? (isLoading ? "Loading…" : "Account statement")}
            {statement?.account.last4 && <span className="ml-2 text-sm font-medium text-slate-500">A/c XX{statement.account.last4}</span>}
          </h2>
          <p className="text-xs text-slate-500">
            {formatDisplayDate(range.from)}
            {range.from !== range.to && ` to ${formatDisplayDate(range.to)}`}
            {statement && ` · ${statement.entries} ${statement.entries === 1 ? "entry" : "entries"} · received ${formatINR(statement.received)} · paid ${formatINR(statement.paid)}`}
            {isFetching && !isLoading && <span className="ml-2 text-slate-400">(refreshing…)</span>}
          </p>
        </div>
        {statement && !isUnassigned && (
          <div className="rounded-2xl bg-linear-to-br from-[#3d6fe0] to-[#2b54b8] px-5 py-3 text-right text-white shadow-md">
            <p className="text-[11px] font-medium uppercase tracking-wide text-blue-100">Current Balance</p>
            <p className="text-2xl font-bold">{formatINR(statement.closingBalance)}</p>
            <p className="text-[11px] text-blue-100">as on {formatDisplayDate(statement.range.to)}</p>
          </div>
        )}
      </div>

      {isUnassigned && (
        <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <p>
            These approved payments and expenses have no bank recorded (e.g. older Card/UPI entries or courier charges), so they can't be
            placed in a bank account. Open each entry's income or expense record and set the bank there. Unassigned isn't a bank, so it's exported
            only as part of the All Accounts statement.
          </p>
        </div>
      )}

      <BankStatementFilterBar range={range} onRangeChange={setRange} search={search} onSearchChange={setSearch}>
        {!isUnassigned && (
          <ExportDropdown
            filePrefix={`bank-statement-${accountId}`}
            onExport={(format) => bankStatementService.exportStatement(format, accountId, filters)}
          />
        )}
      </BankStatementFilterBar>

      <div className="rounded-xl border border-gray-200 overflow-hidden">
        {isLoading ? (
          <div className="flex h-48 items-center justify-center">
            <div className="h-8 w-8 animate-spin rounded-full border-4 border-blue-500 border-t-transparent"></div>
          </div>
        ) : initialLoadError || !statement ? (
          <div className="flex h-48 flex-col items-center justify-center gap-1 px-4 text-center text-red-500">
            <p className="text-sm font-semibold">
              {(error as ApiErrorLike)?.response?.data?.message || (error as ApiErrorLike)?.message || "Failed to load the statement"}
            </p>
          </div>
        ) : (
          <div ref={setScrollRoot} className="max-h-[70vh] overflow-auto">
            <table className="min-w-full divide-y divide-gray-200 text-left text-sm">
              <thead className="sticky top-0 z-10 bg-gray-50 text-xs font-semibold uppercase tracking-wider text-gray-600">
                <tr>
                  <th className="px-4 py-3 whitespace-nowrap">Date</th>
                  <th className="px-4 py-3 whitespace-nowrap">Reference / Receipt No.</th>
                  <th className="px-4 py-3 whitespace-nowrap">Customer / Party</th>
                  <th className="px-4 py-3">Description</th>
                  {isAll && <th className="px-4 py-3 whitespace-nowrap">Account</th>}
                  <th className="px-4 py-3 whitespace-nowrap text-right">Credit</th>
                  <th className="px-4 py-3 whitespace-nowrap text-right">Debit</th>
                  <th className="px-4 py-3 whitespace-nowrap text-right">Running Balance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {/* Newest first: the statement opens with the closing balance and ends at the opening. */}
                <tr className="bg-slate-50 font-semibold text-slate-900">
                  <td className="px-4 py-3 whitespace-nowrap">{formatDisplayDate(statement.range.to)}</td>
                  <td className="px-4 py-3" colSpan={columnCount - 4}>
                    Closing Balance
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap text-right text-emerald-700">{formatINR(statement.received)}</td>
                  <td className="px-4 py-3 whitespace-nowrap text-right text-rose-600">{formatINR(statement.paid)}</td>
                  <td className="px-4 py-3 whitespace-nowrap text-right">{formatINR(statement.closingBalance)}</td>
                </tr>

                {rows.length === 0 ? (
                  <tr>
                    <td colSpan={columnCount} className="px-4 py-10 text-center text-sm text-gray-500">
                      {search ? "No transactions match your search in this period." : "No transactions in this period."}
                    </td>
                  </tr>
                ) : (
                  rows.map((row) => {
                    const isExpense = row.entryType === "EXPENSE";
                    const isPersonal = row.isPersonal || row.sourceType === "personal";
                    const canOpen = !isPersonal && row.incomeId !== null && (isExpense ? canOpenExpense : canOpenIncome);
                    const sourceHref = isExpense
                      ? `${Routing.AccountExpense}?openExpenseId=${row.incomeId}`
                      : `${Routing.AccountIncome}?openIncomeId=${row.incomeId}`;
                    return (
                      <tr key={row.lineId} className="hover:bg-gray-50">
                        <td className="px-4 py-3 whitespace-nowrap text-gray-600">{formatDisplayDate(row.date)}</td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          {isPersonal ? (
                            <span
                              className="inline-flex rounded-full border border-violet-200 bg-violet-50 px-2 py-0.5 text-xs font-semibold text-violet-700"
                              title="Personal entry, kept here so the bank balance matches the real bank"
                            >
                              Personal
                            </span>
                          ) : canOpen ? (
                            <Link
                              to={sourceHref}
                              className="font-medium text-[#3d6fe0] hover:underline"
                              title={isExpense ? "Open in Expense" : "Open in Income"}
                            >
                              {row.receiptNo}
                            </Link>
                          ) : (
                            <span className="font-medium text-gray-800">{row.receiptNo ?? "—"}</span>
                          )}
                          {row.reference && <div className="text-xs text-gray-500">Ref: {row.reference}</div>}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <div className="font-medium text-gray-900">{row.customerName || "—"}</div>
                          {row.customerPhone && <div className="text-xs text-gray-500">{row.customerPhone}</div>}
                        </td>
                        <td className="px-4 py-3">
                          <div className="max-w-72 truncate text-gray-700" title={describe(row)}>
                            {describe(row) || "—"}
                          </div>
                          {row.notes && (
                            <div className="max-w-72 truncate text-xs text-gray-400" title={row.notes}>
                              {row.notes}
                            </div>
                          )}
                        </td>
                        {isAll && (
                          <td className="px-4 py-3 whitespace-nowrap">
                            <span
                              className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
                                row.accountId === "unassigned"
                                  ? "border border-amber-200 bg-amber-50 text-amber-800"
                                  : "border border-slate-200 bg-slate-50 text-slate-700"
                              }`}
                            >
                              {statement.accountLabels[row.accountId] ?? row.accountId}
                            </span>
                          </td>
                        )}
                        <td className="px-4 py-3 whitespace-nowrap text-right font-semibold text-emerald-700">
                          {row.credit ? formatINR(row.credit) : ""}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap text-right font-semibold text-rose-600">
                          {row.debit ? formatINR(row.debit) : ""}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap text-right font-medium text-gray-900">{formatINR(row.runningBalance)}</td>
                      </tr>
                    );
                  })
                )}

                {!hasNextPage && (
                  <tr className="bg-slate-50 font-semibold text-slate-700">
                    <td className="px-4 py-3 whitespace-nowrap">{formatDisplayDate(statement.range.from)}</td>
                    <td className="px-4 py-3" colSpan={columnCount - 2}>
                      Opening Balance
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-right">{formatINR(statement.openingBalance)}</td>
                  </tr>
                )}
              </tbody>
            </table>
            <InfiniteScrollFooter
              hasNextPage={hasNextPage}
              isFetching={isFetching}
              isFetchingNextPage={isFetchingNextPage}
              isError={isFetchNextPageError}
              // cancelRefetch: false — never abort an in-flight refetch to start the next batch.
              onLoadMore={() => fetchNextPage({ cancelRefetch: false })}
              loadedCount={rows.length}
              total={total}
              scrollRoot={scrollRoot}
              itemLabel={search ? "matching entries" : "entries"}
            />
          </div>
        )}
      </div>
    </div>
  );
};

export default BankStatementAccount;
