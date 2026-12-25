import React, { useEffect, useMemo, useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useSelector } from "react-redux";
import { useNavigate, useSearchParams } from "react-router-dom";
import { AlertTriangle, Edit2, Handshake, Plus, RotateCcw, Search as SearchIcon, Users, Wallet } from "lucide-react";
import { Field, Form, Formik, useFormikContext } from "formik";
import type { RootState } from "@/store/store";
import customerLedgerService, { type DebtorFilters, type DebtorRow } from "@/services/customerLedger.service";
import BalanceBadge from "@/shared/components/BalanceBadge";
import ShareStatementMenu from "@/pages/customers/components/ShareStatementMenu";
import SettleAdvanceModal from "@/pages/customers/components/SettleAdvanceModal";
import { PAID_ROW_CLASS, SETTLED_ROW_CLASS } from "@/shared/constants/settledRow";
import DebitedFormModal from "./components/DebitedFormModal";
import { useDebounce } from "@/hook/useDebounce";
import { formatDisplayDate, getTodayISODate } from "@/shared/utils/date";
import { formatPhoneDisplay } from "@/shared/utils/phone";
import { FEED_BATCH_SIZE } from "@/shared/constants/pagination";
import { flattenUniqueById, getNextPageParam } from "@/shared/utils/pagination";
import InfiniteScrollFooter from "@/shared/components/InfiniteScrollFooter";
import TodayFilterButton from "@/shared/components/TodayFilterButton";

interface ApiErrorLike {
  response?: { data?: { message?: string } };
  message?: string;
}

interface DebitedFilterValues {
  search: string;
  startDate: string;
  endDate: string;
}

