import React, { useEffect, useMemo, useRef, useState } from "react";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useSelector } from "react-redux";
import { Link, useSearchParams } from "react-router-dom";
import toast from "react-hot-toast";
import { Field, Form, Formik, useFormikContext, type FormikProps } from "formik";
import { Eye, Edit2, Trash2, Plus, RotateCcw, Loader2, Search as SearchIcon, CheckCircle2, XCircle } from "lucide-react";
import type { RootState } from "@/store/store";
import incomeService, { type IncomeEntryData, type IncomeFilters } from "@/services/income.service";
import { incomeFilterSchema, type IncomeFilterValues } from "@/validation/income.validation";
import { useDebounce } from "@/hook/useDebounce";
import { PAYMENT_METHOD_OPTIONS } from "@/shared/constants/paymentMethod";
import { STATUS_LABEL, STATUS_BADGE_CLASS } from "@/shared/constants/courierStatus";
import { formatDisplayDate, getTodayISODate } from "@/shared/utils/date";
import { FEED_BATCH_SIZE } from "@/shared/constants/pagination";
import { flattenUniqueById, getNextPageParam } from "@/shared/utils/pagination";
import InfiniteScrollFooter from "@/shared/components/InfiniteScrollFooter";
import IncomeViewModal from "./components/IncomeViewModal";
import IncomeFormModal from "./components/IncomeFormModal";
import IncomeStatusBadge from "./components/IncomeStatusBadge";
import ExportDropdown from "@/shared/components/ExportDropdown";
import TodayFilterButton from "@/shared/components/TodayFilterButton";
import useUnreadHighlight, { UNREAD_ROW_CLASS } from "@/hook/useUnreadHighlight";
import usePersonalPermission from "@/shared/personal/usePersonalPermission";
import MoveToPersonalButton from "@/shared/personal/MoveToPersonalButton";
import MoveToPersonalModal, { type MoveCandidate } from "@/shared/personal/MoveToPersonalModal";
import BulkStatusConfirmModal from "./components/BulkStatusConfirmModal";
import { runBulkStatusAction } from "./utils/bulkStatus";

interface ApiErrorLike {
  response?: { data?: { message?: string } };
  message?: string;
}

const STATUS_OPTIONS = [
  { value: "", label: "All Status" },
  { value: "PENDING", label: "Pending Approval" },
  { value: "APPROVED", label: "Approved" },
  { value: "REJECTED", label: "Rejected" },
];

const formatCurrency = (amount: number | string | undefined) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 }).format(Number(amount) || 0);

