import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSelector } from "react-redux";
import toast from "react-hot-toast";
import { AlertTriangle, ArrowRight, Check, History, Package, Pencil, Phone, Trash2, User, X } from "lucide-react";
import type { RootState } from "@/store/store";
import complaintService, { type ComplaintActivity, type ComplaintData } from "@/services/complaint.service";
import {
  COMPLAINT_CATEGORY_META,
  COMPLAINT_STATUSES,
  COMPLAINT_STATUS_META,
  allowedComplaintTransitions,
  complaintRef,
  transitionLabel,
  type ComplaintStatus,
} from "@/shared/constants/complaint";
import { complaintStatusNoteSchema } from "@/validation/complaint.validation";
import { formatDateTime } from "@/shared/utils/date";
import { formatPhoneDisplay } from "@/shared/utils/phone";
import RichTextContent from "@/shared/components/richText/RichTextContent";
import { ComplaintCategoryIcon, ComplaintPriorityChip, ComplaintStatusBadge, UserAvatar } from "./ComplaintBadges";
import ComplaintLogs from "./ComplaintLogs";

interface ApiErrorLike {
  response?: { data?: { message?: string } };
  message?: string;
}

interface ComplaintDrawerProps {
  complaintId: number;
  canDelete: boolean;
  onEdit: (complaint: ComplaintData) => void;
  onClose: () => void;
}

const statusLabel = (s: string | null) => (s && s in COMPLAINT_STATUS_META ? COMPLAINT_STATUS_META[s as ComplaintStatus].label : s || "—");

const describeActivity = (a: ComplaintActivity) => {
  switch (a.action) {
    case "COMPLAINT_CREATED":
      return <>logged the complaint{a.newValue ? <> and allocated it to <b>{a.newValue}</b></> : null}</>;
    case "COMPLAINT_REASSIGNED":
      return (
        <>
          reallocated from <b>{a.oldValue || "—"}</b> to <b>{a.newValue || "—"}</b>
        </>
      );
    case "STATUS_CHANGED":
      return (
        <>
          moved <b>{statusLabel(a.oldValue)}</b> → <b>{statusLabel(a.newValue)}</b>
        </>
      );
    default:
      return <>updated the details</>;
  }
};

const activityDot = (a: ComplaintActivity) => {
  if (a.action === "STATUS_CHANGED" && a.newValue && a.newValue in COMPLAINT_STATUS_META) {
    return COMPLAINT_STATUS_META[a.newValue as ComplaintStatus].dot;
  }
  if (a.action === "COMPLAINT_REASSIGNED") return "bg-blue-400";
  if (a.action === "COMPLAINT_CREATED") return "bg-blue-500";
  return "bg-slate-400";
};

const InfoTile = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="rounded-2xl border border-slate-100 bg-slate-50/70 px-3.5 py-2.5">
    <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">{label}</p>
    <div className="mt-0.5 text-sm font-medium text-slate-800">{children}</div>
  </div>
);