// Auto-applies filters as they change — no separate "Apply" button, same convention as the
// Sells and Expense pages (search debounced, dates immediate).
const FilterSync = ({ setAppliedFilters }: { setAppliedFilters: React.Dispatch<React.SetStateAction<DebtorFilters>> }) => {
  const { values } = useFormikContext<DebitedFilterValues>();
  const debouncedSearch = useDebounce(values.search, 400);

  useEffect(() => {
    setAppliedFilters((prev) => ({ ...prev, search: debouncedSearch || undefined, page: 1 }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedSearch]);

  useEffect(() => {
    setAppliedFilters((prev) => ({
      ...prev,
      startDate: values.startDate || undefined,
      endDate: values.endDate || undefined,
      page: 1,
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [values.startDate, values.endDate]);

  return null;
};

// Account → Debited: every customer currently carrying a Pending balance (spec's Customer
// Account / Ledger system), latest transaction first — reuses the same central balance calc as the
// Sells table and the Customer Ledger page (see customerLedger.service.js#getDebtors).
const Debited = () => {
  const { permissions, role } = useSelector((state: RootState) => state.auth);
  // Settle Advance is Admin/Account only, same as Discount — the backend enforces it.
  const canSettle = role === "Admin" || role === "Account";
  const navigate = useNavigate();
  // Lets the Accounts dashboard's "Receivable" KPI land here on the matching tab (e.g. ?status=PENDING).
  const [searchParams] = useSearchParams();
  const initialStatusTab = searchParams.get("status") === "SETTLED" ? "SETTLED" : "PENDING";

  const pagePermission = useMemo(() => {
    const fallback = { canRead: false, canCreate: false, canUpdate: false };
    if (!permissions) return fallback;
    return permissions.find((p) => p.routePath.toLowerCase() === "/account/debited" || p.routeName.toLowerCase() === "debited") ?? fallback;
  }, [permissions]);

  const [statusTab, setStatusTab] = useState<"PENDING" | "SETTLED">(initialStatusTab);
  // No date range by default; the "Today" button narrows to ledger activity today.
  const [appliedFilters, setAppliedFilters] = useState<DebtorFilters>({});
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [editingDebtor, setEditingDebtor] = useState<DebtorRow | null>(null);
  const [settlingDebtor, setSettlingDebtor] = useState<DebtorRow | null>(null);
  const queryFilters = useMemo<DebtorFilters>(() => ({ ...appliedFilters, status: statusTab }), [appliedFilters, statusTab]);

  // Infinite feed: the first batch loads up front and the next one loads when the list is
  // scrolled to the bottom (see InfiniteScrollFooter).
  const [scrollRoot, setScrollRoot] = useState<HTMLDivElement | null>(null);
  const {
    data,
    isLoading,
    isFetching,
    isFetchingNextPage,
    isFetchNextPageError,
    hasNextPage,
    fetchNextPage,
    isError,
    error,
  } = useInfiniteQuery({
    queryKey: ["debtors", "infinite", queryFilters],
    queryFn: ({ pageParam, signal }) =>
      customerLedgerService.getDebtors({ ...queryFilters, page: pageParam, limit: FEED_BATCH_SIZE }, { signal }),
    initialPageParam: 1,
    getNextPageParam: (lastPage) => getNextPageParam(lastPage, FEED_BATCH_SIZE),
    enabled: pagePermission.canRead,
  });

  const debtors = useMemo(() => flattenUniqueById(data?.pages), [data]);
  const debtorTotal = data?.pages.at(-1)?.data?.meta?.total ?? 0;
  // If a later batch fails, the loaded rows stay and the footer offers a retry.
  const initialLoadError = isError && !data;

  const hasActiveFilters = Boolean(appliedFilters.search || appliedFilters.startDate || appliedFilters.endDate);
  const today = getTodayISODate();
  const isTodayActive = appliedFilters.startDate === today && appliedFilters.endDate === today;

  if (!pagePermission.canRead) {
    return (
      <div className="p-6 bg-white rounded-xl shadow-md">
        <div className="flex h-48 items-center justify-center text-sm text-gray-500">
          You do not have permission to view debited customers.
        </div>
      </div>
    );
  }

  return (
    <div className="p-6 bg-white rounded-xl shadow-md flex flex-col gap-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Debited</h1>
          <p className="mt-1 text-xs text-slate-500">
            {statusTab === "PENDING"
              ? "Customers currently carrying a pending balance, latest transaction first."
              : "Customers with no current outstanding balance — settled or advance, most recent activity first."}
          </p>
        </div>
        {pagePermission.canCreate && (
          <button
            type="button"
            onClick={() => setIsAddModalOpen(true)}
            className="inline-flex shrink-0 items-center gap-2 rounded-full bg-[#3d6fe0] px-4 py-2.5 text-xs font-semibold text-white shadow-md shadow-blue-500/20 transition hover:bg-[#3162d2] active:scale-[0.98]"
          >
            <Plus className="h-4 w-4" /> Add Debited Record
          </button>
        )}
      </div>

      <div className="inline-flex w-fit rounded-full border border-slate-200 bg-slate-50 p-1">
        {(["PENDING", "SETTLED"] as const).map((tab) => (
          <button
            key={tab}
            type="button"
            onClick={() => {
              setStatusTab(tab);
              setAppliedFilters((prev) => ({ ...prev, page: 1 }));
            }}
            className={`rounded-full px-4 py-1.5 text-xs font-semibold transition ${
              statusTab === tab ? "bg-white text-[#3d6fe0] shadow-sm" : "text-slate-500 hover:text-slate-700"
            }`}
          >
            {tab === "PENDING" ? "Active" : "Settled / History"}
          </button>
        ))}
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <Formik<DebitedFilterValues> initialValues={{ search: "", startDate: "", endDate: "" }} onSubmit={() => {}}>
          {({ resetForm, setFieldValue }) => (
            <Form className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
              <FilterSync setAppliedFilters={setAppliedFilters} />

              <div className="relative flex-1 min-w-64 max-w-xs">
                <SearchIcon className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <Field
                  name="search"
                  type="text"
                  placeholder="Search customer name or mobile..."
                  className="w-full rounded-full border border-slate-200 bg-slate-50 py-2.5 pl-9 pr-3 text-xs text-slate-700 focus:border-[#3d6fe0] focus:bg-white focus:outline-none"
                />
              </div>

              <Field
                name="startDate"
                type="date"
                className="rounded-full border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs text-slate-700 focus:border-[#3d6fe0] focus:bg-white focus:outline-none"
              />
              <Field
                name="endDate"
                type="date"
                className="rounded-full border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs text-slate-700 focus:border-[#3d6fe0] focus:bg-white focus:outline-none"
              />

              <TodayFilterButton
                active={isTodayActive}
                onClick={() => {
                  setFieldValue("startDate", today);
                  setFieldValue("endDate", today);
                }}
              />

              <button
                type="button"
                onClick={() => {
                  resetForm();
                  setAppliedFilters({});
                }}
                title="Reset filters"
                className={`inline-flex items-center gap-1.5 rounded-full border px-4 py-2.5 text-xs font-semibold ${
                  hasActiveFilters ? "border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100" : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                }`}
              >
                <RotateCcw className="h-3.5 w-3.5" /> Reset
              </button>
            </Form>
          )}
        </Formik>
      </div>

      <div className="rounded-xl border border-gray-200 overflow-hidden">
        {isLoading ? (
          <div className="flex h-48 items-center justify-center">
            <div className="h-8 w-8 animate-spin rounded-full border-4 border-blue-500 border-t-transparent"></div>
          </div>
        ) : initialLoadError ? (
          <div className="flex h-48 flex-col items-center justify-center text-red-500 gap-1 text-center px-4">
            <AlertTriangle className="h-8 w-8" />
            <p className="text-sm font-semibold">{(error as ApiErrorLike)?.response?.data?.message || (error as ApiErrorLike)?.message || "Failed to load debited customers"}</p>
          </div>
        ) : debtors.length === 0 ? (
          <div className="flex h-48 flex-col items-center justify-center text-slate-400 gap-2">
            <Users className="h-10 w-10 text-slate-300" />
            <p className="text-sm font-medium text-gray-500">
              {statusTab === "PENDING" ? "No customers with a pending balance." : "No settled customers yet."}
            </p>
          </div>
        ) : (
          <div ref={setScrollRoot} className="max-h-[70vh] overflow-auto">
            <table className="min-w-full divide-y divide-gray-200 text-left text-sm">
              <thead className="sticky top-0 z-10 bg-gray-50 text-xs font-semibold uppercase tracking-wider text-gray-600">
                <tr>
                  <th className="px-4 py-3 whitespace-nowrap">Sr No</th>
                  <th className="px-4 py-3 whitespace-nowrap">Customer Name</th>
                  <th className="px-4 py-3 whitespace-nowrap">Mobile No</th>
                  <th className="px-4 py-3 whitespace-nowrap">City</th>
                  <th className="px-4 py-3 whitespace-nowrap">Total Purchase</th>
                  <th className="px-4 py-3 whitespace-nowrap">Total Paid</th>
                  <th className="px-4 py-3 whitespace-nowrap">Outstanding</th>
                  <th className="px-4 py-3 whitespace-nowrap">Status</th>
                  <th className="px-4 py-3 whitespace-nowrap">Last Transaction</th>
                  <th className="px-4 py-3 whitespace-nowrap">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {debtors.map((debtor, idx) => (
                  <tr
                    key={debtor.id}
                    className={
                      debtor.settledByPayment
                        ? PAID_ROW_CLASS
                        : debtor.balance.status !== "PENDING" && debtor.totalSettled > 0
                          ? SETTLED_ROW_CLASS
                          : "hover:bg-gray-50"
                    }
                  >
                    <td className="px-4 py-3 whitespace-nowrap text-gray-500">{idx + 1}</td>
                    <td className="px-4 py-3 font-medium text-gray-900 whitespace-nowrap">{debtor.name}</td>
                    <td className="px-4 py-3 font-mono text-gray-700 whitespace-nowrap">{formatPhoneDisplay(debtor.phone)}</td>
                    <td className="px-4 py-3 text-gray-600 whitespace-nowrap">{debtor.city || "—"}</td>
                    <td className="px-4 py-3 whitespace-nowrap text-gray-700">₹{debtor.totalPurchase.toFixed(2)}</td>
                    <td className="px-4 py-3 whitespace-nowrap text-gray-700">₹{debtor.totalPaid.toFixed(2)}</td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <BalanceBadge balance={debtor.balance} />
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-gray-600">
                      {debtor.balance.label}
                      {debtor.balance.status !== "PENDING" && debtor.totalSettled > 0 && (
                        <div className="text-[11px] font-semibold text-amber-600">₹{debtor.totalSettled.toLocaleString("en-IN")} advance settled</div>
                      )}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-gray-600">
                      {debtor.lastTransactionDate ? formatDisplayDate(debtor.lastTransactionDate) : "—"}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => navigate(`/customers/${debtor.id}/ledger`)}
                          className="rounded-lg p-1.5 text-indigo-600 hover:bg-indigo-50"
                          title="View Customer Account"
                        >
                          <Wallet className="h-4 w-4" />
                        </button>
                        {pagePermission.canCreate && canSettle && debtor.balance.status === "ADVANCE" && (
                          <button
                            type="button"
                            onClick={() => setSettlingDebtor(debtor)}
                            className="inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2 py-1 text-xs font-semibold text-amber-700 hover:bg-amber-100"
                            title="Settle advance"
                          >
                            <Handshake className="h-3.5 w-3.5" /> Settle
                          </button>
                        )}
                        {/* Only editable here when this customer has a manually-added record —
                            balance built up purely from sales/payments has nothing this form can
                            edit (see Debited.tsx's Add form / customerLedger.service.js#getDebtors). */}
                        {pagePermission.canUpdate && debtor.manualDebitEntry && (
                          <button
                            type="button"
                            onClick={() => setEditingDebtor(debtor)}
                            className="rounded-lg p-1.5 text-blue-600 hover:bg-blue-50"
                            title="Edit Debited Record"
                          >
                            <Edit2 className="h-4 w-4" />
                          </button>
                        )}
                        <ShareStatementMenu
                          customerId={debtor.id}
                          customerName={debtor.name}
                          customerPhone={debtor.phone}
                          balance={debtor.balance}
                          startDate={appliedFilters.startDate}
                          endDate={appliedFilters.endDate}
                          compact
                        />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <InfiniteScrollFooter
              hasNextPage={hasNextPage}
              isFetching={isFetching}
              isFetchingNextPage={isFetchingNextPage}
              isError={isFetchNextPageError}
              // cancelRefetch: false — never abort an in-flight refetch to start the next page.
              onLoadMore={() => fetchNextPage({ cancelRefetch: false })}
              loadedCount={debtors.length}
              total={debtorTotal}
              scrollRoot={scrollRoot}
              itemLabel={statusTab === "PENDING" ? "pending customers" : "settled customers"}
            />
          </div>
        )}
      </div>

      {isAddModalOpen && <DebitedFormModal onClose={() => setIsAddModalOpen(false)} />}
      {settlingDebtor && (
        <SettleAdvanceModal
          customerId={settlingDebtor.id}
          customerName={settlingDebtor.name}
          advanceAmount={settlingDebtor.balance.amount}
          onClose={() => setSettlingDebtor(null)}
        />
      )}
      {editingDebtor && <DebitedFormModal debtor={editingDebtor} onClose={() => setEditingDebtor(null)} />}
    </div>
  );
};

export default Debited;
