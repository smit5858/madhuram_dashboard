import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSelector } from "react-redux";
import { useSearchParams } from "react-router-dom";
import toast from "react-hot-toast";
import {
  AlertTriangle,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Flame,
  Headset,
  Package,
  Pencil,
  Plus,
  RotateCcw,
  Search as SearchIcon,
  Sparkles,
  TriangleAlert,
  UserRoundCheck,
  type LucideIcon,
} from "lucide-react";
import type { RootState } from "@/store/store";
import complaintService, { type ComplaintData, type ComplaintFilters, type ComplaintView } from "@/services/complaint.service";
import {
  COMPLAINT_CATEGORIES,
  COMPLAINT_CATEGORY_META,
  COMPLAINT_PRIORITIES,
  COMPLAINT_PRIORITY_META,
  COMPLAINT_STATUSES,
  COMPLAINT_STATUS_META,
  allowedComplaintTransitions,
  complaintRef,
  transitionLabel,
  type ComplaintCategory,
  type ComplaintPriority,
  type ComplaintStatus,
} from "@/shared/constants/complaint";
import { useDebounce } from "@/hook/useDebounce";
import useUnreadHighlight from "@/hook/useUnreadHighlight";
import { formatDisplayDate } from "@/shared/utils/date";
import { ComplaintCategoryIcon, ComplaintPriorityChip, ComplaintStatusBadge, UserAvatar } from "./components/ComplaintBadges";
import ComplaintFormModal from "./components/ComplaintFormModal";
import ComplaintDrawer from "./components/ComplaintDrawer";
import "./complaints.css";

interface ApiErrorLike {
  response?: { data?: { message?: string } };
  message?: string;
}

const PAGE_SIZE = 12;

const selectClass =
  "rounded-full border border-slate-200 bg-white px-3.5 py-2.5 text-xs font-medium text-slate-700 shadow-sm transition focus:border-blue-400 focus:outline-none cursor-pointer hover:border-slate-300";

