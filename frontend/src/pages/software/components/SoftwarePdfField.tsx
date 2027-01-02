import { useRef } from "react";
import toast from "react-hot-toast";
import { FileText, Trash2, UploadCloud } from "lucide-react";
import type { SoftwarePdfRef } from "@/services/product.service";
import { softwarePdfLink } from "@/pages/products/utils/productShare";
import { formatFileSize } from "@/shared/constants/afterServiceFiles";
import { validateSoftwarePdf } from "@/validation/product.validation";

/** undefined = leave the saved PDF as is, null = remove it, File = upload/replace it. */
export type SoftwarePdfChange = File | null | undefined;

interface Props {
  saved: SoftwarePdfRef | null;
  change: SoftwarePdfChange;
  onChange: (change: SoftwarePdfChange) => void;
  disabled?: boolean;
  /** Upload percentage while saving; null when not uploading. */
  progress: number | null;
}

/** Single PDF picker of the Software form. Nothing is uploaded or removed until the form is saved. */
const SoftwarePdfField = ({ saved, change, onChange, disabled, progress }: Props) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const current =
    change instanceof File
      ? { name: change.name, sizeBytes: change.size, url: null }
      : change === undefined && saved
        ? { name: saved.name, sizeBytes: saved.sizeBytes, url: softwarePdfLink(saved) }
        : null;

  const handleFile = (file: File | undefined) => {
    if (!file) return;
    const problem = validateSoftwarePdf(file);
    if (problem) toast.error(problem);
    else onChange(file);
  };

  return (
    <div>
      <p className="mb-1.5 text-xs font-semibold text-slate-700">PDF File</p>
      {current ? (
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
          <div className="flex items-center gap-3">
            <FileText className="h-5 w-5 shrink-0 text-rose-500" />
            <div className="min-w-0 flex-1">
              {current.url ? (
                <a
                  href={current.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="block truncate text-xs font-semibold text-[#3d6fe0] hover:underline"
                >
                  {current.name}
                </a>
              ) : (
                <p className="truncate text-xs font-semibold text-slate-700">{current.name}</p>
              )}
              <p className="text-[11px] text-slate-400">
                {formatFileSize(current.sizeBytes)}
                {!current.url && (progress !== null ? ` · Uploading ${progress}%` : " · Uploads when you save")}
              </p>
            </div>
            <button
              type="button"
              disabled={disabled}
              onClick={() => inputRef.current?.click()}
              className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-[11px] font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50"
            >
              Replace
            </button>
            <button
              type="button"
              disabled={disabled}
              onClick={() => onChange(saved ? null : undefined)}
              title="Remove PDF"
              className="rounded p-1 text-rose-500 hover:bg-rose-50 disabled:opacity-50"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
          {progress !== null && (
            <div className="mt-2 h-1 overflow-hidden rounded-full bg-slate-200">
              <div className="h-full bg-[#3d6fe0] transition-all" style={{ width: `${progress}%` }} />
            </div>
          )}
        </div>
      ) : (
        <button
          type="button"
          disabled={disabled}
          onClick={() => inputRef.current?.click()}
          className="flex w-full items-center justify-center gap-2 rounded-xl border-2 border-dashed border-slate-300 bg-slate-50 px-4 py-4 text-xs font-semibold text-slate-600 hover:border-[#3d6fe0] hover:bg-blue-50/40 disabled:opacity-50"
        >
          <UploadCloud className="h-4 w-4 text-slate-400" />
          Choose PDF <span className="font-normal text-slate-400">(one file, max 50 MB)</span>
        </button>
      )}
      {saved && change === null && (
        <p className="mt-1 text-[11px] text-amber-600">
          The current PDF will be removed when you save.{" "}
          <button type="button" disabled={disabled} onClick={() => onChange(undefined)} className="font-semibold underline">
            Undo
          </button>
        </p>
      )}
      {saved && change instanceof File && (
        <p className="mt-1 text-[11px] text-amber-600">This replaces the current PDF — links already sent to customers will stop working.</p>
      )}
      <input
        ref={inputRef}
        type="file"
        accept=".pdf,application/pdf"
        className="hidden"
        onChange={(e) => {
          handleFile(e.target.files?.[0]);
          e.target.value = ""; // allow re-selecting the same file
        }}
      />
    </div>
  );
};

export default SoftwarePdfField;
