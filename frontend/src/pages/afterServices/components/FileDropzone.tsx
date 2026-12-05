import { useRef, useState } from "react";
import { CloudUpload } from "lucide-react";
import { AFTER_SERVICE_ACCEPT, AFTER_SERVICE_MAX_FILE_MB, AFTER_SERVICE_MAX_FILES } from "@/shared/constants/afterServiceFiles";

interface Props {
  onFiles: (files: File[]) => void;
  disabled?: boolean;
}

/** Drag-and-drop / click-to-browse area. Validation happens in the caller's queue. */
const FileDropzone = ({ onFiles, disabled }: Props) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  const handle = (list: FileList | null) => {
    if (!list || list.length === 0) return;
    onFiles(Array.from(list));
  };

  return (
    <div
      role="button"
      tabIndex={disabled ? -1 : 0}
      onClick={() => !disabled && inputRef.current?.click()}
      onKeyDown={(e) => {
        if (!disabled && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          inputRef.current?.click();
        }
      }}
      onDragOver={(e) => {
        e.preventDefault();
        if (!disabled) setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        if (!disabled) handle(e.dataTransfer.files);
      }}
      className={`flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed px-4 py-8 text-center transition ${
        disabled
          ? "cursor-not-allowed border-slate-200 bg-slate-50 opacity-60"
          : dragging
            ? "cursor-copy border-[#3d6fe0] bg-blue-50"
            : "cursor-pointer border-slate-300 bg-slate-50 hover:border-[#3d6fe0] hover:bg-blue-50/40"
      }`}
    >
      <CloudUpload className={`h-8 w-8 ${dragging ? "text-[#3d6fe0]" : "text-slate-400"}`} />
      <p className="text-sm font-semibold text-slate-700">
        Drag files here or <span className="text-[#3d6fe0]">browse</span>
      </p>
      <p className="text-[11px] text-slate-500">
        bin, hex, ori, mod · pdf, txt, doc(x), xls(x) · jpg, png, webp · zip, rar, 7z · exe, msi, apk — up to {AFTER_SERVICE_MAX_FILE_MB} MB each, {AFTER_SERVICE_MAX_FILES} files max
      </p>
      <input
        ref={inputRef}
        type="file"
        multiple
        accept={AFTER_SERVICE_ACCEPT}
        className="hidden"
        onChange={(e) => {
          handle(e.target.files);
          e.target.value = ""; // allow re-selecting the same file after removing it
        }}
      />
    </div>
  );
};

export default FileDropzone;
