import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "react-router-dom";
import { Field, Form, Formik } from "formik";
import toast from "react-hot-toast";
import { AlertTriangle, ArrowLeft, CheckCircle2, Loader2, Trash2, X } from "lucide-react";
import afterServiceService, { type AfterServiceData } from "@/services/afterService.service";
import FormikInput from "@/shared/components/formik-fields/FormikInput";
import { afterServiceEntrySchema, type AfterServiceEntryFormValues } from "@/validation/afterService.validation";
import { AFTER_SERVICE_MAX_FILES, formatFileSize, validateAfterServiceFile } from "@/shared/constants/afterServiceFiles";
import { afterServiceDetailPath, Routing } from "@/routes/routing";
import FileDropzone from "./components/FileDropzone";
import FileTypeIcon from "./components/FileTypeIcon";
import ConfirmActionModal from "./components/ConfirmActionModal";
import { useAfterServicePermission } from "./useAfterServicePermission";

interface ApiErrorLike {
  response?: { data?: { message?: string } };
  message?: string;
}

const errorMessage = (err: unknown, fallback: string) => {
  const e = err as ApiErrorLike;
  return e?.response?.data?.message || e?.message || fallback;
};

type QueueStatus = "pending" | "uploading" | "done" | "error" | "invalid";

// Plain counter rather than crypto.randomUUID(), which is missing on non-secure (plain http) origins.
let queueKeySeq = 0;
const nextQueueKey = () => `q${++queueKeySeq}`;

interface QueueItem {
  key: string;
  file: File;
  status: QueueStatus;
  progress: number;
  error?: string;
}

const validate = (values: AfterServiceEntryFormValues) => {
  const result = afterServiceEntrySchema.safeParse(values);
  if (result.success) return {};
  return result.error.issues.reduce(
    (errors, issue) => {
      const field = issue.path[0] as keyof AfterServiceEntryFormValues;
      if (!errors[field]) errors[field] = issue.message;
      return errors;
    },
    {} as Partial<Record<keyof AfterServiceEntryFormValues, string>>
  );
};