const FilterSync = ({
  setAppliedFilters,
}: {
  setAppliedFilters: React.Dispatch<React.SetStateAction<IncomeFilters>>;
}) => {
  const { values } = useFormikContext<IncomeFilterValues>();
  const debouncedSearch = useDebounce(values.search, 400);

  useEffect(() => {
    setAppliedFilters((prev) => ({ ...prev, search: debouncedSearch || undefined, page: 1 }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedSearch]);

  useEffect(() => {
    setAppliedFilters((prev) => ({
      ...prev,
      paymentMethod: (values.paymentMethod || undefined) as IncomeFilters["paymentMethod"],
      status: (values.status || undefined) as IncomeFilters["status"],
      startDate: values.startDate || undefined,
      endDate: values.endDate || undefined,
      page: 1,
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [values.paymentMethod, values.status, values.startDate, values.endDate]);

  return null;
};

const Income = () => {
  const queryClient = useQueryClient();
  const isUnread = useUnreadHighlight();
  const { permissions, role, allowedRoutes } = useSelector((state: RootState) => state.auth);
  const isAdmin = role === "Admin";
  // Customer Ledger is guarded by read on /sells OR /account/debited (see appRouting.tsx), so
  // only link the name when the user can actually open that page.
  const canOpenLedger = useMemo(
    () => (allowedRoutes ?? []).some((r) => ["/sells", "/account/debited"].includes(r.path.toLowerCase())),
    [allowedRoutes]
  );

  const pagePermission = useMemo(() => {
    const fallback = { canRead: false, canCreate: false, canUpdate: false, canDelete: false };
    if (!permissions) return fallback;
    return (
      permissions.find(
        (p) => p.routePath.toLowerCase() === "/account/income" || p.routeName.toLowerCase() === "account income"
      ) ?? fallback
    );
  }, [permissions]);

  // No date range by default; the "Today" button narrows the list to today's records.
  const defaultFilterValues: IncomeFilterValues = { search: "", paymentMethod: "", status: "", startDate: "", endDate: "" };

  // Filters are mirrored into the URL query string so they survive leaving the page (e.g. opening
  // a customer's debited account from the list) and coming back with the browser's Back button.
  const [searchParams, setSearchParams] = useSearchParams();
  const [initialFilterValues] = useState<IncomeFilterValues>(() => ({
    search: searchParams.get("search") ?? "",
    paymentMethod: (searchParams.get("paymentMethod") ?? "") as IncomeFilterValues["paymentMethod"],
    status: (searchParams.get("status") ?? "") as IncomeFilterValues["status"],
    startDate: searchParams.get("startDate") ?? "",
    endDate: searchParams.get("endDate") ?? "",
  }));
  const [appliedFilters, setAppliedFilters] = useState<IncomeFilters>(() => ({
    search: initialFilterValues.search || undefined,
    paymentMethod: (initialFilterValues.paymentMethod || undefined) as IncomeFilters["paymentMethod"],
    status: (initialFilterValues.status || undefined) as IncomeFilters["status"],
    startDate: initialFilterValues.startDate || undefined,
    endDate: initialFilterValues.endDate || undefined,
  }));
  const filterFormRef = useRef<FormikProps<IncomeFilterValues>>(null);

  useEffect(() => {
    const next = new URLSearchParams();
    if (appliedFilters.search) next.set("search", appliedFilters.search);
    if (appliedFilters.paymentMethod) next.set("paymentMethod", appliedFilters.paymentMethod);
    if (appliedFilters.status) next.set("status", appliedFilters.status);
    if (appliedFilters.startDate) next.set("startDate", appliedFilters.startDate);
    if (appliedFilters.endDate) next.set("endDate", appliedFilters.endDate);
    if (next.toString() !== searchParams.toString()) setSearchParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appliedFilters]);

  const [viewEntry, setViewEntry] = useState<IncomeEntryData | null>(null);
  const [editEntry, setEditEntry] = useState<IncomeEntryData | null>(null);

  // Deep link from Bank Statement (?openIncomeId=<id>): opens that entry's view modal. Read once
  // on mount, because the filter→URL sync above rewrites the query string and would drop it.
  const [openIncomeId] = useState(() => Number(searchParams.get("openIncomeId")) || null);
  useEffect(() => {
    if (!openIncomeId || !pagePermission.canRead) return;
    incomeService
      .getIncomeById(openIncomeId)
      .then((res) => {
        if (res.data?.data) setViewEntry(res.data.data);
      })
      .catch(() => toast.error("Could not open the linked income record"));
  }, [openIncomeId, pagePermission.canRead]);
  const [showAddModal, setShowAddModal] = useState(false);
  const [deleteId, setDeleteId] = useState<number | null>(null);

  // Account → Personal: single-row action + multi-select bulk move (any entry not already in
  // Personal can move — the API says why not in personalMoveBlockedReason).
  const { canMove: canMoveToPersonal } = usePersonalPermission();
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [moveEntries, setMoveEntries] = useState<MoveCandidate[] | null>(null);
  // A filter change starts a new list, so the selection resets (render-time, no effect).
  const [selectionFilters, setSelectionFilters] = useState(appliedFilters);
  if (selectionFilters !== appliedFilters) {
    setSelectionFilters(appliedFilters);
    setSelectedIds(new Set());
  }
  const [approveEntry, setApproveEntry] = useState<IncomeEntryData | null>(null);
  const [rejectEntry, setRejectEntry] = useState<IncomeEntryData | null>(null);

  // Infinite feed: the first batch loads up front and the next one loads when the list is
  // scrolled to the bottom (see InfiniteScrollFooter). Filters are part of the key, so any change
  // restarts the feed from the first batch.
  const [scrollRoot, setScrollRoot] = useState<HTMLDivElement | null>(null);
  const {
    data: incomeResponse,
    isLoading,
    isFetching,
    isFetchingNextPage,
    isFetchNextPageError,
    hasNextPage,
    fetchNextPage,
    isError,
    error,
  } = useInfiniteQuery({
    queryKey: ["income", "infinite", appliedFilters],
    queryFn: ({ pageParam, signal }) =>
      incomeService.getIncomeEntries({ ...appliedFilters, page: pageParam, limit: FEED_BATCH_SIZE }, { signal }),
    initialPageParam: 1,
    getNextPageParam: (lastPage) => getNextPageParam(lastPage, FEED_BATCH_SIZE),
    enabled: pagePermission.canRead,
  });

  const incomeList = useMemo(() => flattenUniqueById(incomeResponse?.pages), [incomeResponse]);
  const incomeTotal = incomeResponse?.pages.at(-1)?.data?.meta?.total ?? 0;
  // A row is selectable to move it to Personal, or (Admin) to bulk approve/reject it while PENDING.
  const showSelection = canMoveToPersonal || isAdmin;
  const isMovable = (e: IncomeEntryData) => canMoveToPersonal && !e.personalMoveBlockedReason;
  const isBulkReviewable = (e: IncomeEntryData) => isAdmin && e.status === "PENDING";
  const selectableIncome = incomeList.filter((e) => e.id && (isMovable(e) || isBulkReviewable(e)));
  const allSelectableSelected = selectableIncome.length > 0 && selectableIncome.every((e) => selectedIds.has(e.id!));
  const selectedEntries = incomeList.filter((e) => e.id && selectedIds.has(e.id));
  const selectedMovable = selectedEntries.filter(isMovable);
  const selectedPending = selectedEntries.filter(isBulkReviewable);
  const selectedPendingTotal = selectedPending.reduce((sum, e) => sum + (Number(e.amount) || 0), 0);
  const toggleSelected = (id: number) =>
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const toggleAllSelectable = () =>
    setSelectedIds(allSelectableSelected ? new Set() : new Set(selectableIncome.map((e) => e.id!)));
  // If a later batch fails, the loaded rows stay and the footer offers a retry.
  const initialLoadError = isError && !incomeResponse;

  const [dailyScrollRoot, setDailyScrollRoot] = useState<HTMLDivElement | null>(null);
  const {
    data: dailyResponse,
    isLoading: isDailyLoading,
    isError: isDailyQueryError,
    isFetching: isDailyFetching,
    isFetchingNextPage: isDailyFetchingNextPage,
    isFetchNextPageError: isDailyFetchNextPageError,
    hasNextPage: hasDailyNextPage,
    fetchNextPage: fetchDailyNextPage,
  } = useInfiniteQuery({
    queryKey: ["daily-balances", "infinite"],
    queryFn: ({ pageParam, signal }) =>
      incomeService.getDailyBalances({ page: pageParam, limit: FEED_BATCH_SIZE }, { signal }),
    initialPageParam: 1,
    getNextPageParam: (lastPage) => getNextPageParam(lastPage, FEED_BATCH_SIZE),
    enabled: pagePermission.canRead,
  });
  const dailyList = useMemo(() => flattenUniqueById(dailyResponse?.pages), [dailyResponse]);
  const dailyTotal = dailyResponse?.pages.at(-1)?.data?.meta?.total ?? 0;
  const isDailyError = isDailyQueryError && !dailyResponse;

  const deleteMutation = useMutation({
    mutationFn: (id: number) => incomeService.deleteIncomeEntry(id),
    onSuccess: (res) => {
      toast.success(res.data?.message || "Income record deleted successfully");
      queryClient.invalidateQueries({ queryKey: ["income"] });
      queryClient.invalidateQueries({ queryKey: ["income-totals"] });
      queryClient.invalidateQueries({ queryKey: ["daily-balances"] });
      setDeleteId(null);
    },
    onError: (err: ApiErrorLike) => {
      toast.error(err.response?.data?.message || err.message || "Failed to delete income record");
    },
  });

  const approveMutation = useMutation({
    mutationFn: (id: number) => incomeService.approveIncomeEntry(id),
    onSuccess: (res) => {
      toast.success(res.data?.message || "Selling entry approved successfully.");
      queryClient.invalidateQueries({ queryKey: ["income"] });
      queryClient.invalidateQueries({ queryKey: ["income-totals"] });
      queryClient.invalidateQueries({ queryKey: ["daily-balances"] });
      setApproveEntry(null);
    },
    onError: (err: ApiErrorLike) => {
      toast.error(err.response?.data?.message || err.message || "Failed to approve selling entry");
    },
  });

  const rejectMutation = useMutation({
    mutationFn: (id: number) => incomeService.rejectIncomeEntry(id),
    onSuccess: (res) => {
      toast.success(res.data?.message || "Selling entry rejected successfully.");
      queryClient.invalidateQueries({ queryKey: ["income"] });
      queryClient.invalidateQueries({ queryKey: ["income-totals"] });
      queryClient.invalidateQueries({ queryKey: ["daily-balances"] });
      setRejectEntry(null);
    },
    onError: (err: ApiErrorLike) => {
      toast.error(err.response?.data?.message || err.message || "Failed to reject selling entry");
    },
  });

  // Snapshot of the pending rows at click time, so a realtime refetch mid-run cannot change it.
  const [bulkAction, setBulkAction] = useState<{ action: "approve" | "reject"; ids: number[]; total: number } | null>(null);
  const openBulkAction = (action: "approve" | "reject") =>
    setBulkAction({ action, ids: selectedPending.map((e) => e.id!), total: selectedPendingTotal });
  const bulkStatusMutation = useMutation({
    mutationFn: ({ action, ids }: { action: "approve" | "reject"; ids: number[] }) =>
      runBulkStatusAction(ids, action === "approve" ? incomeService.approveIncomeEntry : incomeService.rejectIncomeEntry),
    onSuccess: ({ succeeded, failed }, { action }) => {
      const verb = action === "approve" ? "approved" : "rejected";
      if (succeeded.length) toast.success(`${succeeded.length} selling entr${succeeded.length === 1 ? "y" : "ies"} ${verb}`);
      if (failed.length) toast.error(`${failed.length} could not be ${verb}: ${failed[0].message}`);
      queryClient.invalidateQueries({ queryKey: ["income"] });
      queryClient.invalidateQueries({ queryKey: ["income-totals"] });
      queryClient.invalidateQueries({ queryKey: ["daily-balances"] });
      // Keep only the failed rows selected so they can be retried.
      setSelectedIds(new Set(failed.map((f) => f.id)));
      setBulkAction(null);
    },
  });

  const hasActiveFilters = Boolean(
    appliedFilters.search ||
      appliedFilters.paymentMethod ||
      appliedFilters.status ||
      appliedFilters.startDate ||
      appliedFilters.endDate
  );
  // Calendar date: the Today filter shows only today's date.
  const today = getTodayISODate();
  const isTodayActive = appliedFilters.startDate === today && appliedFilters.endDate === today;

  const handleToday = () => {
    filterFormRef.current?.setFieldValue("startDate", today);
    filterFormRef.current?.setFieldValue("endDate", today);
  };

  const handleReset = () => {
    // Explicit values: the form's initialValues may have come from the URL, not the defaults.
    filterFormRef.current?.resetForm({ values: defaultFilterValues });
    setAppliedFilters({});
  };

  if (!pagePermission.canRead) {
    return (
      <div className="p-6 bg-white rounded-xl shadow-md">
        <div className="flex h-48 items-center justify-center text-sm text-gray-500">
          You do not have permission to view income records.
        </div>
      </div>
    );
  }

  return (
    <div className="p-6 bg-white rounded-xl shadow-md flex flex-col gap-6">
      {pagePermission.canRead && (
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm flex items-center justify-between text-xs">
          <Formik
            innerRef={filterFormRef}
            initialValues={initialFilterValues}
            validate={(values) => {
              const result = incomeFilterSchema.safeParse(values);
              return result.success ? {} : { search: result.error.issues[0]?.message };
            }}
            onSubmit={() => { }}
          >
            <Form className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
              <FilterSync setAppliedFilters={setAppliedFilters} />

              <div className="relative flex-1 min-w-50 max-w-xs">
                <SearchIcon className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <Field
                  name="search"
                  type="text"
                  placeholder="Search customer, phone, product, serial..."
                  className="w-full rounded-full border border-slate-200 bg-slate-50 py-2.5 pl-9 pr-3 text-xs text-slate-700 focus:border-[#3d6fe0] focus:bg-white focus:outline-none"
                />
              </div>

              <Field
                name="startDate"
                type="date"
                aria-label="From date"
                className="rounded-full border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs text-slate-700 focus:border-[#3d6fe0] focus:bg-white focus:outline-none"
              />
              <Field
                name="endDate"
                type="date"
                aria-label="To date"
                className="rounded-full border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs text-slate-700 focus:border-[#3d6fe0] focus:bg-white focus:outline-none"
              />

              <TodayFilterButton active={isTodayActive} onClick={handleToday} />

              <Field
                as="select"
                name="paymentMethod"
                className="rounded-full border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs font-medium text-slate-700 focus:border-[#3d6fe0] focus:bg-white focus:outline-none cursor-pointer"
              >
                <option value="">All Types</option>
                {PAYMENT_METHOD_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </Field>

              <Field
                as="select"
                name="status"
                className="rounded-full border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs font-medium text-slate-700 focus:border-[#3d6fe0] focus:bg-white focus:outline-none cursor-pointer"
              >
                {STATUS_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </Field>

              <button
                type="button"
                onClick={handleReset}
                title="Reset filters"
                className={`inline-flex items-center gap-1.5 rounded-full border px-4 py-2.5 text-xs font-semibold ${hasActiveFilters
                    ? "border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100"
                    : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                  }`}
              >
                <RotateCcw className="h-3.5 w-3.5" /> Reset
              </button>
            </Form>
          </Formik>
          <div className="flex flex-col-reverse items-stretch gap-3 sm:flex-row sm:items-center sm:justify-end">
            <ExportDropdown
              filePrefix="income"
              onExport={(format) => incomeService.exportIncome(format, appliedFilters)}
            />
            {pagePermission.canCreate && (
              <button
                type="button"
                onClick={() => setShowAddModal(true)}
                className="inline-flex items-center justify-center gap-1.5 rounded-full bg-[#3d6fe0] px-5 py-2.5 text-sm font-semibold text-white shadow-md shadow-blue-500/10 hover:bg-[#3162d2] active:scale-[0.98]"
              >
                <Plus className="h-4 w-4" /> Add Record
              </button>
            )}
          </div>
        </div>
      )}

      {showSelection && selectedIds.size > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-violet-200 bg-violet-50 px-4 py-2.5 text-xs">
          <span className="font-semibold text-violet-800">
            {selectedIds.size} selected
            {isAdmin && selectedPending.length > 0 && (
              <span className="font-medium text-violet-600">
                {" "}· {selectedPending.length} pending ({formatCurrency(selectedPendingTotal)})
              </span>
            )}
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setSelectedIds(new Set())}
              className="rounded-full border border-violet-200 bg-white px-3 py-1.5 font-semibold text-violet-700 hover:bg-violet-100"
            >
              Clear
            </button>
            {isAdmin && selectedPending.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={() => openBulkAction("approve")}
                  className="inline-flex items-center gap-1 rounded-full bg-emerald-600 px-3 py-1.5 font-bold text-white hover:bg-emerald-700"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" /> Approve ({selectedPending.length})
                </button>
                <button
                  type="button"
                  onClick={() => openBulkAction("reject")}
                  className="inline-flex items-center gap-1 rounded-full bg-rose-600 px-3 py-1.5 font-bold text-white hover:bg-rose-700"
                >
                  <XCircle className="h-3.5 w-3.5" /> Reject ({selectedPending.length})
                </button>
              </>
            )}
            {selectedMovable.length > 0 && (
              <button
                type="button"
                onClick={() => setMoveEntries(selectedMovable.map((e) => ({ id: e.id!, amount: e.amount })))}
                className="rounded-full bg-violet-600 px-3 py-1.5 font-bold text-white hover:bg-violet-700"
              >
                Move to Personal{selectedMovable.length !== selectedIds.size ? ` (${selectedMovable.length})` : ""}
              </button>
            )}
          </div>
        </div>
      )}

      <div className="rounded-xl border border-gray-200 overflow-hidden">
        {isLoading ? (
          <div className="flex h-48 items-center justify-center">
            <div className="h-8 w-8 animate-spin rounded-full border-4 border-blue-500 border-t-transparent"></div>
          </div>
        ) : initialLoadError ? (
          <div className="flex h-48 flex-col items-center justify-center text-red-500 gap-1 text-center px-4">
            <p className="text-sm font-semibold">
              {(error as ApiErrorLike)?.response?.data?.message || (error as ApiErrorLike)?.message || "Failed to load income records"}
            </p>
          </div>
        ) : incomeList.length === 0 ? (
          <div className="flex h-48 items-center justify-center text-sm text-gray-500">No income records found.</div>
        ) : (
          <div ref={setScrollRoot} className="max-h-[70vh] overflow-auto">
            <table className="min-w-full divide-y divide-gray-200 text-left text-sm">
              <thead className="sticky top-0 z-10 bg-gray-50 text-xs font-semibold uppercase tracking-wider text-gray-600">
                <tr>
                  {showSelection && (
                    <th className="px-4 py-3 w-10">
                      <input
                        type="checkbox"
                        aria-label="Select all selectable entries"
                        title="Select all selectable entries"
                        checked={allSelectableSelected}
                        disabled={selectableIncome.length === 0}
                        onChange={toggleAllSelectable}
                        className="h-4 w-4 cursor-pointer rounded border-slate-300 accent-violet-600"
                      />
                    </th>
                  )}
                  <th className="px-4 py-3 whitespace-nowrap">Sr No</th>
                  <th className="px-4 py-3 whitespace-nowrap">Customer Name</th>
                  <th className="px-4 py-3 whitespace-nowrap">Product / Serial No</th>
                  <th className="px-4 py-3 whitespace-nowrap">Amount</th>
                  <th className="px-4 py-3 whitespace-nowrap">Total Bill</th>
                  <th className="px-4 py-3 whitespace-nowrap">Total Paid</th>
                  <th className="px-4 py-3 whitespace-nowrap">Pending</th>
                  <th className="px-4 py-3 whitespace-nowrap">Date</th>
                  <th className="px-4 py-3 whitespace-nowrap">Status</th>
                  <th className="px-4 py-3 whitespace-nowrap">Courier</th>
                  <th className="px-4 py-3 whitespace-nowrap">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {incomeList.map((entry, idx) => (
                  <tr
                    key={entry.id}
                    className={
                      (entry.referenceType && isUnread(entry.referenceType, entry.referenceId)) ||
                      isUnread("accountEntry", entry.id)
                        ? UNREAD_ROW_CLASS
                        : "hover:bg-gray-50"
                    }
                  >
                    {showSelection && (
                      <td
                        className="px-4 py-3"
                        title={!isMovable(entry) && !isBulkReviewable(entry) ? entry.personalMoveBlockedReason || undefined : undefined}
                      >
                        <input
                          type="checkbox"
                          aria-label="Select entry"
                          checked={!!entry.id && selectedIds.has(entry.id)}
                          disabled={!entry.id || (!isMovable(entry) && !isBulkReviewable(entry))}
                          onChange={() => entry.id && toggleSelected(entry.id)}
                          className="h-4 w-4 cursor-pointer rounded border-slate-300 accent-violet-600 disabled:cursor-not-allowed disabled:opacity-40"
                        />
                      </td>
                    )}
                    <td className="px-4 py-3 whitespace-nowrap text-gray-500">{idx + 1}</td>
                    <td className="px-4 py-3 font-medium text-gray-900 whitespace-nowrap">
                      {canOpenLedger && entry.hasDebitedAccount && entry.customerId ? (
                        <Link
                          to={`/customers/${entry.customerId}/ledger`}
                          className="text-[#3d6fe0] hover:underline"
                          title="Open Customer Account"
                        >
                          {entry.customerName}
                        </Link>
                      ) : (
                        entry.customerName
                      )}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <div className="text-gray-800 max-w-50 truncate" title={entry.productName || "—"}>
                        {entry.productName || "—"}
                      </div>
                      {/* Serial numbers are shown only in IncomeViewModal — a multi-unit sale's
                          list is too long for a table cell and would stretch the row. */}
                    </td>
                    <td className="px-4 py-3 font-semibold text-gray-900 whitespace-nowrap">{formatCurrency(entry.amount)}</td>
                    {/* Bill behind a Sale / Customer Ledger synced row (see income.controller.js#attachPaymentSummary);
                        manual entries have none, so they show "—". */}
                    {entry.paymentSummary ? (
                      <>
                        <td className="px-4 py-3 whitespace-nowrap text-gray-700">{formatCurrency(entry.paymentSummary.totalAmount)}</td>
                        <td className="px-4 py-3 whitespace-nowrap text-emerald-700 font-medium">{formatCurrency(entry.paymentSummary.paidAmount)}</td>
                        <td
                          className={`px-4 py-3 whitespace-nowrap font-semibold ${entry.paymentSummary.pendingAmount > 0 ? "text-red-600" : "text-gray-400"}`}
                        >
                          {formatCurrency(entry.paymentSummary.pendingAmount)}
                        </td>
                      </>
                    ) : (
                      <>
                        <td className="px-4 py-3 whitespace-nowrap text-gray-400">—</td>
                        <td className="px-4 py-3 whitespace-nowrap text-gray-400">—</td>
                        <td className="px-4 py-3 whitespace-nowrap text-gray-400">—</td>
                      </>
                    )}
                    <td className="px-4 py-3 whitespace-nowrap text-gray-500">{formatDisplayDate(entry.entryDate)}</td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <IncomeStatusBadge status={entry.status} />
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      {entry.courierStatus ? (
                        <span
                          className={`inline-flex items-center rounded-full px-2.5 py-1 text-xs font-semibold ${STATUS_BADGE_CLASS[entry.courierStatus]}`}
                        >
                          {STATUS_LABEL[entry.courierStatus]}
                        </span>
                      ) : (
                        <span className="text-gray-400">—</span>
                      )}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setViewEntry(entry)}
                          className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                          title="View"
                        >
                          <Eye className="h-4 w-4" />
                        </button>
                        {pagePermission.canUpdate && (
                          <button
                            type="button"
                            onClick={() => setEditEntry(entry)}
                            className="rounded-lg p-1.5 text-blue-600 hover:bg-blue-50"
                            title="Edit"
                          >
                            <Edit2 className="h-4 w-4" />
                          </button>
                        )}
                        {pagePermission.canDelete && (
                          <button
                            type="button"
                            onClick={() => entry.id && setDeleteId(entry.id)}
                            className="rounded-lg p-1.5 text-rose-600 hover:bg-rose-50"
                            title="Delete"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        )}
                        {canMoveToPersonal && entry.id && (
                          <MoveToPersonalButton
                            blockedReason={entry.personalMoveBlockedReason}
                            onClick={() => setMoveEntries([{ id: entry.id!, amount: entry.amount }])}
                          />
                        )}
                        {isAdmin && entry.status === "PENDING" && (
                          <button
                            type="button"
                            onClick={() => setApproveEntry(entry)}
                            className="rounded-lg p-1.5 text-emerald-600 hover:bg-emerald-50"
                            title="Approve"
                          >
                            <CheckCircle2 className="h-4 w-4" />
                          </button>
                        )}
                        {isAdmin && entry.status === "PENDING" && (
                          <button
                            type="button"
                            onClick={() => setRejectEntry(entry)}
                            className="rounded-lg p-1.5 text-rose-600 hover:bg-rose-50"
                            title="Reject"
                          >
                            <XCircle className="h-4 w-4" />
                          </button>
                        )}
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
              loadedCount={incomeList.length}
              total={incomeTotal}
              scrollRoot={scrollRoot}
              itemLabel="income records"
            />
          </div>
        )}
      </div>

      <div>
        <h2 className="mb-3 text-base font-bold text-slate-900">Daily Account Balance</h2>
        <div className="rounded-xl border border-gray-200 overflow-hidden">
          {isDailyLoading ? (
            <div className="flex h-32 items-center justify-center">
              <Loader2 className="h-6 w-6 animate-spin text-blue-500" />
            </div>
          ) : isDailyError ? (
            <div className="flex h-32 items-center justify-center text-sm text-red-500">Failed to load daily balances</div>
          ) : dailyList.length === 0 ? (
            <div className="flex h-32 items-center justify-center text-sm text-gray-500">No daily balance records yet.</div>
          ) : (
            <div ref={setDailyScrollRoot} className="max-h-[70vh] overflow-auto">
              <table className="min-w-full divide-y divide-gray-200 text-left text-sm">
                <thead className="sticky top-0 z-10 bg-gray-50 text-xs font-semibold uppercase tracking-wider text-gray-600">
                  <tr>
                    <th className="px-4 py-3 whitespace-nowrap">Sr No</th>
                    <th className="px-4 py-3 whitespace-nowrap">Date</th>
                    <th className="px-4 py-3 whitespace-nowrap">Opening Balance</th>
                    <th className="px-4 py-3 whitespace-nowrap">Total In</th>
                    <th className="px-4 py-3 whitespace-nowrap">Total Out</th>
                    <th className="px-4 py-3 whitespace-nowrap">Closing Balance</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {dailyList.map((row, idx) => (
                    <tr key={row.id} className="hover:bg-gray-50">
                      <td className="px-4 py-3 whitespace-nowrap text-gray-500">{idx + 1}</td>
                      <td className="px-4 py-3 whitespace-nowrap text-gray-700">{row.date}</td>
                      <td className="px-4 py-3 whitespace-nowrap text-gray-700">{formatCurrency(row.openingBalance)}</td>
                      <td className="px-4 py-3 whitespace-nowrap text-emerald-700 font-medium">{formatCurrency(row.totalIn)}</td>
                      <td className="px-4 py-3 whitespace-nowrap text-rose-700 font-medium">{formatCurrency(row.totalOut)}</td>
                      <td className="px-4 py-3 whitespace-nowrap font-semibold text-gray-900">
                        {formatCurrency(row.closingBalance)}
                        {(Number(row.personalIn) > 0 || Number(row.personalOut) > 0) && (
                          <div className="text-[11px] font-normal text-violet-600" title="Personal money that moved through the bank/cash that day (included in the closing balance)">
                            Personal: +{formatCurrency(row.personalIn)} / −{formatCurrency(row.personalOut)}
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <InfiniteScrollFooter
                hasNextPage={hasDailyNextPage}
                isFetching={isDailyFetching}
                isFetchingNextPage={isDailyFetchingNextPage}
                isError={isDailyFetchNextPageError}
                onLoadMore={() => fetchDailyNextPage({ cancelRefetch: false })}
                loadedCount={dailyList.length}
                total={dailyTotal}
                scrollRoot={dailyScrollRoot}
                itemLabel="days"
              />
            </div>
          )}
        </div>
      </div>

      {viewEntry && <IncomeViewModal entry={viewEntry} onClose={() => setViewEntry(null)} />}
      {moveEntries && (
        <MoveToPersonalModal
          entries={moveEntries}
          kindLabel="Income"
          onClose={() => setMoveEntries(null)}
          onMoved={() => setSelectedIds(new Set())}
        />
      )}
      {(showAddModal || editEntry) && (
        <IncomeFormModal
          entry={editEntry}
          onClose={() => {
            setShowAddModal(false);
            setEditEntry(null);
          }}
        />
      )}
      {deleteId !== null && (
        <div
          className="fixed inset-0 z-70 flex items-center justify-center p-4 bg-slate-950/50 backdrop-blur-sm"
          onClick={(e) => { if (e.target === e.currentTarget) setDeleteId(null); }}
        >
          <div className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-2xl border border-slate-200">
            <h3 className="text-sm font-bold text-slate-900 mb-2">Delete Income Record</h3>
            <p className="text-xs text-slate-500 mb-4">
              This will permanently delete this income record and adjust the daily balance accordingly. This action cannot be undone.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteId(null)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleteMutation.isPending}
                onClick={() => deleteId !== null && deleteMutation.mutate(deleteId)}
                className="rounded-lg bg-rose-600 px-4 py-2 text-xs font-bold text-white hover:bg-rose-700 disabled:opacity-50"
              >
                {deleteMutation.isPending ? "Deleting..." : "Delete"}
              </button>
            </div>
          </div>
        </div>
      )}

      {bulkAction && (
        <BulkStatusConfirmModal
          action={bulkAction.action}
          kindLabel="selling entry"
          pluralLabel="selling entries"
          count={bulkAction.ids.length}
          totalAmount={formatCurrency(bulkAction.total)}
          note={
            bulkAction.action === "approve"
              ? "Once approved, these amounts will be added to Total Income and Total In."
              : "Rejected entries are excluded from Total Income and Total In and cannot be reverted from this action."
          }
          isPending={bulkStatusMutation.isPending}
          onConfirm={() => bulkStatusMutation.mutate({ action: bulkAction.action, ids: bulkAction.ids })}
          onClose={() => setBulkAction(null)}
        />
      )}

      {approveEntry && (
        <div
          className="fixed inset-0 z-70 flex items-center justify-center p-4 bg-slate-950/50 backdrop-blur-sm"
          onClick={(e) => { if (e.target === e.currentTarget) setApproveEntry(null); }}
        >
          <div className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-2xl border border-slate-200">
            <h3 className="text-sm font-bold text-slate-900 mb-2">Approve Selling Entry?</h3>
            <p className="text-xs text-slate-500 mb-4">
              Are you sure you want to approve this selling entry for{" "}
              <span className="font-semibold text-slate-800">{formatCurrency(approveEntry.amount)}</span>? Once
              approved, this amount will be added to Total Income and Total In.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setApproveEntry(null)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={approveMutation.isPending}
                onClick={() => approveEntry.id && approveMutation.mutate(approveEntry.id)}
                className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                {approveMutation.isPending ? "Approving..." : "Approve"}
              </button>
            </div>
          </div>
        </div>
      )}

      {rejectEntry && (
        <div
          className="fixed inset-0 z-70 flex items-center justify-center p-4 bg-slate-950/50 backdrop-blur-sm"
          onClick={(e) => { if (e.target === e.currentTarget) setRejectEntry(null); }}
        >
          <div className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-2xl border border-slate-200">
            <h3 className="text-sm font-bold text-slate-900 mb-2">Reject Selling Entry?</h3>
            <p className="text-xs text-slate-500 mb-4">
              Are you sure you want to reject this selling entry for{" "}
              <span className="font-semibold text-slate-800">{formatCurrency(rejectEntry.amount)}</span>? Rejected
              entries are excluded from Total Income and Total In and cannot be reverted from this action.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRejectEntry(null)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={rejectMutation.isPending}
                onClick={() => rejectEntry.id && rejectMutation.mutate(rejectEntry.id)}
                className="rounded-lg bg-rose-600 px-4 py-2 text-xs font-bold text-white hover:bg-rose-700 disabled:opacity-50"
              >
                {rejectMutation.isPending ? "Rejecting..." : "Reject"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default Income;
