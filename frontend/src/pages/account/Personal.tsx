import { useEffect, useMemo, useState } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { AlertTriangle, ArrowDownLeft, ArrowUpRight, Eye, History, KeyRound, Lock, Scale, Undo2, Wallet, type LucideIcon } from "lucide-react";
import personalService, { type PersonalEntry, type PersonalEntryType } from "@/services/personal.service";
import { clearPersonalUnlock, usePersonalUnlock } from "@/shared/personal/personalUnlockStore";
import usePersonalPermission from "@/shared/personal/usePersonalPermission";
import { PERSONAL_MOVE_INVALIDATES } from "@/shared/personal/personalQueryKeys";
import { PAYMENT_METHOD_LABEL } from "@/shared/constants/paymentMethod";
import { FEED_BATCH_SIZE } from "@/shared/constants/pagination";
import { flattenUniqueById, getNextPageParam } from "@/shared/utils/pagination";
import { formatDisplayDate } from "@/shared/utils/date";
import InfiniteScrollFooter from "@/shared/components/InfiniteScrollFooter";
import ExportDropdown from "@/shared/components/ExportDropdown";
import BankStatementFilterBar from "./components/BankStatementFilterBar";
import { getPresetRange, type StatementRangeState } from "./utils/bankStatementRange";
import PersonalLockScreen from "./components/personal/PersonalLockScreen";
import PersonalChangePasswordModal from "./components/personal/PersonalChangePasswordModal";
import PersonalEntryViewModal from "./components/personal/PersonalEntryViewModal";
import PersonalAuditModal from "./components/personal/PersonalAuditModal";

interface ApiErrorLike {
  response?: { status?: number; data?: { message?: string } };
  message?: string;
}

/** Personal data queries — dropped from the cache whenever Personal locks. */
const PERSONAL_DATA_KEYS = ["personal-entries", "personal-summary"];

const TABS: { type: PersonalEntryType; label: string }[] = [
  { type: "INCOME", label: "Personal Income" },
  { type: "EXPENSE", label: "Personal Expense" },
];

const formatCurrency = (amount: number | string | undefined) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 }).format(Number(amount) || 0);

/** A 423 means the server no longer accepts our unlock token (expired, locked elsewhere, password changed). */
const isLockedError = (err: unknown) => (err as ApiErrorLike)?.response?.status === 423;

const SummaryCard = ({ label, value, icon: Icon, tone }: { label: string; value: number; icon: LucideIcon; tone: string }) => (
  <div className="rounded-2xl border border-slate-200 bg-white p-4">
    <div className="flex items-center justify-between">
      <p className="text-xs font-medium text-slate-500">{label}</p>
      <span className={`flex h-8 w-8 items-center justify-center rounded-lg ${tone}`}>
        <Icon className="h-4 w-4" />
      </span>
    </div>
    <p className="mt-1 text-2xl font-bold tabular-nums text-slate-900">{formatCurrency(value)}</p>
  </div>
);

/** Minutes left until auto-lock, refreshed every 15 s. */
const useMinutesLeft = (expiresAt: number | null) => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(timer);
  }, []);
  return expiresAt ? Math.max(0, Math.ceil((expiresAt - now) / 60000)) : 0;
};

