import { useMemo, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useSelector } from "react-redux";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { AlertTriangle, ArrowLeft, ExternalLink } from "lucide-react";
import type { RootState } from "@/store/store";
import bankStatementService, { type BankStatementRow } from "@/services/bankStatement.service";
import ExportDropdown from "@/shared/components/ExportDropdown";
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

const PAGE_SIZE_OPTIONS = [10, 25, 50, 100];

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

  // Links only render as links where the user can actually open the target page.
  const canOpen = useMemo(() => {
    const paths = new Set((allowedRoutes ?? []).map((r) => r.path.toLowerCase()));
    return {
      income: paths.has("/account/income"),
      sells: paths.has("/sells"),
      ledger: paths.has("/sells") || paths.has("/account/debited"),
    };
  }, [allowedRoutes]);

  const [searchParams, setSearchParams] = useSearchParams();
  const range = useMemo(() => readRangeFromParams(searchParams), [searchParams]);
  const search = searchParams.get("search") ?? "";
  const page = Math.max(Number(searchParams.get("page")) || 1, 1);
  const [pageSize, setPageSize] = useState(25);

  const updateParams = (mutate: (next: URLSearchParams) => void) => {
    const next = new URLSearchParams(searchParams);
    mutate(next);
    setSearchParams(next, { replace: true });
  };
  const setRange = (nextRange: StatementRangeState) => {
    const next = writeRangeToParams(searchParams, nextRange);
    next.delete("page");
    setSearchParams(next, { replace: true });
  };
  const setSearch = (value: string) => {
    if (value === search) return;
    updateParams((next) => {
      if (value) next.set("search", value);
      else next.delete("search");
      next.delete("page");
    });
  };
  const setPage = (value: number) => updateParams((next) => (value > 1 ? next.set("page", String(value)) : next.delete("page")));

  const filters = { from: range.from, to: range.to, search: search || undefined, page, limit: pageSize };
  const { data, isLoading, isError, error, isFetching } = useQuery({
    queryKey: ["bank-statement", accountId, filters],
    queryFn: ({ signal }) => bankStatementService.getStatement(accountId, filters, { signal }),
    enabled: pagePermission.canRead,
    placeholderData: keepPreviousData,
  });
  const statement = data?.data?.data;
  const meta = data?.data?.meta ?? { page: 1, limit: pageSize, total: 0, totalPages: 1 };
  const isAll = statement?.account.accountType === "ALL";
  const isUnassigned = statement?.account.accountType === "UNASSIGNED";
  const isFirstPage = meta.page <= 1;
  const isLastPage = meta.page >= meta.totalPages;
  const columnCount = isAll ? 7 : 6;

  const backHref = `${Routing.AccountBankStatement}?${writeRangeToParams(new URLSearchParams(), range).toString()}`;

  const sourceLink = (row: BankStatementRow) => {
    if (row.sourceType === "sale" && canOpen.sells) {
      return { to: `${Routing.Sells}?openSaleId=${row.sourceId}`, label: "Open sale" };
    }
    if (row.sourceType === "customerLedgerEntry" && row.customerId && canOpen.ledger) {
      return { to: `/customers/${row.customerId}/ledger`, label: "Open ledger" };
    }
    return null;
  };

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
            {statement && ` · ${statement.entries} ${statement.entries === 1 ? "entry" : "entries"} · received ${formatINR(statement.received)}`}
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
            These approved payments have no bank recorded (e.g. older Card/UPI entries or courier charges), so they can't be placed in a
            bank account. Open each entry's sale, ledger or income record and set the bank there. Unassigned isn't a bank, so it's exported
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
        ) : isError || !statement ? (
          <div className="flex h-48 flex-col items-center justify-center gap-1 px-4 text-center text-red-500">
            <p className="text-sm font-semibold">
              {(error as ApiErrorLike)?.response?.data?.message || (error as ApiErrorLike)?.message || "Failed to load the statement"}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200 text-left text-sm">
              <thead className="bg-gray-50 text-xs font-semibold uppercase tracking-wider text-gray-600">
                <tr>
                  <th className="px-4 py-3 whitespace-nowrap">Date</th>
                  <th className="px-4 py-3 whitespace-nowrap">Reference / Receipt No.</th>
                  <th className="px-4 py-3 whitespace-nowrap">Customer / Party</th>
                  <th className="px-4 py-3">Description</th>
                  {isAll && <th className="px-4 py-3 whitespace-nowrap">Account</th>}
                  <th className="px-4 py-3 whitespace-nowrap text-right">Amount (Credit)</th>
                  <th className="px-4 py-3 whitespace-nowrap text-right">Running Balance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {isFirstPage && (
                  <tr className="bg-slate-50 font-semibold text-slate-700">
                    <td className="px-4 py-3 whitespace-nowrap">{formatDisplayDate(statement.range.from)}</td>
                    <td className="px-4 py-3" colSpan={columnCount - 2}>
                      Opening Balance
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-right">{formatINR(statement.openingBalance)}</td>
                  </tr>
                )}

                {statement.rows.length === 0 ? (
                  <tr>
                    <td colSpan={columnCount} className="px-4 py-10 text-center text-sm text-gray-500">
                      {search ? "No transactions match your search in this period." : "No transactions in this period."}
                    </td>
                  </tr>
                ) : (
                  statement.rows.map((row) => {
                    const source = sourceLink(row);
                    return (
                      <tr key={row.lineId} className="hover:bg-gray-50">
                        <td className="px-4 py-3 whitespace-nowrap text-gray-600">{formatDisplayDate(row.date)}</td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          {canOpen.income ? (
                            <Link
                              to={`${Routing.AccountIncome}?openIncomeId=${row.incomeId}`}
                              className="font-medium text-[#3d6fe0] hover:underline"
                              title="Open in Income"
                            >
                              {row.receiptNo}
                            </Link>
                          ) : (
                            <span className="font-medium text-gray-800">{row.receiptNo}</span>
                          )}
                          {row.reference && <div className="text-xs text-gray-500">Ref: {row.reference}</div>}
                          {source && (
                            <Link to={source.to} className="mt-0.5 inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-[#3d6fe0]">
                              {source.label} <ExternalLink className="h-3 w-3" />
                            </Link>
                          )}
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
                        <td className={`px-4 py-3 whitespace-nowrap text-right font-semibold ${row.amount < 0 ? "text-rose-600" : "text-emerald-700"}`}>
                          {formatINR(row.amount)}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap text-right font-medium text-gray-900">{formatINR(row.runningBalance)}</td>
                      </tr>
                    );
                  })
                )}

                {isLastPage && (
                  <tr className="bg-slate-50 font-semibold text-slate-900">
                    <td className="px-4 py-3 whitespace-nowrap">{formatDisplayDate(statement.range.to)}</td>
                    <td className="px-4 py-3" colSpan={columnCount - 3}>
                      Closing Balance
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-right text-emerald-700">{formatINR(statement.received)}</td>
                    <td className="px-4 py-3 whitespace-nowrap text-right">{formatINR(statement.closingBalance)}</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}

        {statement && meta.total > 0 && (
          <div className="flex flex-col gap-3 border-t border-gray-100 px-4 py-3 text-xs text-gray-500 sm:flex-row sm:items-center sm:justify-between">
            <span>
              Page {meta.page} of {meta.totalPages} · {meta.total} {search ? "matching " : ""}entries
            </span>
            <div className="flex items-center gap-3">
              <label className="flex items-center gap-1.5 text-gray-500">
                Rows:
                <select
                  value={pageSize}
                  onChange={(e) => {
                    setPageSize(Number(e.target.value));
                    setPage(1);
                  }}
                  className="rounded-lg border border-gray-200 px-2 py-1.5 text-xs focus:border-blue-500 focus:outline-none"
                >
                  {PAGE_SIZE_OPTIONS.map((size) => (
                    <option key={size} value={size}>
                      {size}
                    </option>
                  ))}
                </select>
              </label>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={isFirstPage}
                  onClick={() => setPage(meta.page - 1)}
                  className="rounded-lg border border-gray-200 px-3 py-1.5 font-medium hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed transition"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={isLastPage}
                  onClick={() => setPage(meta.page + 1)}
                  className="rounded-lg border border-gray-200 px-3 py-1.5 font-medium hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed transition"
                >
                  Next
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default BankStatementAccount;
