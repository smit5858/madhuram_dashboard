import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { CheckCircle2, ClipboardList } from "lucide-react";
import complaintService, { type ComplaintDetail, type ComplaintLog } from "@/services/complaint.service";
import { COMPLAINT_LOG_TYPES, COMPLAINT_LOG_TYPE_META, type ComplaintLogType } from "@/shared/constants/complaint";
import { complaintLogSchema, complaintStatusNoteSchema } from "@/validation/complaint.validation";
import { formatDateTime } from "@/shared/utils/date";
import { UserAvatar } from "./ComplaintBadges";

interface ApiErrorLike {
  response?: { data?: { message?: string } };
  message?: string;
}

interface ComplaintLogsProps {
  complaint: ComplaintDetail;
  userId: number | null;
  isAdmin: boolean;
  /** Called after a log is added or an issue solved, to refresh the complaint queries. */
  onChanged: () => void;
}

const errorMessage = (err: ApiErrorLike, fallback: string) => err.response?.data?.message || err.message || fallback;

/**
 * Work log of a complaint: allocated employees (and the creator / Admin) record updates, notes, and
 * ISSUES — problems they can't fix themselves (e.g. the product isn't working) — which Admin then
 * marks solved. Mirrors backend complaint.controller.js#addComplaintLog / #resolveComplaintLog
 * (the real permission check; this only decides what to show).
 */