const PersonalUnlocked = ({ expiresAt }: { expiresAt: number | null }) => {
  const queryClient = useQueryClient();
  const { isAdmin, canMove } = usePersonalPermission();
  const minutesLeft = useMinutesLeft(expiresAt);

  const [tab, setTab] = useState<PersonalEntryType>("INCOME");
  const [range, setRange] = useState<StatementRangeState>(() => ({ preset: "month", ...getPresetRange("month") }));
  const [search, setSearch] = useState("");
  const [viewEntry, setViewEntry] = useState<PersonalEntry | null>(null);
  const [moveBackEntry, setMoveBackEntry] = useState<PersonalEntry | null>(null);
  const [showChangePassword, setShowChangePassword] = useState(false);
  const [showAudit, setShowAudit] = useState(false);

  const filters = useMemo(
    () => ({ startDate: range.from, endDate: range.to, search: search || undefined }),
    [range.from, range.to, search]
  );

  const summaryQuery = useQuery({
    queryKey: ["personal-summary", filters],
    queryFn: ({ signal }) => personalService.getSummary(filters, { signal }),
  });
  const summary = summaryQuery.data?.data?.data;

  const [scrollRoot, setScrollRoot] = useState<HTMLDivElement | null>(null);
  const entriesQuery = useInfiniteQuery({
    queryKey: ["personal-entries", tab, filters],
    queryFn: ({ pageParam, signal }) =>
      personalService.getEntries({ ...filters, type: tab, page: pageParam, limit: FEED_BATCH_SIZE }, { signal }),
    initialPageParam: 1,
    getNextPageParam: (lastPage) => getNextPageParam(lastPage, FEED_BATCH_SIZE),
  });
  const entries = useMemo(() => flattenUniqueById(entriesQuery.data?.pages), [entriesQuery.data]);
  const total = entriesQuery.data?.pages.at(-1)?.data?.meta?.total ?? 0;

  // Server says locked → show the lock screen.
  useEffect(() => {
    if (isLockedError(summaryQuery.error) || isLockedError(entriesQuery.error)) clearPersonalUnlock();
  }, [summaryQuery.error, entriesQuery.error]);

  const lockMutation = useMutation({
    mutationFn: () => personalService.lock(),
    onSettled: () => {
      clearPersonalUnlock();
      toast.success("Personal locked");
    },
  });

  const moveBackMutation = useMutation({
    mutationFn: (id: number) => personalService.moveBackToBusiness([id]),
    onSuccess: (res) => {
      toast.success(res.data?.message || "Moved back to Business");
      PERSONAL_MOVE_INVALIDATES.forEach((key) => queryClient.invalidateQueries({ queryKey: [key] }));
      setMoveBackEntry(null);
    },
    onError: (err: ApiErrorLike) => {
      if (isLockedError(err)) clearPersonalUnlock();
      toast.error(err.response?.data?.message || err.message || "Failed to move back");
    },
  });

  const exportFilters = { ...filters, type: tab };

  return (
    <div className="p-6 bg-white rounded-xl shadow-md flex flex-col gap-5">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-violet-50 text-violet-600 ring-1 ring-violet-100">
            <Wallet className="h-5 w-5" />
          </span>
          <div>
            <h1 className="text-lg font-bold text-slate-900">Personal</h1>
            <p className="text-xs text-slate-500">
              Not counted in any business Income or Expense total · auto-locks in {minutesLeft} min
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {isAdmin && (
            <button
              type="button"
              onClick={() => setShowAudit(true)}
              className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-4 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <History className="h-3.5 w-3.5" /> Audit log
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowChangePassword(true)}
            className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-4 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <KeyRound className="h-3.5 w-3.5" /> Change password
          </button>
          <button
            type="button"
            onClick={() => lockMutation.mutate()}
            disabled={lockMutation.isPending}
            className="inline-flex items-center gap-1.5 rounded-full bg-slate-900 px-4 py-2.5 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-60"
          >
            <Lock className="h-3.5 w-3.5" /> Lock
          </button>
        </div>
      </div>

      {/* Summary (same date range + search as the list, both tabs) */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <SummaryCard label="Total personal income" value={summary?.totalIncome ?? 0} icon={ArrowDownLeft} tone="bg-emerald-50 text-emerald-600" />
        <SummaryCard label="Total personal expense" value={summary?.totalExpense ?? 0} icon={ArrowUpRight} tone="bg-rose-50 text-rose-600" />
        <SummaryCard label="Net" value={summary?.net ?? 0} icon={Scale} tone="bg-violet-50 text-violet-600" />
      </div>

      <BankStatementFilterBar
        range={range}
        onRangeChange={setRange}
        search={search}
        onSearchChange={setSearch}
        searchPlaceholder="Search party, category, product, note..."
      >
        <ExportDropdown
          filePrefix={`personal-${tab.toLowerCase()}`}
          onExport={(format) => personalService.exportEntries(format, exportFilters)}
        />
      </BankStatementFilterBar>

      {/* Tabs */}
      <div className="inline-flex w-fit rounded-full bg-slate-100 p-1">
        {TABS.map((t) => {
          const count = t.type === "INCOME" ? summary?.incomeCount : summary?.expenseCount;
          return (
            <button
              key={t.type}
              type="button"
              onClick={() => setTab(t.type)}
              className={`rounded-full px-4 py-2 text-xs font-semibold transition ${
                tab === t.type ? "bg-white text-slate-900 shadow-sm ring-1 ring-slate-200" : "text-slate-500 hover:text-slate-800"
              }`}
            >
              {t.label}
              {count !== undefined && <span className="ml-1.5 text-slate-400">{count}</span>}
            </button>
          );
        })}
      </div>

      {/* List */}
      <div className="rounded-xl border border-gray-200 overflow-hidden">
        {entriesQuery.isLoading ? (
          <div className="flex h-48 items-center justify-center">
            <div className="h-8 w-8 animate-spin rounded-full border-4 border-violet-500 border-t-transparent" />
          </div>
        ) : entriesQuery.isError && !entriesQuery.data ? (
          <div className="flex h-48 flex-col items-center justify-center gap-1 px-4 text-center text-red-500">
            <AlertTriangle className="h-8 w-8" />
            <p className="text-sm font-semibold">
              {(entriesQuery.error as ApiErrorLike)?.response?.data?.message || "Failed to load personal entries"}
            </p>
          </div>
        ) : entries.length === 0 ? (
          <div className="flex h-48 flex-col items-center justify-center gap-2 text-slate-400">
            <Wallet className="h-10 w-10 text-slate-300" />
            <p className="text-sm font-medium text-gray-500">
              No personal {tab === "INCOME" ? "income" : "expense"} in this period.
            </p>
            <p className="text-xs text-slate-400">Move entries here with the lock icon on the Income / Expense pages.</p>
          </div>
        ) : (
          <div ref={setScrollRoot} className="max-h-[70vh] overflow-auto">
            <table className="min-w-full divide-y divide-gray-200 text-left text-sm">
              <thead className="sticky top-0 z-10 bg-gray-50 text-xs font-semibold uppercase tracking-wider text-gray-600">
                <tr>
                  <th className="px-4 py-3 whitespace-nowrap">Date</th>
                  <th className="px-4 py-3 whitespace-nowrap">Original Type</th>
                  <th className="px-4 py-3 whitespace-nowrap">Category</th>
                  <th className="px-4 py-3 whitespace-nowrap">Party</th>
                  <th className="px-4 py-3 whitespace-nowrap text-right">Amount</th>
                  <th className="px-4 py-3 whitespace-nowrap">Payment Method / Bank</th>
                  <th className="px-4 py-3 whitespace-nowrap">Note</th>
                  <th className="px-4 py-3 whitespace-nowrap">Moved On</th>
                  <th className="px-4 py-3 whitespace-nowrap">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {entries.map((e) => (
                  <tr key={e.id} className="hover:bg-gray-50">
                    <td className="px-4 py-3 whitespace-nowrap text-gray-600">{formatDisplayDate(e.entryDate)}</td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <span
                        className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                          e.entryType === "INCOME" ? "bg-emerald-50 text-emerald-700" : "bg-rose-50 text-rose-700"
                        }`}
                      >
                        {e.entryType === "INCOME" ? "Income" : "Expense"}
                      </span>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-gray-700">{e.category}</td>
                    <td className="px-4 py-3 whitespace-nowrap font-medium text-gray-900">{e.party || "—"}</td>
                    <td className="px-4 py-3 whitespace-nowrap text-right font-semibold text-gray-900">{formatCurrency(e.amount)}</td>
                    <td className="px-4 py-3 whitespace-nowrap text-gray-700">
                      {[e.paymentMethod ? PAYMENT_METHOD_LABEL[e.paymentMethod] ?? e.paymentMethod : null, e.bank].filter(Boolean).join(" · ") || "—"}
                    </td>
                    <td className="px-4 py-3">
                      <div className="max-w-56 truncate text-gray-600" title={e.personalNote || e.description || ""}>
                        {e.personalNote || e.description || "—"}
                      </div>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-gray-500">{formatDisplayDate(e.personalMarkedAt)}</td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setViewEntry(e)}
                          className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                          title="View"
                        >
                          <Eye className="h-4 w-4" />
                        </button>
                        {canMove && (
                          <button
                            type="button"
                            onClick={() => setMoveBackEntry(e)}
                            className="rounded-lg p-1.5 text-blue-600 hover:bg-blue-50"
                            title={`Move back to ${e.entryType === "INCOME" ? "Income" : "Expense"}`}
                          >
                            <Undo2 className="h-4 w-4" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <InfiniteScrollFooter
              hasNextPage={entriesQuery.hasNextPage}
              isFetching={entriesQuery.isFetching}
              isFetchingNextPage={entriesQuery.isFetchingNextPage}
              isError={entriesQuery.isFetchNextPageError}
              onLoadMore={() => entriesQuery.fetchNextPage({ cancelRefetch: false })}
              loadedCount={entries.length}
              total={total}
              scrollRoot={scrollRoot}
              itemLabel="entries"
            />
          </div>
        )}
      </div>

      {viewEntry && <PersonalEntryViewModal entry={viewEntry} onClose={() => setViewEntry(null)} />}
      {showChangePassword && <PersonalChangePasswordModal onClose={() => setShowChangePassword(false)} />}
      {showAudit && <PersonalAuditModal onClose={() => setShowAudit(false)} />}

      {moveBackEntry && (
        <div
          className="fixed inset-0 z-70 flex items-center justify-center p-4 bg-slate-950/50 backdrop-blur-sm"
          onClick={(ev) => {
            if (ev.target === ev.currentTarget && !moveBackMutation.isPending) setMoveBackEntry(null);
          }}
        >
          <div className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-2xl border border-slate-200">
            <h3 className="mb-2 text-sm font-bold text-slate-900">Move back to Business?</h3>
            <p className="mb-4 text-xs text-slate-500">
              This {formatCurrency(moveBackEntry.amount)} entry returns to the{" "}
              <span className="font-semibold text-slate-700">{moveBackEntry.entryType === "INCOME" ? "Income" : "Expense"}</span> list
              and counts in business totals again.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setMoveBackEntry(null)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={moveBackMutation.isPending}
                onClick={() => moveBackMutation.mutate(moveBackEntry.id)}
                className="rounded-lg bg-[#3d6fe0] px-4 py-2 text-xs font-bold text-white hover:bg-[#3162d2] disabled:opacity-50"
              >
                {moveBackMutation.isPending ? "Moving..." : "Move back"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

/** Account → Personal: lock screen until unlocked with the Personal password, then the entries. */
const Personal = () => {
  const queryClient = useQueryClient();
  const { canView } = usePersonalPermission();
  const { isUnlocked, expiresAt } = usePersonalUnlock();

  // Whenever Personal locks (button, expiry, 423, logout), drop its data from the cache.
  useEffect(() => {
    if (!isUnlocked) PERSONAL_DATA_KEYS.forEach((key) => queryClient.removeQueries({ queryKey: [key] }));
  }, [isUnlocked, queryClient]);

  if (!canView) {
    return (
      <div className="p-6 bg-white rounded-xl shadow-md">
        <div className="flex h-48 items-center justify-center text-sm text-gray-500">You do not have permission to view Personal.</div>
      </div>
    );
  }

  return isUnlocked ? <PersonalUnlocked expiresAt={expiresAt} /> : <PersonalLockScreen />;
};

export default Personal;
