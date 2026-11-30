import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "react-router-dom";
import toast from "react-hot-toast";
import { AlertTriangle, ArrowLeft, Download, Edit2, Eye, Loader2, Trash2 } from "lucide-react";
import afterServiceService, { type AfterServiceFileData } from "@/services/afterService.service";
import { formatDateTime } from "@/shared/utils/date";
import { downloadBlob, getBlobErrorMessage } from "@/shared/utils/fileShare";
import { formatFileSize } from "@/shared/constants/afterServiceFiles";
import { isShareSheetFile } from "@/shared/utils/afterServiceShare";
import { afterServiceEditPath, Routing } from "@/routes/routing";
import FileTypeIcon from "./components/FileTypeIcon";
import ConfirmActionModal from "./components/ConfirmActionModal";
import AfterServiceShareButton from "./components/AfterServiceShareButton";
import { useAfterServicePermission } from "./useAfterServicePermission";

interface ApiErrorLike {
  response?: { data?: { message?: string } };
  message?: string;
}

const AfterServiceDetail = () => {
  const { id: idParam } = useParams();
  const id = Number(idParam);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const permission = useAfterServicePermission();
  const [busyFileId, setBusyFileId] = useState<number | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const { data: res, isLoading, isError } = useQuery({
    queryKey: ["after-service", id],
    queryFn: () => afterServiceService.getAfterServiceById(id),
    enabled: permission.canRead && Number.isInteger(id) && id > 0,
  });
  const entry = res?.data?.data;

  const deleteMutation = useMutation({
    mutationFn: () => afterServiceService.deleteAfterService(id),
    onSuccess: (r) => {
      toast.success(r.data?.message || "Message deleted");
      queryClient.invalidateQueries({ queryKey: ["after-services"] });
      navigate(Routing.AfterServices);
    },
    onError: (err: ApiErrorLike) => toast.error(err.response?.data?.message || err.message || "Failed to delete"),
  });

  // Files come from the authenticated endpoint, so they're fetched as blobs rather than linked.
  const openFile = async (file: AfterServiceFileData, mode: "download" | "view") => {
    // Open the tab synchronously so popup blockers allow it, then point it at the blob.
    const viewer = mode === "view" ? window.open("", "_blank") : null;
    setBusyFileId(file.id);
    try {
      const blobRes = await afterServiceService.downloadFile(id, file.id);
      if (mode === "view" && viewer) {
        const url = URL.createObjectURL(new Blob([blobRes.data], { type: file.mimeType }));
        viewer.location.href = url;
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
      } else {
        downloadBlob(blobRes.data, file.originalName);
      }
    } catch (err) {
      viewer?.close();
      toast.error(await getBlobErrorMessage(err, "Failed to open file"));
    } finally {
      setBusyFileId(null);
    }
  };

  if (!permission.canRead) {
    return (
      <div className="p-6 bg-white rounded-xl shadow-md">
        <div className="flex h-48 items-center justify-center text-sm text-gray-500">You do not have permission to view after services.</div>
      </div>
    );
  }

  if (isLoading || isError || !entry) {
    return (
      <div className="p-6 bg-white rounded-xl shadow-md">
        {isLoading ? (
          <div className="flex h-48 items-center justify-center">
            <div className="h-8 w-8 animate-spin rounded-full border-4 border-blue-500 border-t-transparent"></div>
          </div>
        ) : (
          <div className="flex h-48 flex-col items-center justify-center gap-1 text-red-500">
            <AlertTriangle className="h-8 w-8" />
            <p className="text-sm font-semibold">Message not found</p>
          </div>
        )}
      </div>
    );
  }

  const files = entry.files;
  const manualCount = files.filter((f) => !isShareSheetFile(f)).length;

  return (
    <div className="flex flex-col gap-6">
      <div className="p-6 bg-white rounded-xl shadow-md flex flex-col gap-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex items-start gap-3 min-w-0">
            <button
              type="button"
              onClick={() => navigate(Routing.AfterServices)}
              className="mt-0.5 rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
              title="Back"
            >
              <ArrowLeft className="h-5 w-5" />
            </button>
            <div className="min-w-0">
              <h1 className="text-lg font-bold text-slate-900 wrap-break-word">{entry.title}</h1>
              <p className="text-xs text-slate-500">
                {formatDateTime(entry.createdAt)}
                {entry.creator?.name && ` · by ${entry.creator.name}`}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap gap-2">
            <AfterServiceShareButton entry={entry} />
            {permission.canUpdate && (
              <button
                type="button"
                onClick={() => navigate(afterServiceEditPath(entry.id))}
                className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 px-3 py-2 text-xs font-semibold text-blue-700 hover:bg-blue-50"
              >
                <Edit2 className="h-4 w-4" /> Edit
              </button>
            )}
            {permission.canDelete && (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-50"
              >
                <Trash2 className="h-4 w-4" /> Delete
              </button>
            )}
          </div>
        </div>

        {entry.description ? (
          <p className="whitespace-pre-wrap wrap-break-word rounded-lg bg-slate-50 p-4 text-sm text-slate-700">{entry.description}</p>
        ) : (
          <p className="text-sm text-slate-400">No message text — only the files are shared.</p>
        )}
      </div>

      <div className="p-6 bg-white rounded-xl shadow-md">
        <h2 className="mb-1 text-sm font-bold text-slate-900">Files ({files.length})</h2>
        {manualCount > 0 && (
          <p className="mb-3 text-[11px] text-amber-700">
            Files marked “attach by hand” (firmware, zip, Word/Excel) can't be shared from the browser — download them and attach in WhatsApp (📎 → Document).
          </p>
        )}
        {files.length === 0 ? (
          <p className="text-sm text-slate-500">No files attached.</p>
        ) : (
          <ul className="mt-2 divide-y divide-slate-100 rounded-xl border border-slate-200">
            {files.map((file) => (
              <li key={file.id} className="flex items-center gap-3 px-3 py-2.5">
                <FileTypeIcon name={file.originalName} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-slate-800">{file.originalName}</p>
                  <p className="text-[11px] text-slate-500">
                    {formatFileSize(file.sizeBytes)}
                    {!isShareSheetFile(file) && <span className="text-amber-700"> · attach by hand</span>}
                  </p>
                </div>
                {busyFileId === file.id ? (
                  <Loader2 className="h-4 w-4 animate-spin text-[#3d6fe0]" />
                ) : (
                  <div className="flex gap-1">
                    {file.previewable && (
                      <button type="button" onClick={() => openFile(file, "view")} className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800" title="View">
                        <Eye className="h-4 w-4" />
                      </button>
                    )}
                    <button type="button" onClick={() => openFile(file, "download")} className="rounded-lg p-1.5 text-blue-600 hover:bg-blue-50" title="Download">
                      <Download className="h-4 w-4" />
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      {confirmDelete && (
        <ConfirmActionModal
          title="Delete Message"
          message={
            <>
              Delete <span className="font-semibold text-slate-700">{entry.title}</span> and its files?
            </>
          }
          confirmLabel="Delete"
          pendingLabel="Deleting..."
          isSubmitting={deleteMutation.isPending}
          onConfirm={() => deleteMutation.mutate()}
          onClose={() => setConfirmDelete(false)}
        />
      )}
    </div>
  );
};

export default AfterServiceDetail;