const ComplaintLogs = ({ complaint, userId, isAdmin, onChanged }: ComplaintLogsProps) => {
  const [type, setType] = useState<ComplaintLogType>("WORK_UPDATE");
  const [message, setMessage] = useState("");
  const [resolvingId, setResolvingId] = useState<number | null>(null);
  const [resolveNote, setResolveNote] = useState("");

  const isInvolved = isAdmin || complaint.createdBy === userId || (userId !== null && complaint.assigneeIds.includes(userId));
  const canAdd = isInvolved && (isAdmin || complaint.status !== "CLOSED");

  const addMutation = useMutation({
    mutationFn: () => complaintService.addComplaintLog(complaint.id, type, message.trim()),
    onSuccess: (res) => {
      toast.success(res.data?.message || "Log added");
      setMessage("");
      setType("WORK_UPDATE");
      onChanged();
    },
    onError: (err: ApiErrorLike) => toast.error(errorMessage(err, "Failed to add log")),
  });

  const resolveMutation = useMutation({
    mutationFn: (log: ComplaintLog) => complaintService.resolveComplaintLog(complaint.id, log.id, resolveNote.trim() || undefined),
    onSuccess: (res) => {
      toast.success(res.data?.message || "Issue marked solved");
      setResolvingId(null);
      setResolveNote("");
      onChanged();
    },
    onError: (err: ApiErrorLike) => toast.error(errorMessage(err, "Failed to mark issue solved")),
  });

  const submitLog = () => {
    const parsed = complaintLogSchema.safeParse({ type, message });
    if (!parsed.success) {
      toast.error(parsed.error.issues[0]?.message || "Invalid log");
      return;
    }
    addMutation.mutate();
  };

  const submitResolve = (log: ComplaintLog) => {
    const parsed = complaintStatusNoteSchema.safeParse(resolveNote);
    if (!parsed.success) {
      toast.error(parsed.error.issues[0]?.message || "Invalid note");
      return;
    }
    resolveMutation.mutate(log);
  };

  return (
    <div className="cmp-fade-up" style={{ animationDelay: "150ms" }}>
      <p className="mb-3 inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-400">
        <ClipboardList className="h-3.5 w-3.5" /> Work log
        {complaint.openIssueCount > 0 && (
          <span className="ml-1 rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-bold normal-case tracking-normal text-rose-700">
            {complaint.openIssueCount} open issue{complaint.openIssueCount === 1 ? "" : "s"}
          </span>
        )}
      </p>

      {canAdd && (
        <div className="mb-4 rounded-2xl border border-slate-200 bg-slate-50/60 p-3">
          <div className="flex flex-wrap gap-1.5">
            {COMPLAINT_LOG_TYPES.map((t) => {
              const meta = COMPLAINT_LOG_TYPE_META[t];
              const Icon = meta.icon;
              const active = type === t;
              return (
                <button
                  key={t}
                  type="button"
                  onClick={() => setType(t)}
                  className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[11px] font-semibold transition ${
                    active ? meta.chip : "bg-white text-slate-500 ring-1 ring-slate-200 hover:text-slate-800"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" /> {meta.label}
                </button>
              );
            })}
          </div>
          <p className={`mt-2 text-[11px] ${type === "ISSUE" ? "font-medium text-rose-600" : "text-slate-500"}`}>{COMPLAINT_LOG_TYPE_META[type].hint}</p>
          <textarea
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            rows={2}
            maxLength={2000}
            placeholder={type === "ISSUE" ? "Describe the problem, e.g. product not powering on after reinstall" : "What did you do / find?"}
            className="mt-2 w-full resize-none rounded-2xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm focus:border-blue-400 focus:outline-none"
          />
          <div className="mt-2 flex justify-end">
            <button
              type="button"
              disabled={addMutation.isPending || !message.trim()}
              onClick={submitLog}
              className={`inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-bold text-white transition disabled:opacity-60 ${
                type === "ISSUE" ? "bg-rose-600 hover:bg-rose-700" : "bg-slate-900 hover:bg-slate-800"
              }`}
            >
              {addMutation.isPending && <span className="h-3 w-3 animate-spin rounded-full border-2 border-white border-t-transparent" />}
              {type === "ISSUE" ? "Report Issue to Admin" : "Add Log"}
            </button>
          </div>
        </div>
      )}

      {complaint.logs.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-slate-200 px-4 py-5 text-center text-xs text-slate-400">No work logged yet.</p>
      ) : (
        <ul className="space-y-2.5">
          {complaint.logs.map((log) => {
            const meta = COMPLAINT_LOG_TYPE_META[log.type];
            const Icon = meta.icon;
            const isOpenIssue = log.type === "ISSUE" && !log.resolvedAt;
            return (
              <li
                key={log.id}
                className={`rounded-2xl border p-3 ${isOpenIssue ? "border-rose-200 bg-rose-50/40" : "border-slate-100 bg-white"}`}
              >
                <div className="flex items-start gap-2.5">
                  <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${meta.tint}`}>
                    <Icon className="h-3.5 w-3.5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${meta.chip}`}>{meta.label}</span>
                      {log.type === "ISSUE" &&
                        (log.resolvedAt ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700">
                            <CheckCircle2 className="h-3 w-3" /> Solved
                          </span>
                        ) : (
                          <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-700">Waiting for Admin</span>
                        ))}
                    </div>
                    <p className="mt-1 whitespace-pre-wrap text-sm text-slate-700">{log.message}</p>
                    <p className="mt-1 inline-flex items-center gap-1.5 text-[11px] text-slate-400">
                      <UserAvatar name={log.author?.name} size="xs" /> {log.author?.name || "Someone"} · {formatDateTime(log.createdAt)}
                    </p>

                    {log.resolvedAt && (
                      <div className="mt-2 rounded-xl bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
                        <b>{log.resolver?.name || "Admin"}</b> marked solved · {formatDateTime(log.resolvedAt)}
                        {log.resolutionNote && <p className="mt-0.5 whitespace-pre-wrap">{log.resolutionNote}</p>}
                      </div>
                    )}

                    {isOpenIssue && isAdmin && (
                      resolvingId === log.id ? (
                        <div className="cmp-pop mt-2 space-y-2">
                          <textarea
                            value={resolveNote}
                            onChange={(e) => setResolveNote(e.target.value)}
                            rows={2}
                            maxLength={1000}
                            placeholder="How was it solved? (optional)"
                            className="w-full resize-none rounded-2xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm focus:border-blue-400 focus:outline-none"
                          />
                          <div className="flex justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setResolvingId(null);
                                setResolveNote("");
                              }}
                              className="rounded-full px-4 py-2 text-xs font-semibold text-slate-500 hover:bg-white"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              disabled={resolveMutation.isPending}
                              onClick={() => submitResolve(log)}
                              className="inline-flex items-center gap-1.5 rounded-full bg-emerald-600 px-4 py-2 text-xs font-bold text-white transition hover:bg-emerald-700 disabled:opacity-60"
                            >
                              {resolveMutation.isPending && <span className="h-3 w-3 animate-spin rounded-full border-2 border-white border-t-transparent" />}
                              Confirm · Solved
                            </button>
                          </div>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setResolvingId(log.id);
                            setResolveNote("");
                          }}
                          className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-white px-3 py-1.5 text-[11px] font-semibold text-emerald-700 transition hover:bg-emerald-50"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" /> Mark Solved
                        </button>
                      )
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
};

export default ComplaintLogs;
