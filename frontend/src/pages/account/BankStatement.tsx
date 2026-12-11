import { useMemo, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useSelector } from "react-redux";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { AlertTriangle, ArrowRight, Banknote, Building2, Info, Landmark, ListOrdered, Pencil } from "lucide-react";
import type { RootState } from "@/store/store";
import bankStatementService, { type BankStatementAccountSummary } from "@/services/bankStatement.service";
import ExportDropdown from "@/shared/components/ExportDropdown";
import { formatINR } from "@/shared/utils/currency";
import { formatDisplayDate } from "@/shared/utils/date";
import BankStatementFilterBar from "./components/BankStatementFilterBar";
import OpeningBalanceModal from "./components/OpeningBalanceModal";
import { readRangeFromParams, writeRangeToParams, type StatementRangeState } from "./utils/bankStatementRange";
import { bankStatementPath } from "@/routes/routing";

interface ApiErrorLike {
  response?: { data?: { message?: string } };
  message?: string;
}

const AccountCard = ({
  account,
  onOpen,
  onEditOpening,
}: {
  account: BankStatementAccountSummary;
  onOpen: () => void;
  /** Omitted when the user can't edit bank accounts (and for Unassigned). */
  onEditOpening?: () => void;
}) => {
  const isUnassigned = account.accountType === "UNASSIGNED";
  const Icon = isUnassigned ? AlertTriangle : account.accountType === "CASH" ? Banknote : Landmark;
  return (
    <div
      className={`group flex flex-col overflow-hidden rounded-2xl border shadow-sm transition hover:-translate-y-0.5 hover:shadow-md ${
        isUnassigned ? "border-amber-300 bg-amber-50/70" : "border-slate-200 bg-white hover:border-[#3d6fe0]/40"
      }`}
    >
    <button
      type="button"
      onClick={onOpen}
      className="flex flex-col gap-3 p-4 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#3d6fe0]"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <span
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
              isUnassigned ? "bg-amber-100 text-amber-700" : account.accountType === "CASH" ? "bg-emerald-50 text-emerald-700" : "bg-blue-50 text-[#3d6fe0]"
            }`}
          >
            <Icon className="h-4.5 w-4.5" />
          </span>
          <div className="min-w-0">
            <p className="truncate text-sm font-bold text-slate-900" title={account.name}>
              {account.name}
            </p>
            <p className="text-[11px] text-slate-500">
              {account.last4 ? `A/c XX${account.last4}` : isUnassigned ? "Bank not recorded" : account.accountType === "CASH" ? "Cash in hand" : "—"}
              {!account.isActive && <span className="ml-1.5 rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500">Inactive</span>}
            </p>
          </div>
        </div>
        <ArrowRight className="h-4 w-4 shrink-0 text-slate-300 transition group-hover:translate-x-0.5 group-hover:text-[#3d6fe0]" />
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div>
          <p className="text-[11px] font-medium uppercase tracking-wide text-slate-400">Received</p>
          <p className={`text-lg font-bold ${isUnassigned ? "text-amber-800" : "text-emerald-700"}`}>{formatINR(account.received)}</p>
        </div>
        <div>
          <p className="text-[11px] font-medium uppercase tracking-wide text-slate-400">Paid (Expense)</p>
          <p className={`text-lg font-bold ${isUnassigned ? "text-amber-800" : "text-rose-600"}`}>{formatINR(account.paid)}</p>
        </div>
      </div>

      <dl className="grid grid-cols-3 gap-2 border-t border-slate-100 pt-3 text-[11px]">
        <div>
          <dt className="text-slate-400">Opening</dt>
          <dd className="font-semibold text-slate-700">{isUnassigned ? "—" : formatINR(account.openingBalance)}</dd>
          {!isUnassigned && account.broughtForward !== 0 && (
            <dd
              className="text-[10px] leading-tight text-slate-400"
              title="Opening balance at the start of this period = saved opening balance + money in − money out before it"
            >
              {formatINR(account.savedOpeningBalance)} set + {formatINR(account.broughtForward)} b/f
            </dd>
          )}
        </div>
        <div>
          <dt className="text-slate-400">Current</dt>
          <dd className="font-semibold text-slate-900">{isUnassigned ? "—" : formatINR(account.currentBalance)}</dd>
        </div>
        <div className="text-right">
          <dt className="text-slate-400">Entries</dt>
          <dd className="font-semibold text-slate-700">{account.entries}</dd>
        </div>
      </dl>
    </button>
    {!isUnassigned && (
      <div className="flex items-center justify-between gap-2 border-t border-slate-100 bg-slate-50/60 px-4 py-2 text-[11px] text-slate-500">
        <span className="truncate">
          Saved opening: <span className="font-semibold text-slate-700">{formatINR(account.savedOpeningBalance)}</span>
          {account.openingBalanceDate ? ` as on ${formatDisplayDate(account.openingBalanceDate)}` : " (no date)"}
        </span>
        {onEditOpening && (
          <button
            type="button"
            onClick={onEditOpening}
            className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-1 font-semibold text-[#3d6fe0] hover:bg-blue-50"
          >
            <Pencil className="h-3 w-3" /> Set opening balance
          </button>
        )}
      </div>
    )}
    </div>
  );
};

const BankStatement = () => {
  const navigate = useNavigate();
  const { permissions, role } = useSelector((state: RootState) => state.auth);
  const pagePermission = useMemo(() => {
    const fallback = { canRead: false, canCreate: false, canUpdate: false, canDelete: false };
    if (!permissions) return fallback;
    return (
      permissions.find(
        (p) => p.routePath.toLowerCase() === "/account/bank-statement" || p.routeName.toLowerCase() === "bank statement"
      ) ?? fallback
    );
  }, [permissions]);
  // Opening balances are bank-account fields, so editing them needs update on Manage Bank Account
  // Details (the backend enforces the same).
  const canEditOpening = useMemo(
    () =>
      role === "Admin" ||
      !!permissions?.some((p) => p.routePath.toLowerCase() === "/account/bank-accounts" && p.canUpdate),
    [permissions, role]
  );
  const [editOpening, setEditOpening] = useState<BankStatementAccountSummary | null>(null);

  // The range lives in the URL so Back from an account statement returns to the same period.
  const [searchParams, setSearchParams] = useSearchParams();
  const range = useMemo(() => readRangeFromParams(searchParams), [searchParams]);
  const setRange = (next: StatementRangeState) => setSearchParams(writeRangeToParams(searchParams, next), { replace: true });

  const { data, isLoading, isError, error, isFetching } = useQuery({
    queryKey: ["bank-statement-summary", range.from, range.to],
    queryFn: ({ signal }) => bankStatementService.getSummary({ from: range.from, to: range.to }, { signal }),
    enabled: pagePermission.canRead,
    placeholderData: keepPreviousData,
  });
  const summary = data?.data?.data;

  const openStatement = (accountId: string) =>
    navigate(`${bankStatementPath(accountId)}?${writeRangeToParams(new URLSearchParams(), range).toString()}`);

  if (!pagePermission.canRead) {
    return (
      <div className="p-6 bg-white rounded-xl shadow-md">
        <div className="flex h-48 items-center justify-center text-sm text-gray-500">You do not have permission to view the bank statement.</div>
      </div>
    );
  }

  return (
    <div className="p-6 bg-white rounded-xl shadow-md flex flex-col gap-6">
      <div className="flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="text-base font-bold text-slate-900">Bank Statement</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Approved income and expenses split by the bank account or cash they went through
            {summary && (
              <>
                {" "}
                · {formatDisplayDate(summary.range.from)}
                {summary.range.from !== summary.range.to && ` to ${formatDisplayDate(summary.range.to)}`}
              </>
            )}
            {isFetching && !isLoading && <span className="ml-2 text-slate-400">(refreshing…)</span>}
          </p>
        </div>
        {summary && (summary.pending.entries > 0 || summary.pendingExpense.entries > 0) && (
          <p className="inline-flex flex-wrap items-center gap-1.5 self-start rounded-full border border-amber-200 bg-amber-50 px-3 py-1.5 text-[11px] font-medium text-amber-800 sm:self-auto">
            <Info className="h-3.5 w-3.5" />
            {[
              summary.pending.entries > 0 && `${summary.pending.entries} pending income (${formatINR(summary.pending.total)})`,
              summary.pendingExpense.entries > 0 &&
                `${summary.pendingExpense.entries} pending ${summary.pendingExpense.entries === 1 ? "expense" : "expenses"} (${formatINR(summary.pendingExpense.total)})`,
            ]
              .filter(Boolean)
              .join(" · ")}{" "}
            not included
          </p>
        )}
      </div>

      <BankStatementFilterBar range={range} onRangeChange={setRange}>
        <button
          type="button"
          onClick={() => openStatement("all")}
          className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-4 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
        >
          <ListOrdered className="h-3.5 w-3.5" /> All Accounts Statement
        </button>
        <ExportDropdown
          filePrefix="bank-statement-summary"
          onExport={(format) => bankStatementService.exportSummary(format, { from: range.from, to: range.to })}
        />
      </BankStatementFilterBar>

      {isLoading ? (
        <div className="flex h-48 items-center justify-center">
          <div className="h-8 w-8 animate-spin rounded-full border-4 border-blue-500 border-t-transparent"></div>
        </div>
      ) : isError || !summary ? (
        <div className="flex h-48 flex-col items-center justify-center gap-1 px-4 text-center text-red-500">
          <p className="text-sm font-semibold">
            {(error as ApiErrorLike)?.response?.data?.message || (error as ApiErrorLike)?.message || "Failed to load the bank statement"}
          </p>
        </div>
      ) : (
        <>
          {/* Grand total: every bank + Cash (+ Unassigned, so it always matches approved Income / Expense). */}
          <button
            type="button"
            onClick={() => openStatement("all")}
            className="flex flex-col gap-4 rounded-2xl bg-linear-to-br from-[#3d6fe0] to-[#2b54b8] p-5 text-left text-white shadow-md transition hover:shadow-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[#3d6fe0] sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="flex items-center gap-3">
              <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-white/15">
                <Building2 className="h-5 w-5" />
              </span>
              <div>
                <p className="text-xs font-medium uppercase tracking-wide text-blue-100">Total (all banks + cash)</p>
                <p className="text-2xl font-bold">{formatINR(summary.total.currentBalance)}</p>
                <p className="text-[11px] text-blue-100">
                  current balance · {summary.total.entries} {summary.total.entries === 1 ? "entry" : "entries"} in this period
                </p>
              </div>
            </div>
            <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-xs sm:grid-cols-4">
              <div>
                <dt className="text-blue-100">Opening Balance</dt>
                <dd className="text-base font-semibold">{formatINR(summary.total.openingBalance)}</dd>
              </div>
              <div>
                <dt className="text-blue-100">Received</dt>
                <dd className="text-base font-semibold">+ {formatINR(summary.total.received)}</dd>
              </div>
              <div>
                <dt className="text-blue-100">Paid (Expense)</dt>
                <dd className="text-base font-semibold">− {formatINR(summary.total.paid)}</dd>
              </div>
              <div>
                <dt className="text-blue-100">Current Balance</dt>
                <dd className="text-base font-semibold">{formatINR(summary.total.currentBalance)}</dd>
              </div>
            </dl>
          </button>

          {summary.total.entries === 0 && (
            <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50 px-4 py-3 text-center text-sm text-slate-500">
              No transactions in this period.
            </div>
          )}

          {summary.accounts.length === 0 && !summary.unassigned ? (
            <div className="flex h-32 items-center justify-center text-sm text-gray-500">
              No bank accounts configured.{" "}
              <Link to="/account/bank-accounts" className="ml-1 text-[#3d6fe0] hover:underline">
                Add one
              </Link>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
              {summary.accounts.map((account) => (
                <AccountCard
                  key={account.accountId}
                  account={account}
                  onOpen={() => openStatement(account.accountId)}
                  onEditOpening={canEditOpening && account.bankAccountId ? () => setEditOpening(account) : undefined}
                />
              ))}
              {summary.unassigned && (
                <AccountCard account={summary.unassigned} onOpen={() => openStatement("unassigned")} />
              )}
            </div>
          )}
        </>
      )}

      {editOpening?.bankAccountId && (
        <OpeningBalanceModal
          bankAccountId={editOpening.bankAccountId}
          accountName={editOpening.label}
          openingBalance={editOpening.savedOpeningBalance}
          openingBalanceDate={editOpening.openingBalanceDate}
          onClose={() => setEditOpening(null)}
        />
      )}
    </div>
  );
};

export default BankStatement;