// Create + Edit page. Saving creates/updates the entry first, then uploads each queued file in its
// own request (POST /after-services/:id/files) so every file gets its own progress bar and a single
// failure doesn't lose the others — failed files stay in the queue to retry.
const AfterServiceForm = () => {
  const { id: idParam } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const permission = useAfterServicePermission();

  // Set after a create whose uploads partly failed, so the next Save edits that entry instead of
  // creating a second one.
  const [createdId, setCreatedId] = useState<number | null>(null);
  const entryId = idParam ? Number(idParam) : createdId;
  const isEdit = !!idParam;

  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [isSaving, setIsSaving] = useState(false);
  const [deleteFileId, setDeleteFileId] = useState<number | null>(null);

  const { data: detailRes, isLoading, isError } = useQuery({
    queryKey: ["after-service", entryId],
    queryFn: () => afterServiceService.getAfterServiceById(entryId!),
    enabled: !!entryId,
  });
  const entry: AfterServiceData | undefined = detailRes?.data?.data;
  const existingFiles = entry?.files || [];

  const deleteFileMutation = useMutation({
    mutationFn: (fileId: number) => afterServiceService.deleteFile(entryId!, fileId),
    onSuccess: () => {
      toast.success("File deleted");
      queryClient.invalidateQueries({ queryKey: ["after-service", entryId] });
      queryClient.invalidateQueries({ queryKey: ["after-services"] });
      setDeleteFileId(null);
    },
    onError: (err) => toast.error(errorMessage(err, "Failed to delete file")),
  });

  const uploadableCount = queue.filter((q) => q.status !== "invalid" && q.status !== "done").length;
  const slotsLeft = AFTER_SERVICE_MAX_FILES - existingFiles.length - uploadableCount;

  const addFiles = (files: File[]) => {
    let remaining = slotsLeft;
    const items: QueueItem[] = files.map((file) => {
      const invalid = validateAfterServiceFile(file);
      if (invalid) return { key: nextQueueKey(), file, status: "invalid", progress: 0, error: invalid };
      if (remaining <= 0) return { key: nextQueueKey(), file, status: "invalid", progress: 0, error: `Limit of ${AFTER_SERVICE_MAX_FILES} files reached` };
      remaining -= 1;
      return { key: nextQueueKey(), file, status: "pending", progress: 0 };
    });
    setQueue((prev) => [...prev, ...items]);
  };

  const patchItem = (key: string, patch: Partial<QueueItem>) => setQueue((prev) => prev.map((q) => (q.key === key ? { ...q, ...patch } : q)));

  /** Uploads every pending/failed item one after another; resolves to the number that failed. */
  const uploadQueue = async (targetId: number): Promise<number> => {
    let failed = 0;
    for (const item of queue.filter((q) => q.status === "pending" || q.status === "error")) {
      patchItem(item.key, { status: "uploading", progress: 0, error: undefined });
      try {
        await afterServiceService.uploadFile(targetId, item.file, (progress) => patchItem(item.key, { progress }));
        patchItem(item.key, { status: "done", progress: 100 });
      } catch (err) {
        failed += 1;
        patchItem(item.key, { status: "error", error: errorMessage(err, "Upload failed") });
      }
    }
    return failed;
  };

  const handleSubmit = async (values: AfterServiceEntryFormValues) => {
    setIsSaving(true);
    try {
      const payload = {
        title: values.title.trim(),
        description: values.description.trim(),
      };

      let targetId = entryId;
      if (targetId) {
        await afterServiceService.updateAfterService(targetId, payload);
      } else {
        const res = await afterServiceService.createAfterService(payload);
        targetId = res.data.data.id;
        setCreatedId(targetId);
      }

      const failed = await uploadQueue(targetId);
      queryClient.invalidateQueries({ queryKey: ["after-services"] });
      queryClient.invalidateQueries({ queryKey: ["after-service", targetId] });

      if (failed > 0) {
        toast.error(`Saved, but ${failed} file${failed > 1 ? "s" : ""} failed to upload. Fix or remove them and save again.`);
        return;
      }
      toast.success(isEdit ? "After Service updated" : "After Service created");
      navigate(afterServiceDetailPath(targetId));
    } catch (err) {
      toast.error(errorMessage(err, "Failed to save after service"));
    } finally {
      setIsSaving(false);
    }
  };

  if (!(isEdit ? permission.canUpdate : permission.canCreate)) {
    return (
      <div className="p-6 bg-white rounded-xl shadow-md">
        <div className="flex h-48 items-center justify-center text-sm text-gray-500">You do not have permission to {isEdit ? "edit" : "create"} after services.</div>
      </div>
    );
  }

  if (isEdit && (isLoading || isError || !entry)) {
    return (
      <div className="p-6 bg-white rounded-xl shadow-md">
        {isLoading ? (
          <div className="flex h-48 items-center justify-center">
            <div className="h-8 w-8 animate-spin rounded-full border-4 border-blue-500 border-t-transparent"></div>
          </div>
        ) : (
          <div className="flex h-48 flex-col items-center justify-center gap-1 text-red-500">
            <AlertTriangle className="h-8 w-8" />
            <p className="text-sm font-semibold">After Service not found</p>
          </div>
        )}
      </div>
    );
  }

  const initialValues: AfterServiceEntryFormValues = {
    title: entry?.title ?? "",
    description: entry?.description ?? "",
  };

  return (
    <div className="p-6 bg-white rounded-xl shadow-md flex flex-col gap-6">
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => navigate(entryId ? afterServiceDetailPath(entryId) : Routing.AfterServices)}
          className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
          title="Back"
        >
          <ArrowLeft className="h-5 w-5" />
        </button>
        <div>
          <h1 className="text-lg font-bold text-slate-900">{isEdit ? "Edit Message" : "New Message"}</h1>
          <p className="text-xs text-slate-500">Save it once, then press Share to send it to any customer on WhatsApp.</p>
        </div>
      </div>

      {createdId && !isEdit && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-800">
          The entry was saved. Some files did not upload — remove or retry them and press Save again.
        </div>
      )}

      <Formik initialValues={initialValues} validate={validate} onSubmit={handleSubmit} enableReinitialize={isEdit}>
        {() => (
          <Form className="grid grid-cols-1 gap-6 lg:grid-cols-5">
            <div className="flex flex-col gap-4 lg:col-span-2">
              <Field name="title" label="Title" placeholder="e.g. UPA — how to use" maxLength={200} component={FormikInput} />
              <Field
                name="description"
                label="Message (optional)"
                placeholder="Text sent with the files, e.g. how to use / install it..."
                multiline
                className="min-h-40"
                component={FormikInput}
              />
            </div>

            <div className="flex flex-col gap-4 lg:col-span-3">
              <div className="flex items-center justify-between">
                <label className="form-input-label">Files</label>
                <span className="text-[11px] text-slate-500">
                  {existingFiles.length + uploadableCount} / {AFTER_SERVICE_MAX_FILES}
                </span>
              </div>

              {existingFiles.length > 0 && (
                <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                  {existingFiles.map((file) => (
                    <li key={file.id} className="flex items-center gap-3 px-3 py-2.5">
                      <FileTypeIcon name={file.originalName} />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-slate-800">{file.originalName}</p>
                        <p className="text-[11px] text-slate-500">{formatFileSize(file.sizeBytes)} · uploaded</p>
                      </div>
                      <button type="button" onClick={() => setDeleteFileId(file.id)} className="rounded-lg p-1.5 text-rose-600 hover:bg-rose-50" title="Delete file">
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}

              <FileDropzone onFiles={addFiles} disabled={isSaving || slotsLeft <= 0} />

              {queue.length > 0 && (
                <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                  {queue.map((item) => (
                    <li key={item.key} className="px-3 py-2.5">
                      <div className="flex items-center gap-3">
                        <FileTypeIcon name={item.file.name} />
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium text-slate-800">{item.file.name}</p>
                          <p className={`text-[11px] ${item.error ? "text-rose-600" : "text-slate-500"}`}>
                            {formatFileSize(item.file.size)}
                            {item.status === "pending" && " · ready to upload"}
                            {item.status === "uploading" && ` · uploading ${item.progress}%`}
                            {item.status === "done" && " · uploaded"}
                            {item.error && ` · ${item.error}`}
                          </p>
                        </div>
                        {item.status === "uploading" ? (
                          <Loader2 className="h-4 w-4 animate-spin text-[#3d6fe0]" />
                        ) : item.status === "done" ? (
                          <CheckCircle2 className="h-4 w-4 text-green-600" />
                        ) : (
                          <button
                            type="button"
                            disabled={isSaving}
                            onClick={() => setQueue((prev) => prev.filter((q) => q.key !== item.key))}
                            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-40"
                            title="Remove"
                          >
                            <X className="h-4 w-4" />
                          </button>
                        )}
                      </div>
                      {(item.status === "uploading" || item.status === "done") && (
                        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-100">
                          <div
                            className={`h-full rounded-full transition-all ${item.status === "done" ? "bg-green-500" : "bg-[#3d6fe0]"}`}
                            style={{ width: `${item.progress}%` }}
                          />
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="flex justify-end gap-3 border-t border-slate-100 pt-4 lg:col-span-5">
              <button
                type="button"
                disabled={isSaving}
                onClick={() => navigate(entryId ? afterServiceDetailPath(entryId) : Routing.AfterServices)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSaving}
                className="inline-flex items-center gap-2 rounded-lg bg-[#3d6fe0] px-5 py-2 text-sm font-semibold text-white hover:bg-[#3162d2] disabled:opacity-60"
              >
                {isSaving && <Loader2 className="h-4 w-4 animate-spin" />}
                {isSaving ? "Saving..." : "Save"}
              </button>
            </div>
          </Form>
        )}
      </Formik>

      {deleteFileId !== null && (
        <ConfirmActionModal
          title="Delete File"
          message={
            <>
              Delete <span className="font-semibold text-slate-700">{existingFiles.find((f) => f.id === deleteFileId)?.originalName}</span>? The customer will no
              longer be able to download it.
            </>
          }
          confirmLabel="Delete"
          pendingLabel="Deleting..."
          isSubmitting={deleteFileMutation.isPending}
          onConfirm={() => deleteFileMutation.mutate(deleteFileId)}
          onClose={() => setDeleteFileId(null)}
        />
      )}
    </div>
  );
};

export default AfterServiceForm;
