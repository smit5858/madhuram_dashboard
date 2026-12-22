import React, { useEffect, useMemo, useRef, useState } from "react";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useSelector } from "react-redux";
import { useSearchParams } from "react-router-dom";
import toast from "react-hot-toast";
import { Field, Form, Formik, useFormikContext, type FormikProps } from "formik";
import { AlertTriangle, CheckCircle2, Edit2, Eye, Plus, Receipt, RotateCcw, Search as SearchIcon, Trash2, XCircle } from "lucide-react";
import type { RootState } from "@/store/store";
import expenseService, { type ExpenseEntryData, type ExpenseFilters } from "@/services/expense.service";
import { expenseFilterSchema, type ExpenseFilterValues } from "@/validation/expense.validation";
import { useDebounce } from "@/hook/useDebounce";
import { formatDisplayDate, getTodayISODate } from "@/shared/utils/date";
import { FEED_BATCH_SIZE } from "@/shared/constants/pagination";
import { flattenUniqueById, getNextPageParam } from "@/shared/utils/pagination";
import InfiniteScrollFooter from "@/shared/components/InfiniteScrollFooter";
import ExpenseStatusBadge from "./components/ExpenseStatusBadge";
import ExpenseViewModal from "./components/ExpenseViewModal";
import ExpenseFormModal from "./components/ExpenseFormModal";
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
  setAppliedFilters: React.Dispatch<React.SetStateAction<ExpenseFilters>>;
}) => {
  const { values } = useFormikContext<ExpenseFilterValues>();
  const debouncedSearch = useDebounce(values.search, 400);

  useEffect(() => {
    setAppliedFilters((prev) => ({ ...prev, search: debouncedSearch || undefined, page: 1 }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedSearch]);

  useEffect(() => {
    setAppliedFilters((prev) => ({
      ...prev,
      status: (values.status || undefined) as ExpenseFilters["status"],
      startDate: values.startDate || undefined,
      endDate: values.endDate || undefined,
      page: 1,
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [values.status, values.startDate, values.endDate]);

  return null;
};

const Expense = () => {
  const queryClient = useQueryClient();
  const isUnread = useUnreadHighlight();
  const { permissions, role } = useSelector((state: RootState) => state.auth);
  const isAdmin = role === "Admin";
  // Lets the Accounts dashboard's "Total Expense" KPI land here pre-filtered (e.g. ?status=APPROVED).
  const [searchParams] = useSearchParams();
  const initialStatus = (searchParams.get("status") || "") as ExpenseFilters["status"];

  const pagePermission = useMemo(() => {
    const fallback = { canRead: false, canCreate: false, canUpdate: false, canDelete: false, viewAllRecords: false };
    if (!permissions) return fallback;
    return (
      permissions.find(
        (p) => p.routePath.toLowerCase() === "/account/expense" || p.routeName.toLowerCase() === "expense"
      ) ?? fallback
    );
  }, [permissions]);

  const canViewAll = isAdmin || pagePermission.viewAllRecords;

  // No date range by default; the "Today" button narrows the list to today's records.
  const [appliedFilters, setAppliedFilters] = useState<ExpenseFilters>({
    ...(initialStatus ? { status: initialStatus } : {}),
  });
  const filterFormRef = useRef<FormikProps<ExpenseFilterValues>>(null);

  const [viewEntry, setViewEntry] = useState<ExpenseEntryData | null>(null);
  const [editEntry, setEditEntry] = useState<ExpenseEntryData | null>(null);

  // Deep link from Bank Statement (?openExpenseId=<id>): opens that expense's view modal.
  const [openExpenseId] = useState(() => Number(searchParams.get("openExpenseId")) || null);
  useEffect(() => {
    if (!openExpenseId || !pagePermission.canRead) return;
    expenseService
      .getExpenseById(openExpenseId)
      .then((res) => {
        if (res.data?.data) setViewEntry(res.data.data);
      })
      .catch(() => toast.error("Could not open the linked expense"));
  }, [openExpenseId, pagePermission.canRead]);
  const [showAddModal, setShowAddModal] = useState(false);
  const [deleteEntry, setDeleteEntry] = useState<ExpenseEntryData | null>(null);
  const [approveEntry, setApproveEntry] = useState<ExpenseEntryData | null>(null);
  const [rejectEntry, setRejectEntry] = useState<ExpenseEntryData | null>(null);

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

  // Infinite feed: the first batch loads up front and the next one loads when the list is
  // scrolled to the bottom (see InfiniteScrollFooter). Filters are part of the key, so any change
  // restarts the feed from the first batch.
  const [scrollRoot, setScrollRoot] = useState<HTMLDivElement | null>(null);
  const {
    data: expenseResponse,
    isLoading,
    isFetching,
    isFetchingNextPage,
    isFetchNextPageError,
    hasNextPage,
    fetchNextPage,
    isError,
    error,
  } = useInfiniteQuery({
    queryKey: ["expense", "infinite", appliedFilters],
    queryFn: ({ pageParam, signal }) =>
      expenseService.getExpenseEntries({ ...appliedFilters, page: pageParam, limit: FEED_BATCH_SIZE }, { signal }),
    initialPageParam: 1,
    getNextPageParam: (lastPage) => getNextPageParam(lastPage, FEED_BATCH_SIZE),
    enabled: pagePermission.canRead,
  });

  const expenseList = useMemo(() => flattenUniqueById(expenseResponse?.pages), [expenseResponse]);
  const expenseTotal = expenseResponse?.pages.at(-1)?.data?.meta?.total ?? 0;
  // A row is selectable to move it to Personal, or (Admin) to bulk approve/reject it while PENDING.
  const showSelection = canMoveToPersonal || isAdmin;
  const isMovable = (e: ExpenseEntryData) => canMoveToPersonal && !e.personalMoveBlockedReason;
  const isBulkReviewable = (e: ExpenseEntryData) => isAdmin && e.status === "PENDING";
  const selectableExpenses = expenseList.filter((e) => e.id && (isMovable(e) || isBulkReviewable(e)));
  const allSelectableSelected = selectableExpenses.length > 0 && selectableExpenses.every((e) => selectedIds.has(e.id!));
  const selectedEntries = expenseList.filter((e) => e.id && selectedIds.has(e.id));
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
    setSelectedIds(allSelectableSelected ? new Set() : new Set(selectableExpenses.map((e) => e.id!)));
  // If a later batch fails, the loaded rows stay and the footer offers a retry.
  const initialLoadError = isError && !expenseResponse;

  const deleteMutation = useMutation({
    mutationFn: (id: number) => expenseService.deleteExpenseEntry(id),
    onSuccess: (res) => {
      toast.success(res.data?.message || "Expense deleted successfully");
      queryClient.invalidateQueries({ queryKey: ["expense"] });
      queryClient.invalidateQueries({ queryKey: ["expense-totals"] });
      queryClient.invalidateQueries({ queryKey: ["daily-balances"] });
      setDeleteEntry(null);
    },
    onError: (err: ApiErrorLike) => {
      toast.error(err.response?.data?.message || err.message || "Failed to delete expense");
    },
  });

  const approveMutation = useMutation({
    mutationFn: (id: number) => expenseService.approveExpenseEntry(id),
    onSuccess: (res) => {
      toast.success(res.data?.message || "Expense approved successfully");
      queryClient.invalidateQueries({ queryKey: ["expense"] });
      queryClient.invalidateQueries({ queryKey: ["expense-totals"] });
      queryClient.invalidateQueries({ queryKey: ["daily-balances"] });
      setApproveEntry(null);
    },
    onError: (err: ApiErrorLike) => {
      toast.error(err.response?.data?.message || err.message || "Failed to approve expense");
    },
  });

  const rejectMutation = useMutation({
    mutationFn: (id: number) => expenseService.rejectExpenseEntry(id),
    onSuccess: (res) => {
      toast.success(res.data?.message || "Expense rejected successfully");
      queryClient.invalidateQueries({ queryKey: ["expense"] });
      queryClient.invalidateQueries({ queryKey: ["expense-totals"] });
      queryClient.invalidateQueries({ queryKey: ["daily-balances"] });
      setRejectEntry(null);
    },
    onError: (err: ApiErrorLike) => {
      toast.error(err.response?.data?.message || err.message || "Failed to reject expense");
    },
  });

  // Snapshot of the pending rows at click time, so a realtime refetch mid-run cannot change it.
  const [bulkAction, setBulkAction] = useState<{ action: "approve" | "reject"; ids: number[]; total: number } | null>(null);
  const openBulkAction = (action: "approve" | "reject") =>
    setBulkAction({ action, ids: selectedPending.map((e) => e.id!), total: selectedPendingTotal });
  const bulkStatusMutation = useMutation({
    mutationFn: ({ action, ids }: { action: "approve" | "reject"; ids: number[] }) =>
      runBulkStatusAction(ids, action === "approve" ? expenseService.approveExpenseEntry : expenseService.rejectExpenseEntry),
    onSuccess: ({ succeeded, failed }, { action }) => {
      const verb = action === "approve" ? "approved" : "rejected";
      if (succeeded.length) toast.success(`${succeeded.length} expense${succeeded.length === 1 ? "" : "s"} ${verb}`);
      if (failed.length) toast.error(`${failed.length} could not be ${verb}: ${failed[0].message}`);
      queryClient.invalidateQueries({ queryKey: ["expense"] });
      queryClient.invalidateQueries({ queryKey: ["expense-totals"] });
      queryClient.invalidateQueries({ queryKey: ["daily-balances"] });
      // Keep only the failed rows selected so they can be retried.
      setSelectedIds(new Set(failed.map((f) => f.id)));
      setBulkAction(null);
    },
  });

  const hasActiveFilters = Boolean(
    appliedFilters.search || appliedFilters.status || appliedFilters.startDate || appliedFilters.endDate
  );
  const today = getTodayISODate();
  const isTodayActive = appliedFilters.startDate === today && appliedFilters.endDate === today;

  const handleToday = () => {
    filterFormRef.current?.setFieldValue("startDate", today);
    filterFormRef.current?.setFieldValue("endDate", today);
  };

  const handleReset = () => {
    // Clears everything, including a status that came from a dashboard link, so the form is
    // reset to no dates and no status (not back to its initial values).
    filterFormRef.current?.resetForm({ values: { search: "", status: "", startDate: "", endDate: "" } });
    setAppliedFilters({});
  };

  if (!pagePermission.canRead) {
    return (
      <div className="p-6 bg-white rounded-xl shadow-md">
        <div className="flex h-48 items-center justify-center text-sm text-gray-500">
          You do not have permission to view expenses.
        </div>
      </div>
    );
  }

  return (
    <div className="p-6 bg-white rounded-xl shadow-md flex flex-col gap-6">

      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <Formik
          innerRef={filterFormRef}
          initialValues={{ search: "", status: initialStatus, startDate: "", endDate: "" } as ExpenseFilterValues}
          validate={(values) => {
            const result = expenseFilterSchema.safeParse(values);
            return result.success ? {} : { search: result.error.issues[0]?.message };
          }}
          onSubmit={() => {}}
        >
          <Form className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
            <FilterSync setAppliedFilters={setAppliedFilters} />

            <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
              <div className="relative flex-1 min-w-64 max-w-xs">
                <SearchIcon className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <Field
                  name="search"
                  type="text"
                  placeholder="Search name, mobile, product..."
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
                className={`inline-flex items-center gap-1.5 rounded-full border px-4 py-2.5 text-xs font-semibold ${
                  hasActiveFilters
                    ? "border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100"
                    : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                }`}
              >
                <RotateCcw className="h-3.5 w-3.5" /> Reset
              </button>
            </div>

            <div className="flex flex-col-reverse items-stretch gap-3 sm:flex-row sm:items-center">
              <ExportDropdown
                filePrefix="expense"
                onExport={(format) => expenseService.exportExpenses(format, appliedFilters)}
              />
              {pagePermission.canCreate && (
                <button
                  type="button"
                  onClick={() => setShowAddModal(true)}
                  className="inline-flex items-center justify-center gap-1.5 rounded-full bg-[#3d6fe0] px-5 py-2.5 text-sm font-semibold text-white shadow-md shadow-blue-500/10 hover:bg-[#3162d2] active:scale-[0.98]"
                >
                  <Plus className="h-4 w-4" /> Add Expense
                </button>
              )}
            </div>
          </Form>
        </Formik>
      </div>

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
            <AlertTriangle className="h-8 w-8" />
            <p className="text-sm font-semibold">
              {(error as ApiErrorLike)?.response?.data?.message || (error as ApiErrorLike)?.message || "Failed to load expenses"}
            </p>
          </div>
        ) : expenseList.length === 0 ? (
          <div className="flex h-48 flex-col items-center justify-center text-slate-400 gap-2">
            <Receipt className="h-10 w-10 text-slate-300" />
            <p className="text-sm font-medium text-gray-500">No expense records found.</p>
          </div>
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
                        disabled={selectableExpenses.length === 0}
                        onChange={toggleAllSelectable}
                        className="h-4 w-4 cursor-pointer rounded border-slate-300 accent-violet-600"
                      />
                    </th>
                  )}
                  <th className="px-4 py-3 whitespace-nowrap">Sr No</th>
                  <th className="px-4 py-3 whitespace-nowrap">Name</th>
                  <th className="px-4 py-3 whitespace-nowrap">Product</th>
                  {canViewAll && <th className="px-4 py-3 whitespace-nowrap">Created By</th>}
                  <th className="px-4 py-3 whitespace-nowrap">Amount</th>
                  <th className="px-4 py-3 whitespace-nowrap">Date</th>
                  <th className="px-4 py-3 whitespace-nowrap">Status</th>
                  <th className="px-4 py-3 whitespace-nowrap">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {expenseList.map((entry, idx) => (
                  <tr key={entry.id} className={isUnread("accountEntry", entry.id) ? UNREAD_ROW_CLASS : "hover:bg-gray-50"}>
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
                    <td className="px-4 py-3 font-medium text-gray-900 whitespace-nowrap">{entry.name}</td>
                    <td className="px-4 py-3 text-gray-800 whitespace-nowrap">{entry.product || "—"}</td>
                    {canViewAll && (
                      <td className="px-4 py-3 text-gray-800 whitespace-nowrap">{entry.creator?.name || "—"}</td>
                    )}
                    <td className="px-4 py-3 font-semibold text-gray-900 whitespace-nowrap">{formatCurrency(entry.amount)}</td>
                    <td className="px-4 py-3 whitespace-nowrap text-gray-500">{formatDisplayDate(entry.createdAt)}</td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <ExpenseStatusBadge status={entry.status} />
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
                        {isAdmin && (
                          <button
                            type="button"
                            onClick={() => setEditEntry(entry)}
                            className="rounded-lg p-1.5 text-blue-600 hover:bg-blue-50"
                            title="Edit"
                          >
                            <Edit2 className="h-4 w-4" />
                          </button>
                        )}
                        {isAdmin && (
                          <button
                            type="button"
                            onClick={() => setDeleteEntry(entry)}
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
              loadedCount={expenseList.length}
              total={expenseTotal}
              scrollRoot={scrollRoot}
              itemLabel="expenses"
            />
          </div>
        )}
      </div>

      {viewEntry && <ExpenseViewModal entry={viewEntry} onClose={() => setViewEntry(null)} />}
      {moveEntries && (
        <MoveToPersonalModal
          entries={moveEntries}
          kindLabel="Expense"
          onClose={() => setMoveEntries(null)}
          onMoved={() => setSelectedIds(new Set())}
        />
      )}
      {(showAddModal || editEntry) && (
        <ExpenseFormModal
          entry={editEntry}
          onClose={() => {
            setShowAddModal(false);
            setEditEntry(null);
          }}
        />
      )}

      {deleteEntry && (
        <div
          className="fixed inset-0 z-70 flex items-center justify-center p-4 bg-slate-950/50 backdrop-blur-sm"
          onClick={(e) => { if (e.target === e.currentTarget) setDeleteEntry(null); }}
        >
          <div className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-2xl border border-slate-200">
            <h3 className="text-sm font-bold text-slate-900 mb-2">Delete Expense</h3>
            <p className="text-xs text-slate-500 mb-4">
              Are you sure you want to delete this expense? This action cannot be undone.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteEntry(null)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleteMutation.isPending}
                onClick={() => deleteEntry.id && deleteMutation.mutate(deleteEntry.id)}
                className="rounded-lg bg-rose-600 px-4 py-2 text-xs font-bold text-white hover:bg-rose-700 disabled:opacity-50"
              >
                {deleteMutation.isPending ? "Deleting..." : "Delete"}
              </button>
            </div>
          </div>
        </div>
      )}

      {approveEntry && (
        <div
          className="fixed inset-0 z-70 flex items-center justify-center p-4 bg-slate-950/50 backdrop-blur-sm"
          onClick={(e) => { if (e.target === e.currentTarget) setApproveEntry(null); }}
        >
          <div className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-2xl border border-slate-200">
            <h3 className="text-sm font-bold text-slate-900 mb-2">Approve Expense</h3>
            <p className="text-xs text-slate-500 mb-1">
              Are you sure you want to approve this expense of{" "}
              <span className="font-semibold text-slate-800">{formatCurrency(approveEntry.amount)}</span>?
            </p>
            <p className="text-xs text-slate-500 mb-4">
              Once approved, it will be included in the Total Out Balance and cannot be reverted from this action.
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

      {bulkAction && (
        <BulkStatusConfirmModal
          action={bulkAction.action}
          kindLabel="expense"
          count={bulkAction.ids.length}
          totalAmount={formatCurrency(bulkAction.total)}
          note={
            bulkAction.action === "approve"
              ? "Once approved, they will be included in the Total Out Balance and cannot be reverted from this action."
              : "Rejected expenses are excluded from the Total Out balance and cannot be reverted from this action."
          }
          isPending={bulkStatusMutation.isPending}
          onConfirm={() => bulkStatusMutation.mutate({ action: bulkAction.action, ids: bulkAction.ids })}
          onClose={() => setBulkAction(null)}
        />
      )}

      {rejectEntry && (
        <div
          className="fixed inset-0 z-70 flex items-center justify-center p-4 bg-slate-950/50 backdrop-blur-sm"
          onClick={(e) => { if (e.target === e.currentTarget) setRejectEntry(null); }}
        >
          <div className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-2xl border border-slate-200">
            <h3 className="text-sm font-bold text-slate-900 mb-2">Reject Expense</h3>
            <p className="text-xs text-slate-500 mb-1">
              Are you sure you want to reject this expense of{" "}
              <span className="font-semibold text-slate-800">{formatCurrency(rejectEntry.amount)}</span>?
            </p>
            <p className="text-xs text-slate-500 mb-4">
              Rejected expenses are excluded from the Total Out balance and cannot be reverted from this action.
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

export default Expense;
