import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient, keepPreviousData } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import toast from "react-hot-toast";
import { AlertTriangle, Edit2, Eye, FolderOpen, Paperclip, Plus, Search, Trash2 } from "lucide-react";
import afterServiceService, { type AfterServiceData, type AfterServiceFilters } from "@/services/afterService.service";
import { useDebounce } from "@/hook/useDebounce";
import { formatDateTime } from "@/shared/utils/date";
import { afterServiceDetailPath, afterServiceEditPath, Routing } from "@/routes/routing";
import ConfirmActionModal from "./components/ConfirmActionModal";
import AfterServiceShareButton from "./components/AfterServiceShareButton";
import { useAfterServicePermission } from "./useAfterServicePermission";

interface ApiErrorLike {
  response?: { data?: { message?: string } };
  message?: string;
}

const PAGE_SIZE = 10;

const AfterServices = () => {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const permission = useAfterServicePermission();

  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [deleteEntry, setDeleteEntry] = useState<AfterServiceData | null>(null);
  const debouncedSearch = useDebounce(search, 400);

  // A new search goes back to page 1 (adjusted during render rather than in an effect).
  const [prevSearch, setPrevSearch] = useState(debouncedSearch);
  if (debouncedSearch !== prevSearch) {
    setPrevSearch(debouncedSearch);
    setPage(1);
  }

  const filters = useMemo<AfterServiceFilters>(() => ({ page, limit: PAGE_SIZE, search: debouncedSearch.trim() || undefined }), [page, debouncedSearch]);

  const { data: response, isLoading, isError } = useQuery({
    queryKey: ["after-services", filters],
    queryFn: ({ signal }) => afterServiceService.getAfterServices(filters, { signal }),
    enabled: permission.canRead,
    placeholderData: keepPreviousData,
  });
  const rows = response?.data?.data || [];
  const meta = response?.data?.meta || { page: 1, limit: PAGE_SIZE, total: 0, totalPages: 1 };

  const deleteMutation = useMutation({
    mutationFn: (id: number) => afterServiceService.deleteAfterService(id),
    onSuccess: (res) => {
      toast.success(res.data?.message || "Message deleted");
      queryClient.invalidateQueries({ queryKey: ["after-services"] });
      setDeleteEntry(null);
    },
    onError: (err: ApiErrorLike) => toast.error(err.response?.data?.message || err.message || "Failed to delete"),
  });

  if (!permission.canRead) {
    return (
      <div className="p-6 bg-white rounded-xl shadow-md">
        <div className="flex h-48 items-center justify-center text-sm text-gray-500">You do not have permission to view after services.</div>
      </div>
    );
  }

  return (
    <div className="p-6 bg-white rounded-xl shadow-md flex flex-col gap-6">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h1 className="text-lg font-bold text-slate-900">After Services</h1>
          <p className="text-xs text-slate-500">Saved messages with photos/files. Press Share, choose WhatsApp, pick the customer.</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search title..."
              className="w-56 rounded-full border border-slate-200 bg-slate-50 py-2 pl-8 pr-3 text-xs text-slate-900 focus:border-[#3d6fe0] focus:bg-white focus:outline-none"
            />
          </div>
          {permission.canCreate && (
            <button
              type="button"
              onClick={() => navigate(Routing.AfterServiceNew)}
              className="inline-flex items-center gap-1.5 rounded-full bg-[#3d6fe0] px-5 py-2.5 text-sm font-semibold text-white shadow-md shadow-blue-500/10 hover:bg-[#3162d2] active:scale-[0.98]"
            >
              <Plus className="h-4 w-4" /> New Message
            </button>
          )}
        </div>
      </div>

      <div className="rounded-xl border border-gray-200 overflow-hidden">
        {isLoading ? (
          <div className="flex h-48 items-center justify-center">
            <div className="h-8 w-8 animate-spin rounded-full border-4 border-blue-500 border-t-transparent"></div>
          </div>
        ) : isError ? (
          <div className="flex h-48 flex-col items-center justify-center text-red-500 gap-1 text-center px-4">
            <AlertTriangle className="h-8 w-8" />
            <p className="text-sm font-semibold">Failed to load messages</p>
          </div>
        ) : rows.length === 0 ? (
          <div className="flex h-48 flex-col items-center justify-center text-slate-400 gap-2">
            <FolderOpen className="h-10 w-10 text-slate-300" />
            <p className="text-sm font-medium text-gray-500">No messages yet.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200 text-left text-sm">
              <thead className="bg-gray-50 text-xs font-semibold uppercase tracking-wider text-gray-600">
                <tr>
                  <th className="px-4 py-3 whitespace-nowrap">Title</th>
                  <th className="px-4 py-3 whitespace-nowrap">Message</th>
                  <th className="px-4 py-3 whitespace-nowrap">Files</th>
                  <th className="px-4 py-3 whitespace-nowrap">Created</th>
                  <th className="px-4 py-3 whitespace-nowrap">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {rows.map((row) => (
                  <tr key={row.id} className="hover:bg-gray-50">
                    <td className="px-4 py-3 font-medium text-gray-900 max-w-56">
                      <button type="button" onClick={() => navigate(afterServiceDetailPath(row.id))} className="text-left hover:text-[#3d6fe0] line-clamp-2">
                        {row.title}
                      </button>
                    </td>
                    <td className="px-4 py-3 text-gray-500 max-w-sm">
                      <span className="line-clamp-2">{row.description || "—"}</span>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-gray-600">
                      <span className="inline-flex items-center gap-1">
                        <Paperclip className="h-3.5 w-3.5 text-slate-400" /> {row.fileCount}
                      </span>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-gray-500">{formatDateTime(row.createdAt) || "—"}</td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <div className="flex items-center gap-2">
                        <AfterServiceShareButton entry={row} size="sm" />
                        <button
                          type="button"
                          onClick={() => navigate(afterServiceDetailPath(row.id))}
                          className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                          title="View"
                        >
                          <Eye className="h-4 w-4" />
                        </button>
                        {permission.canUpdate && (
                          <button type="button" onClick={() => navigate(afterServiceEditPath(row.id))} className="rounded-lg p-1.5 text-blue-600 hover:bg-blue-50" title="Edit">
                            <Edit2 className="h-4 w-4" />
                          </button>
                        )}
                        {permission.canDelete && (
                          <button type="button" onClick={() => setDeleteEntry(row)} className="rounded-lg p-1.5 text-rose-600 hover:bg-rose-50" title="Delete">
                            <Trash2 className="h-4 w-4" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {!isLoading && !isError && meta.total > 0 && (
          <div className="flex flex-col gap-2 border-t border-gray-100 px-4 py-3 text-xs text-slate-500 sm:flex-row sm:items-center sm:justify-between">
            <span>
              Page {meta.page} of {meta.totalPages} · {meta.total} total entries
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={meta.page <= 1}
                onClick={() => setPage(Math.max(1, meta.page - 1))}
                className="rounded-lg border border-slate-200 px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
              >
                Previous
              </button>
              <button
                type="button"
                disabled={meta.page >= meta.totalPages}
                onClick={() => setPage(Math.min(meta.totalPages, meta.page + 1))}
                className="rounded-lg border border-slate-200 px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>
        )}
      </div>

      {deleteEntry && (
        <ConfirmActionModal
          title="Delete Message"
          message={
            <>
              Delete <span className="font-semibold text-slate-700">{deleteEntry.title}</span> and its files?
            </>
          }
          confirmLabel="Delete"
          pendingLabel="Deleting..."
          isSubmitting={deleteMutation.isPending}
          onConfirm={() => deleteMutation.mutate(deleteEntry.id)}
          onClose={() => setDeleteEntry(null)}
        />
      )}
    </div>
  );
};

export default AfterServices;