/** Animates a number from its previous value to `value`. */
const useCountUp = (value: number, duration = 700) => {
  const [display, setDisplay] = useState(0);
  useEffect(() => {
    let frame = 0;
    const start = performance.now();
    const from = display;
    const step = (now: number) => {
      const progress = Math.min((now - start) / duration, 1);
      const eased = 1 - Math.pow(1 - progress, 3);
      setDisplay(Math.round(from + (value - from) * eased));
      if (progress < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- animate only when the target changes
  }, [value, duration]);
  return display;
};

const timeAgo = (value: string) => {
  const diff = Math.max(0, Date.now() - new Date(value).getTime());
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return formatDisplayDate(value);
};

interface KpiCardProps {
  label: string;
  value: number;
  icon: LucideIcon;
  tint: string;
  active: boolean;
  delay: number;
  onClick: () => void;
  hint?: string;
}

const KpiCard = ({ label, value, icon: Icon, tint, active, delay, onClick, hint }: KpiCardProps) => {
  const display = useCountUp(value);
  return (
    <button
      type="button"
      onClick={onClick}
      style={{ animationDelay: `${delay}ms` }}
      className={`cmp-fade-up cmp-card rounded-2xl border bg-white p-4 text-left ${active ? "border-[#3d6fe0] ring-2 ring-blue-100" : "border-slate-200"}`}
    >
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-medium text-slate-500">{label}</p>
        <span className={`flex h-8 w-8 items-center justify-center rounded-lg ${tint}`}>
          <Icon className="h-4 w-4" />
        </span>
      </div>
      <p className="mt-1 text-2xl font-bold tabular-nums text-slate-900">{display}</p>
      <p className="mt-0.5 h-4 truncate text-[11px] text-slate-400">{hint ?? ""}</p>
    </button>
  );
};

const VIEW_TABS: { value: ComplaintView; label: string }[] = [
  { value: "all", label: "All" },
  { value: "assigned", label: "Allocated to me" },
  { value: "created", label: "Logged by me" },
];

const Complaints = () => {
  const queryClient = useQueryClient();
  const isUnread = useUnreadHighlight();
  const [searchParams, setSearchParams] = useSearchParams();
  const { permissions, role, userId } = useSelector((state: RootState) => state.auth);
  const isAdmin = role === "Admin";

  const pagePermission = useMemo(() => {
    const fallback = { canRead: false, canCreate: false, canUpdate: false, canDelete: false, viewAllRecords: false };
    if (isAdmin) return { canRead: true, canCreate: true, canUpdate: true, canDelete: true, viewAllRecords: true };
    if (!permissions) return fallback;
    return permissions.find((p) => p.routePath.toLowerCase() === "/complaints") ?? fallback;
  }, [permissions, isAdmin]);
  const canViewAll = isAdmin || pagePermission.viewAllRecords;

  const [view, setView] = useState<ComplaintView>("all");
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebounce(search, 400);
  const [status, setStatus] = useState<ComplaintFilters["status"] | "">("");
  const [category, setCategory] = useState<ComplaintCategory | "">("");
  const [priority, setPriority] = useState<ComplaintPriority | "">("");
  const [assignedTo, setAssignedTo] = useState("");
  // Only complaints with an ISSUE work log Admin hasn't solved yet.
  const [onlyOpenIssues, setOnlyOpenIssues] = useState(false);
  const [page, setPage] = useState(1);

  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<ComplaintData | null>(null);
  // Deep link from a notification / elsewhere: /complaints?openComplaintId=12
  const [openId, setOpenId] = useState<number | null>(() => {
    const raw = Number(searchParams.get("openComplaintId"));
    return Number.isInteger(raw) && raw > 0 ? raw : null;
  });

  const closeDrawer = () => {
    setOpenId(null);
    if (searchParams.has("openComplaintId")) {
      const next = new URLSearchParams(searchParams);
      next.delete("openComplaintId");
      setSearchParams(next, { replace: true });
    }
  };

  const filters = useMemo<ComplaintFilters>(
    () => ({
      view: view === "all" ? undefined : view,
      search: debouncedSearch.trim() || undefined,
      status: status || undefined,
      category: category || undefined,
      priority: priority || undefined,
      assignedTo: assignedTo || undefined,
      hasOpenIssue: onlyOpenIssues || undefined,
      page,
      limit: PAGE_SIZE,
    }),
    [view, debouncedSearch, status, category, priority, assignedTo, onlyOpenIssues, page]
  );

  // Any filter change goes back to page 1.
  const [prevFilterKey, setPrevFilterKey] = useState("");
  const filterKey = JSON.stringify({ ...filters, page: undefined });
  if (filterKey !== prevFilterKey) {
    setPrevFilterKey(filterKey);
    if (page !== 1) setPage(1);
  }

  const { data: statsResp } = useQuery({
    queryKey: ["complaint-stats"],
    queryFn: ({ signal }) => complaintService.getComplaintStats({ signal }),
    enabled: pagePermission.canRead,
  });
  const stats = statsResp?.data?.data;

  const { data: usersResp } = useQuery({
    queryKey: ["complaint-assignees"],
    queryFn: () => complaintService.getAssignableUsers(),
    enabled: canViewAll,
  });

  const { data: listResp, isLoading, isFetching, isError, error } = useQuery({
    queryKey: ["complaints", filters],
    queryFn: ({ signal }) => complaintService.getComplaints(filters, { signal }),
    enabled: pagePermission.canRead,
    placeholderData: (prev) => prev,
  });
  const complaints = listResp?.data?.data ?? [];
  const meta = listResp?.data?.meta ?? { page: 1, limit: PAGE_SIZE, total: 0, totalPages: 1 };

  const quickMutation = useMutation({
    mutationFn: ({ id, status: next }: { id: number; status: ComplaintStatus }) => complaintService.updateComplaintStatus(id, next),
    onSuccess: (res) => {
      toast.success(res.data?.message || "Status updated");
      queryClient.invalidateQueries({ queryKey: ["complaints"] });
      queryClient.invalidateQueries({ queryKey: ["complaint-stats"] });
      queryClient.invalidateQueries({ queryKey: ["complaint-detail"] });
    },
    onError: (err: ApiErrorLike) => toast.error(err.response?.data?.message || err.message || "Failed to update status"),
  });

  const hasFilters = Boolean(search || status || category || priority || assignedTo || onlyOpenIssues || view !== "all");
  const resetFilters = () => {
    setView("all");
    setSearch("");
    setStatus("");
    setCategory("");
    setPriority("");
    setAssignedTo("");
    setOnlyOpenIssues(false);
  };

  if (!pagePermission.canRead) {
    return (
      <div className="rounded-xl bg-white p-6 shadow-md">
        <div className="flex h-48 items-center justify-center text-sm text-gray-500">You do not have permission to view complaints.</div>
      </div>
    );
  }

  const needAttention = (stats?.open ?? 0) + (stats?.inProgress ?? 0);
  const kpis: { key: ComplaintFilters["status"] | "MINE" | "URGENT"; label: string; value: number; icon: LucideIcon; tint: string; hint?: string }[] = [
    { key: "OPEN", label: "Open", value: stats?.open ?? 0, icon: COMPLAINT_STATUS_META.OPEN.icon, tint: COMPLAINT_STATUS_META.OPEN.tint },
    {
      key: "IN_PROGRESS",
      label: "In Progress",
      value: stats?.inProgress ?? 0,
      icon: COMPLAINT_STATUS_META.IN_PROGRESS.icon,
      tint: COMPLAINT_STATUS_META.IN_PROGRESS.tint,
    },
    {
      key: "RESOLVED",
      label: "Resolved",
      value: stats?.resolved ?? 0,
      icon: COMPLAINT_STATUS_META.RESOLVED.icon,
      tint: COMPLAINT_STATUS_META.RESOLVED.tint,
      hint: "Awaiting Admin close",
    },
    { key: "CLOSED", label: "Closed", value: stats?.closed ?? 0, icon: COMPLAINT_STATUS_META.CLOSED.icon, tint: COMPLAINT_STATUS_META.CLOSED.tint },
    { key: "MINE", label: "My Queue", value: stats?.assignedToMe ?? 0, icon: UserRoundCheck, tint: "bg-slate-100 text-slate-600", hint: "Allocated to me" },
    { key: "URGENT", label: "Urgent", value: stats?.urgent ?? 0, icon: Flame, tint: "bg-rose-50 text-rose-600", hint: "Still open" },
  ];

  const onKpiClick = (key: (typeof kpis)[number]["key"]) => {
    if (key === "MINE") {
      setView((v) => (v === "assigned" ? "all" : "assigned"));
      setStatus((s) => (s === "ACTIVE" ? "" : "ACTIVE"));
      return;
    }
    if (key === "URGENT") {
      setPriority((p) => (p === "URGENT" ? "" : "URGENT"));
      setStatus((s) => (s === "ACTIVE" ? "" : "ACTIVE"));
      return;
    }
    setStatus((s) => (s === key ? "" : key));
  };

  const isKpiActive = (key: (typeof kpis)[number]["key"]) => {
    if (key === "MINE") return view === "assigned" && status === "ACTIVE";
    if (key === "URGENT") return priority === "URGENT" && status === "ACTIVE";
    return status === key;
  };

  return (
    <div className="flex flex-col gap-6">
      {/* Header */}
      <div className="cmp-fade-up flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-4">
          <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-blue-50 text-[#3d6fe0] ring-1 ring-blue-100">
            <Headset className="h-5 w-5" />
          </span>
          <div>
            <h1 className="text-lg font-bold text-slate-900">Complaints</h1>
            <p className="text-xs text-slate-500">
              {needAttention > 0 ? (
                <>
                  <b className="text-slate-800">{needAttention}</b> complaint{needAttention === 1 ? "" : "s"} need attention
                  {stats?.assignedToMe ? (
                    <>
                      {" "}
                      · <b className="text-slate-800">{stats.assignedToMe}</b> in your queue
                    </>
                  ) : null}
                </>
              ) : (
                <span className="inline-flex items-center gap-1">
                  <Sparkles className="h-3.5 w-3.5 text-emerald-500" /> All clear — nothing pending right now
                </span>
              )}
            </p>
          </div>
        </div>
        {pagePermission.canCreate && (
          <button
            type="button"
            onClick={() => {
              setEditing(null);
              setShowForm(true);
            }}
            className="inline-flex items-center justify-center gap-1.5 rounded-full bg-[#3d6fe0] px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-[#3162d2] active:scale-[0.98]"
          >
            <Plus className="h-4 w-4" /> New Complaint
          </button>
        )}
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
        {kpis.map((k, i) => (
          <KpiCard
            key={k.key}
            label={k.label}
            value={k.value}
            icon={k.icon}
            tint={k.tint}
            hint={k.hint}
            delay={80 + i * 60}
            active={isKpiActive(k.key)}
            onClick={() => onKpiClick(k.key)}
          />
        ))}
      </div>

      {/* Toolbar */}
      <div className="cmp-fade-up flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm" style={{ animationDelay: "300ms" }}>
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="relative inline-flex rounded-full bg-slate-100 p-1">
            {VIEW_TABS.map((tab) => (
              <button
                key={tab.value}
                type="button"
                onClick={() => setView(tab.value)}
                className={`relative z-10 rounded-full px-4 py-2 text-xs font-semibold transition-colors duration-300 ${
                  view === tab.value ? "text-slate-900" : "text-slate-500 hover:text-slate-800"
                }`}
              >
                {view === tab.value && <span className="cmp-pop absolute inset-0 -z-10 rounded-full bg-white shadow-sm ring-1 ring-slate-200" />}
                {tab.label}
              </button>
            ))}
          </div>

          <div className="relative w-full lg:max-w-xs">
            <SearchIcon className="pointer-events-none absolute left-3.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search customer, phone, reason, CMP-…"
              className="w-full rounded-full border border-slate-200 bg-slate-50 py-2.5 pl-10 pr-3 text-xs text-slate-700 transition focus:border-blue-400 focus:bg-white focus:outline-none"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select value={status} onChange={(e) => setStatus(e.target.value as ComplaintFilters["status"] | "")} className={selectClass}>
            <option value="">All Status</option>
            <option value="ACTIVE">Active (Open + In Progress)</option>
            {COMPLAINT_STATUSES.map((s) => (
              <option key={s} value={s}>
                {COMPLAINT_STATUS_META[s].label}
              </option>
            ))}
          </select>
          <select value={category} onChange={(e) => setCategory(e.target.value as ComplaintCategory | "")} className={selectClass}>
            <option value="">All Categories</option>
            {COMPLAINT_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {COMPLAINT_CATEGORY_META[c].label}
              </option>
            ))}
          </select>
          <select value={priority} onChange={(e) => setPriority(e.target.value as ComplaintPriority | "")} className={selectClass}>
            <option value="">All Priorities</option>
            {COMPLAINT_PRIORITIES.map((p) => (
              <option key={p} value={p}>
                {COMPLAINT_PRIORITY_META[p].label}
              </option>
            ))}
          </select>
          {canViewAll && (
            <select value={assignedTo} onChange={(e) => setAssignedTo(e.target.value)} className={selectClass}>
              <option value="">All Employees</option>
              {(usersResp?.data?.data ?? []).map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={() => setOnlyOpenIssues((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-full border px-4 py-2.5 text-xs font-semibold transition ${
              onlyOpenIssues ? "border-rose-300 bg-rose-50 text-rose-700" : "border-slate-200 bg-white text-slate-600 hover:border-slate-300"
            }`}
          >
            <TriangleAlert className="h-3.5 w-3.5" /> Open issues
            {(stats?.openIssues ?? 0) > 0 && (
              <span className="rounded-full bg-rose-600 px-1.5 py-0.5 text-[10px] font-bold leading-none text-white">{stats?.openIssues}</span>
            )}
          </button>
          <button
            type="button"
            onClick={resetFilters}
            disabled={!hasFilters}
            className={`inline-flex items-center gap-1.5 rounded-full border px-4 py-2.5 text-xs font-semibold transition ${
              hasFilters ? "border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100" : "border-slate-200 bg-white text-slate-400"
            }`}
          >
            <RotateCcw className="h-3.5 w-3.5" /> Clear
          </button>
          {isFetching && !isLoading && <span className="ml-auto h-4 w-4 animate-spin rounded-full border-2 border-blue-500 border-t-transparent" />}
        </div>
      </div>

      {/* List */}
      {isLoading ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 2xl:grid-cols-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="rounded-2xl border border-slate-200 bg-white p-5">
              <div className="flex items-center gap-3">
                <div className="cmp-skeleton h-10 w-10 rounded-xl" />
                <div className="flex-1 space-y-2">
                  <div className="cmp-skeleton h-3 w-1/3 rounded" />
                  <div className="cmp-skeleton h-4 w-2/3 rounded" />
                </div>
              </div>
              <div className="cmp-skeleton mt-4 h-10 rounded-xl" />
              <div className="cmp-skeleton mt-4 h-8 rounded-xl" />
            </div>
          ))}
        </div>
      ) : isError ? (
        <div className="flex h-56 flex-col items-center justify-center gap-2 rounded-2xl border border-rose-100 bg-white text-center text-rose-500">
          <AlertTriangle className="h-9 w-9" />
          <p className="text-sm font-semibold">
            {(error as ApiErrorLike)?.response?.data?.message || (error as ApiErrorLike)?.message || "Failed to load complaints"}
          </p>
        </div>
      ) : complaints.length === 0 ? (
        <div className="cmp-fade-up flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-slate-300 bg-white py-16 text-center">
          <span className="flex h-16 w-16 items-center justify-center rounded-2xl bg-slate-100 text-slate-400">
            <Headset className="h-8 w-8" />
          </span>
          <p className="text-base font-bold text-slate-800">{hasFilters ? "No complaints match these filters" : "No complaints yet"}</p>
          <p className="max-w-sm text-xs text-slate-500">
            {hasFilters ? "Try clearing a filter or searching for something else." : "Log a customer complaint and allocate it to the right person — they'll be notified instantly."}
          </p>
          {hasFilters ? (
            <button type="button" onClick={resetFilters} className="rounded-full border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50">
              Clear filters
            </button>
          ) : (
            pagePermission.canCreate && (
              <button
                type="button"
                onClick={() => setShowForm(true)}
                className="inline-flex items-center gap-1.5 rounded-full bg-[#3d6fe0] px-5 py-2.5 text-xs font-semibold text-white shadow-sm hover:bg-[#3162d2]"
              >
                <Plus className="h-3.5 w-3.5" /> New Complaint
              </button>
            )
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 2xl:grid-cols-3">
          {complaints.map((c, i) => {
            const unread = isUnread("complaint", c.id);
            const transitions = allowedComplaintTransitions(c, userId, isAdmin);
            const currentIndex = COMPLAINT_STATUSES.indexOf(c.status);
            const nextStep = transitions.find((s) => COMPLAINT_STATUSES.indexOf(s) > currentIndex);
            const isActiveUrgent = c.priority === "URGENT" && (c.status === "OPEN" || c.status === "IN_PROGRESS");
            const quickPending = quickMutation.isPending && quickMutation.variables?.id === c.id;
            // Mirrors the drawer: Admin edits any complaint (closed too), the creator until it is closed.
            const canEditCard = isAdmin || (c.createdBy === userId && c.status !== "CLOSED" && pagePermission.canUpdate);
            return (
              <article
                key={c.id}
                onClick={() => setOpenId(c.id)}
                style={{ animationDelay: `${Math.min(i, 11) * 45}ms` }}
                className={`cmp-fade-up cmp-card group relative cursor-pointer overflow-hidden rounded-2xl border bg-white p-5 ${
                  unread ? "border-blue-300 ring-4 ring-blue-100" : "border-slate-200"
                } ${c.status === "CLOSED" ? "opacity-75 hover:opacity-100" : ""}`}
              >
                <span className={`absolute inset-y-0 left-0 w-1 ${COMPLAINT_PRIORITY_META[c.priority].accent}`} />

                <div className="flex items-start gap-3">
                  <span className={isActiveUrgent ? "rounded-xl ring-2 ring-rose-200" : ""}>
                    <ComplaintCategoryIcon category={c.category} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] font-bold tracking-wider text-slate-400">{complaintRef(c.id)}</span>
                      {unread && <span className="cmp-pop rounded-full bg-[#3d6fe0] px-1.5 py-0.5 text-[9px] font-bold uppercase text-white">New</span>}
                    </div>
                    <h3 className="truncate text-base font-bold text-slate-900 transition-colors group-hover:text-[#3d6fe0]">{c.customerName}</h3>
                    <p className="text-[11px] text-slate-400">{COMPLAINT_CATEGORY_META[c.category].label}</p>
                  </div>
                  <div className="flex items-center gap-1">
                    {canEditCard && (
                      <button
                        type="button"
                        title="Edit / reallocate"
                        onClick={(e) => {
                          e.stopPropagation();
                          setEditing(c);
                          setShowForm(true);
                        }}
                        className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-[#3d6fe0]"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <ComplaintStatusBadge status={c.status} />
                  </div>
                </div>

                <p className="mt-3 line-clamp-2 min-h-10 text-sm leading-relaxed text-slate-600">{c.reason}</p>

                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <ComplaintPriorityChip priority={c.priority} />
                  {c.openIssueCount > 0 && (
                    <span className="inline-flex items-center gap-1 rounded-md bg-rose-50 px-2 py-0.5 text-[10px] font-semibold text-rose-700 ring-1 ring-rose-200/70">
                      <TriangleAlert className="h-3 w-3" /> {c.openIssueCount} open issue{c.openIssueCount === 1 ? "" : "s"}
                    </span>
                  )}
                  {c.productName && (
                    <span className="inline-flex max-w-[60%] items-center gap-1 truncate rounded-md bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600">
                      <Package className="h-3 w-3 shrink-0" /> <span className="truncate">{c.productName}</span>
                    </span>
                  )}
                </div>

                <div className="mt-4 flex items-center justify-between gap-3 border-t border-slate-100 pt-3">
                  <div className="flex min-w-0 items-center gap-2">
                    <div className="flex -space-x-2">
                      <UserAvatar name={c.creator?.name} size="sm" />
                      {c.assignees.slice(0, 2).map((a) => (
                        <UserAvatar key={a.id} name={a.name} size="sm" />
                      ))}
                      {c.assignees.length > 2 && (
                        <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-slate-100 text-[10px] font-semibold text-slate-600 ring-2 ring-white">
                          +{c.assignees.length - 2}
                        </span>
                      )}
                    </div>
                    <p className="min-w-0 truncate text-[11px] text-slate-500">
                      <span className="font-semibold text-slate-700">{c.creator?.name || "—"}</span>
                      <ArrowRight className="mx-1 inline h-3 w-3 text-slate-400" />
                      <span className="font-semibold text-slate-700" title={c.assignees.map((a) => a.name).join(", ")}>
                        {c.assignees.length === 0 ? "—" : c.assignees.length === 1 ? c.assignees[0].name : `${c.assignees[0].name} +${c.assignees.length - 1}`}
                      </span>
                      <span className="block text-[10px] text-slate-400">{timeAgo(c.createdAt)}</span>
                    </p>
                  </div>
                  {nextStep && (
                    <button
                      type="button"
                      disabled={quickPending}
                      onClick={(e) => {
                        e.stopPropagation();
                        quickMutation.mutate({ id: c.id, status: nextStep });
                      }}
                      className={`inline-flex shrink-0 items-center gap-1 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-[11px] font-semibold text-slate-700 transition hover:border-[#3d6fe0] hover:bg-blue-50 hover:text-[#3d6fe0] active:scale-95 disabled:opacity-60`}
                    >
                      {quickPending ? <span className="h-3 w-3 animate-spin rounded-full border-2 border-current border-t-transparent" /> : null}
                      {transitionLabel(c.status, nextStep)}
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {!isLoading && !isError && complaints.length > 0 && (
        <div className="flex items-center justify-between rounded-2xl border border-slate-200 bg-white px-4 py-3 text-xs text-slate-500">
          <span>
            Page <b className="text-slate-700">{meta.page}</b> of {meta.totalPages} · {meta.total} complaint{meta.total === 1 ? "" : "s"}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={meta.page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="inline-flex items-center gap-1 rounded-full border border-slate-200 px-3 py-1.5 font-semibold transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ChevronLeft className="h-3.5 w-3.5" /> Prev
            </button>
            <button
              type="button"
              disabled={meta.page >= meta.totalPages}
              onClick={() => setPage((p) => Math.min(meta.totalPages, p + 1))}
              className="inline-flex items-center gap-1 rounded-full border border-slate-200 px-3 py-1.5 font-semibold transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
            >
              Next <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {openId !== null && (
        <ComplaintDrawer
          complaintId={openId}
          canDelete={isAdmin}
          onEdit={(c) => {
            setEditing(c);
            setShowForm(true);
          }}
          onClose={closeDrawer}
        />
      )}
      {showForm && (
        <ComplaintFormModal
          complaint={editing}
          onClose={() => {
            setShowForm(false);
            setEditing(null);
          }}
        />
      )}
    </div>
  );
};

export default Complaints;