const ComplaintDrawer = ({ complaintId, canDelete, onEdit, onClose }: ComplaintDrawerProps) => {
  const queryClient = useQueryClient();
  const { role, userId } = useSelector((state: RootState) => state.auth);
  const isAdmin = role === "Admin";
  const [pendingStatus, setPendingStatus] = useState<ComplaintStatus | null>(null);
  const [note, setNote] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);

  const { data, isLoading, isError, error } = useQuery({
    queryKey: ["complaint-detail", complaintId],
    queryFn: () => complaintService.getComplaintById(complaintId),
  });
  const complaint = data?.data?.data;

  const refreshAll = () => {
    queryClient.invalidateQueries({ queryKey: ["complaints"] });
    queryClient.invalidateQueries({ queryKey: ["complaint-stats"] });
    queryClient.invalidateQueries({ queryKey: ["complaint-detail"] });
  };

  const statusMutation = useMutation({
    mutationFn: ({ status, note: n }: { status: ComplaintStatus; note?: string }) => complaintService.updateComplaintStatus(complaintId, status, n),
    onSuccess: (res) => {
      toast.success(res.data?.message || "Status updated");
      setPendingStatus(null);
      setNote("");
      refreshAll();
    },
    onError: (err: ApiErrorLike) => toast.error(err.response?.data?.message || err.message || "Failed to update status"),
  });

  const deleteMutation = useMutation({
    mutationFn: () => complaintService.deleteComplaint(complaintId),
    onSuccess: (res) => {
      toast.success(res.data?.message || "Complaint deleted");
      refreshAll();
      onClose();
    },
    onError: (err: ApiErrorLike) => toast.error(err.response?.data?.message || err.message || "Failed to delete complaint"),
  });

  const submitStatus = () => {
    if (!pendingStatus) return;
    const parsed = complaintStatusNoteSchema.safeParse(note);
    if (!parsed.success) {
      toast.error(parsed.error.issues[0]?.message || "Invalid note");
      return;
    }
    statusMutation.mutate({ status: pendingStatus, note: note.trim() || undefined });
  };

  const transitions = complaint ? allowedComplaintTransitions(complaint, userId, isAdmin) : [];
  // Forward moves first (the "next step" button is the prominent one), reopen moves after.
  const currentIndex = complaint ? COMPLAINT_STATUSES.indexOf(complaint.status) : 0;
  const forward = transitions.filter((s) => COMPLAINT_STATUSES.indexOf(s) > currentIndex);
  const backward = transitions.filter((s) => COMPLAINT_STATUSES.indexOf(s) < currentIndex);
  // Admin can edit (and reallocate) any complaint, closed ones included; the creator until it is closed.
  const canEdit = !!complaint && (isAdmin || (complaint.createdBy === userId && complaint.status !== "CLOSED"));

  return (
    <div className="cmp-backdrop fixed inset-0 z-70 flex justify-end bg-slate-950/40 backdrop-blur-[2px]" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <aside className="cmp-drawer flex h-full w-full max-w-xl flex-col bg-white shadow-2xl">
        {isLoading ? (
          <div className="space-y-4 p-6">
            <div className="cmp-skeleton h-24 rounded-2xl" />
            <div className="cmp-skeleton h-12 rounded-2xl" />
            <div className="grid grid-cols-2 gap-3">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="cmp-skeleton h-16 rounded-2xl" />
              ))}
            </div>
            <div className="cmp-skeleton h-32 rounded-2xl" />
          </div>
        ) : isError || !complaint ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
            <AlertTriangle className="h-10 w-10 text-rose-500" />
            <p className="text-sm font-semibold text-rose-600">
              {(error as ApiErrorLike)?.response?.data?.message || (error as ApiErrorLike)?.message || "Failed to load complaint"}
            </p>
            <button type="button" onClick={onClose} className="rounded-full border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-600">
              Close
            </button>
          </div>
        ) : (
          <>
            {/* Header */}
            <div className="shrink-0 border-b border-slate-100 bg-white px-6 pb-5 pt-5">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  <ComplaintCategoryIcon category={complaint.category} size="lg" />
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-widest text-slate-400">{complaintRef(complaint.id)}</p>
                    <h3 className="text-lg font-bold leading-tight text-slate-900">{complaint.customerName}</h3>
                    <p className="text-xs text-slate-500">{COMPLAINT_CATEGORY_META[complaint.category].label}</p>
                  </div>
                </div>
                <div className="flex items-center gap-1">
                  {canEdit && (
                    <button type="button" onClick={() => onEdit(complaint)} className="rounded-lg p-2 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700" title="Edit">
                      <Pencil className="h-4 w-4" />
                    </button>
                  )}
                  {canDelete && (
                    <button type="button" onClick={() => setConfirmDelete(true)} className="rounded-lg p-2 text-slate-400 transition hover:bg-rose-50 hover:text-rose-600" title="Delete">
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                  <button type="button" onClick={onClose} className="rounded-lg p-2 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700" title="Close">
                    <X className="h-5 w-5" />
                  </button>
                </div>
              </div>

              {/* Progress stepper */}
              <div className="mt-5 flex items-center">
                {COMPLAINT_STATUSES.map((s, i) => {
                  const done = i <= currentIndex;
                  const Icon = COMPLAINT_STATUS_META[s].icon;
                  return (
                    <div key={s} className={`flex items-center ${i < COMPLAINT_STATUSES.length - 1 ? "flex-1" : ""}`}>
                      <div className="flex flex-col items-center gap-1">
                        <span
                          className={`flex h-8 w-8 items-center justify-center rounded-full transition-all duration-500 ${
                            done ? "bg-[#3d6fe0] text-white" : "bg-slate-100 text-slate-400"
                          } ${i === currentIndex ? "ring-4 ring-blue-100" : ""}`}
                        >
                          {done && i < currentIndex ? <Check className="h-4 w-4" /> : <Icon className="h-4 w-4" />}
                        </span>
                        <span className={`text-[10px] font-semibold ${done ? "text-slate-700" : "text-slate-400"}`}>{COMPLAINT_STATUS_META[s].label}</span>
                      </div>
                      {i < COMPLAINT_STATUSES.length - 1 && (
                        <div className="mx-1 mb-4 h-0.5 flex-1 overflow-hidden rounded-full bg-slate-200">
                          {i < currentIndex && <div className="cmp-grow h-full w-full bg-[#3d6fe0]" style={{ animationDelay: `${i * 120}ms` }} />}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
              {/* Action panel */}
              {transitions.length > 0 && (
                <div className="cmp-fade-up rounded-2xl border border-slate-200 bg-slate-50/60 p-4">
                  <p className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-400">Next step</p>
                  <div className="flex flex-wrap gap-2">
                    {forward.map((s) => (
                      <button
                        key={s}
                        type="button"
                        onClick={() => setPendingStatus(pendingStatus === s ? null : s)}
                        className={`inline-flex items-center gap-1.5 rounded-full bg-[#3d6fe0] px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-[#3162d2] active:scale-[0.97] ${pendingStatus === s ? "ring-4 ring-blue-200" : ""}`}
                      >
                        {transitionLabel(complaint.status, s)} <ArrowRight className="h-3.5 w-3.5" />
                      </button>
                    ))}
                    {backward.map((s) => (
                      <button
                        key={s}
                        type="button"
                        onClick={() => setPendingStatus(pendingStatus === s ? null : s)}
                        className={`inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-600 transition hover:bg-slate-50 ${
                          pendingStatus === s ? "ring-4 ring-slate-200" : ""
                        }`}
                      >
                        {transitionLabel(complaint.status, s)}
                      </button>
                    ))}
                  </div>

                  {pendingStatus && (
                    <div className="cmp-pop mt-3 space-y-2">
                      <textarea
                        value={note}
                        onChange={(e) => setNote(e.target.value)}
                        rows={2}
                        maxLength={1000}
                        placeholder={pendingStatus === "RESOLVED" ? "What was done to fix it? (optional)" : "Add a note (optional)"}
                        className="w-full resize-none rounded-2xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm focus:border-blue-400 focus:outline-none"
                      />
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setPendingStatus(null);
                            setNote("");
                          }}
                          className="rounded-full px-4 py-2 text-xs font-semibold text-slate-500 hover:bg-white"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={statusMutation.isPending}
                          onClick={submitStatus}
                          className="inline-flex items-center gap-1.5 rounded-full bg-slate-900 px-4 py-2 text-xs font-bold text-white transition hover:bg-slate-800 disabled:opacity-60"
                        >
                          {statusMutation.isPending && <span className="h-3 w-3 animate-spin rounded-full border-2 border-white border-t-transparent" />}
                          Confirm · {COMPLAINT_STATUS_META[pendingStatus].label}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {complaint.status === "RESOLVED" && !isAdmin && (
                <p className="cmp-fade-up rounded-2xl bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-700">
                  Resolved — waiting for Admin to close this complaint.
                </p>
              )}

              {/* Details */}
              <div className="cmp-fade-up grid grid-cols-2 gap-3" style={{ animationDelay: "60ms" }}>
                <InfoTile label="Status">
                  <ComplaintStatusBadge status={complaint.status} />
                </InfoTile>
                <InfoTile label="Priority">
                  <ComplaintPriorityChip priority={complaint.priority} />
                </InfoTile>
                <InfoTile label="Customer phone">
                  {complaint.customerPhone ? (
                    <a href={`tel:${complaint.customerPhone}`} className="inline-flex items-center gap-1.5 text-[#3d6fe0] hover:underline">
                      <Phone className="h-3.5 w-3.5" /> {formatPhoneDisplay(complaint.customerPhone)}
                    </a>
                  ) : (
                    "—"
                  )}
                </InfoTile>
                <InfoTile label="Product">
                  <span className="inline-flex items-center gap-1.5">
                    <Package className="h-3.5 w-3.5 text-slate-400" /> {complaint.productName || "—"}
                  </span>
                </InfoTile>
                <InfoTile label="Allocated to">
                  {complaint.assignees.length === 0 ? (
                    "—"
                  ) : (
                    <span className="flex flex-col gap-1">
                      {complaint.assignees.map((a) => (
                        <span key={a.id} className="inline-flex items-center gap-2">
                          <UserAvatar name={a.name} size="xs" /> {a.name}
                        </span>
                      ))}
                    </span>
                  )}
                </InfoTile>
                <InfoTile label="Logged by">
                  <span className="inline-flex items-center gap-2">
                    <UserAvatar name={complaint.creator?.name} size="xs" /> {complaint.creator?.name || "—"}
                  </span>
                </InfoTile>
                <InfoTile label="Logged on">{formatDateTime(complaint.createdAt) || "—"}</InfoTile>
                <InfoTile label={complaint.closedAt ? "Closed on" : complaint.resolvedAt ? "Resolved on" : "Started on"}>
                  {formatDateTime(complaint.closedAt || complaint.resolvedAt || complaint.startedAt) || "—"}
                </InfoTile>
              </div>

              <div className="cmp-fade-up rounded-2xl border border-slate-100 p-4" style={{ animationDelay: "120ms" }}>
                <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">Reason</p>
                {/* Clicking an image opens it full size in a new tab, so text in screenshots is readable. */}
                <div
                  onClick={(e) => {
                    const target = e.target as HTMLElement;
                    if (target instanceof HTMLImageElement && target.src) window.open(target.src, "_blank", "noopener,noreferrer");
                  }}
                >
                  <RichTextContent html={complaint.reasonHtml} text={complaint.reason} className="cmp-reason cmp-reason-view text-sm leading-relaxed text-slate-700" />
                </div>
                {complaint.resolutionNote && (
                  <div className="mt-3 rounded-xl bg-emerald-50 p-3">
                    <p className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-emerald-600">Resolution</p>
                    <p className="whitespace-pre-wrap text-sm text-emerald-800">{complaint.resolutionNote}</p>
                  </div>
                )}
                {complaint.customer && (
                  <p className="mt-3 inline-flex items-center gap-1.5 text-[11px] text-slate-400">
                    <User className="h-3 w-3" /> Linked to saved customer #{complaint.customer.id}
                    {complaint.customer.city ? ` · ${complaint.customer.city}` : ""}
                  </p>
                )}
              </div>

              <ComplaintLogs complaint={complaint} userId={userId} isAdmin={isAdmin} onChanged={refreshAll} />

              {/* Timeline */}
              <div className="cmp-fade-up" style={{ animationDelay: "180ms" }}>
                <p className="mb-3 inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-400">
                  <History className="h-3.5 w-3.5" /> Activity
                </p>
                <ol className="relative ml-3 space-y-4 border-l-2 border-slate-100">
                  {complaint.activity.map((a, i) => (
                    <li key={a.id} className="cmp-fade-up relative pl-5" style={{ animationDelay: `${220 + i * 60}ms` }}>
                      <span className={`absolute -left-[7px] top-1 h-3 w-3 rounded-full ring-4 ring-white ${activityDot(a)}`} />
                      <p className="text-sm text-slate-700">
                        <b className="text-slate-900">{a.actor?.name || "Someone"}</b> {describeActivity(a)}
                      </p>
                      {a.note && <p className="mt-1 rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-600">“{a.note}”</p>}
                      <p className="mt-0.5 text-[11px] text-slate-400">{formatDateTime(a.createdAt)}</p>
                    </li>
                  ))}
                </ol>
              </div>
            </div>

            {confirmDelete && (
              <div className="cmp-pop border-t border-rose-100 bg-rose-50 px-6 py-4">
                <p className="text-sm font-semibold text-rose-700">Delete {complaintRef(complaint.id)}? This cannot be undone.</p>
                <div className="mt-3 flex justify-end gap-2">
                  <button type="button" onClick={() => setConfirmDelete(false)} className="rounded-full bg-white px-4 py-2 text-xs font-semibold text-slate-600">
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={deleteMutation.isPending}
                    onClick={() => deleteMutation.mutate()}
                    className="rounded-full bg-rose-600 px-4 py-2 text-xs font-bold text-white hover:bg-rose-700 disabled:opacity-60"
                  >
                    {deleteMutation.isPending ? "Deleting…" : "Delete"}
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </aside>
    </div>
  );
};

export default ComplaintDrawer;
