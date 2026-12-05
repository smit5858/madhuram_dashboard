import { AppWindow, Cpu, File, FileArchive, FileImage, FileSpreadsheet, FileText, type LucideIcon } from "lucide-react";
import { getFileCategory, getFileExtension, type AfterServiceFileCategory } from "@/shared/constants/afterServiceFiles";

const STYLE: Record<AfterServiceFileCategory, { icon: LucideIcon; className: string }> = {
  firmware: { icon: Cpu, className: "bg-violet-50 text-violet-600 ring-violet-100" },
  pdf: { icon: FileText, className: "bg-rose-50 text-rose-600 ring-rose-100" },
  document: { icon: FileText, className: "bg-blue-50 text-blue-600 ring-blue-100" },
  image: { icon: FileImage, className: "bg-emerald-50 text-emerald-600 ring-emerald-100" },
  archive: { icon: FileArchive, className: "bg-amber-50 text-amber-600 ring-amber-100" },
  application: { icon: AppWindow, className: "bg-cyan-50 text-cyan-600 ring-cyan-100" },
  other: { icon: File, className: "bg-slate-50 text-slate-500 ring-slate-200" },
};

/** Square file-type badge used by the admin uploader/file lists and the public page. */
const FileTypeIcon = ({ name, size = "md" }: { name: string; size?: "sm" | "md" }) => {
  const ext = getFileExtension(name);
  const category = getFileCategory(name);
  const { icon, className } = STYLE[category];
  const Icon = ext === "xls" || ext === "xlsx" ? FileSpreadsheet : icon;
  const box = size === "sm" ? "h-8 w-8" : "h-10 w-10";
  return (
    <div className={`flex ${box} shrink-0 flex-col items-center justify-center rounded-lg ring-1 ${className}`} aria-hidden>
      <Icon className={size === "sm" ? "h-4 w-4" : "h-4.5 w-4.5"} />
      {size === "md" && <span className="mt-0.5 text-[8px] font-bold uppercase leading-none">{ext.slice(0, 4)}</span>}
    </div>
  );
};

export default FileTypeIcon;
