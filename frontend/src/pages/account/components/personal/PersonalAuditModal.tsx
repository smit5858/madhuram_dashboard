import { useMemo, useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { History, X } from "lucide-react";
import personalService, { type PersonalAuditAction } from "@/services/personal.service";
import { FEED_BATCH_SIZE } from "@/shared/constants/pagination";
import { flattenUniqueById, getNextPageParam } from "@/shared/utils/pagination";
import { formatDateTime } from "@/shared/utils/date";
import InfiniteScrollFooter from "@/shared/components/InfiniteScrollFooter";

const ACTION_META: Record<PersonalAuditAction, { label: string; className: string }> = {
  MOVED_TO_PERSONAL: { label: "Moved to Personal", className: "bg-violet-50 text-violet-700" },
  MOVED_TO_BUSINESS: { label: "Moved back to Business", className: "bg-blue-50 text-blue-700" },
  PASSWORD_SET: { label: "Password set", className: "bg-emerald-50 text-emerald-700" },
  PASSWORD_CHANGED: { label: "Password changed", className: "bg-emerald-50 text-emerald-700" },
  PASSWORD_RESET: { label: "Password reset", className: "bg-amber-50 text-amber-700" },
  UNLOCK_FAILED: { label: "Failed unlock", className: "bg-rose-50 text-rose-700" },
};

/** Admin-only Personal audit log (no amounts or party details are stored in it). */
const PersonalAuditModal = ({ onClose }: { onClose: () => void }) => {
  const [scrollRoot, setScrollRoot] = useState<HTMLDivElement | null>(null);
  const { data, isLoading, isError, isFetching, isFetchingNextPage, isFetchNextPageError, hasNextPage, fetchNextPage } = useInfiniteQuery({
    queryKey: ["personal-audit"],
    queryFn: ({ pageParam }) => personalService.getAudit(pageParam, FEED_BATCH_SIZE),
    initialPageParam: 1,
    getNextPageParam: (lastPage) => getNextPageParam(lastPage, FEED_BATCH_SIZE),
  });
  const rows = useMemo(() => flattenUniqueById(data?.pages), [data]);
  const total = data?.pages.at(-1)?.data?.meta?.total ?? 0;

  return (
    <div
      className="fixed inset-0 z-70 flex items-center justify-center p-4 bg-slate-950/50 backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[85vh] w-full max-w-3xl flex-col rounded-2xl bg-white shadow-2xl border border-slate-200">
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
          <h3 className="inline-flex items-center gap-2 text-sm font-bold text-slate-900">
            <History className="h-4 w-4 text-violet-600" /> Personal audit log
          </h3>
          <button type="button" onClick={onClose} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100" title="Close">
            <X className="h-5 w-5" />
          </button>
        </div>
        {isLoading ? (
          <div className="flex h-40 items-center justify-center">
            <div className="h-7 w-7 animate-spin rounded-full border-4 border-violet-500 border-t-transparent" />
          </div>
        ) : isError && !data ? (
          <div className="flex h-40 items-center justify-center text-sm text-rose-600">Failed to load the audit log</div>
        ) : rows.length === 0 ? (
          <div className="flex h-40 items-center justify-center text-sm text-slate-500">No activity yet.</div>
        ) : (
          <div ref={setScrollRoot} className="overflow-auto">
            <table className="min-w-full divide-y divide-gray-200 text-left text-sm">
              <thead className="sticky top-0 bg-gray-50 text-xs font-semibold uppercase tracking-wider text-gray-600">
                <tr>
                  <th className="px-4 py-3 whitespace-nowrap">When</th>
                  <th className="px-4 py-3 whitespace-nowrap">User</th>
                  <th className="px-4 py-3 whitespace-nowrap">Action</th>
                  <th className="px-4 py-3 whitespace-nowrap">Entry</th>
                  <th className="px-4 py-3">Detail</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className="px-4 py-2.5 whitespace-nowrap text-gray-600">{formatDateTime(r.createdAt)}</td>
                    <td className="px-4 py-2.5 whitespace-nowrap text-gray-800">{r.user?.name || `#${r.userId}`}</td>
                    <td className="px-4 py-2.5 whitespace-nowrap">
                      <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${ACTION_META[r.action]?.className ?? ""}`}>
                        {ACTION_META[r.action]?.label ?? r.action}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap text-gray-600">
                      {r.entryId ? `${r.entryType === "EXPENSE" ? "Expense" : "Income"} #${r.entryId}` : "—"}
                    </td>
                    <td className="px-4 py-2.5 text-xs text-gray-500">
                      {r.detail || ""}
                      {r.ipAddress && <span className="block text-[10px] text-gray-400">IP {r.ipAddress}</span>}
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
              onLoadMore={() => fetchNextPage({ cancelRefetch: false })}
              loadedCount={rows.length}
              total={total}
              scrollRoot={scrollRoot}
              itemLabel="events"
            />
          </div>
        )}
      </div>
    </div>
  );
};

export default PersonalAuditModal;
