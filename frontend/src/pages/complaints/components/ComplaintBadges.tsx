import {
  COMPLAINT_CATEGORY_META,
  COMPLAINT_PRIORITY_META,
  COMPLAINT_STATUS_META,
  type ComplaintCategory,
  type ComplaintPriority,
  type ComplaintStatus,
} from "@/shared/constants/complaint";

export const ComplaintStatusBadge = ({ status }: { status: ComplaintStatus }) => {
  const meta = COMPLAINT_STATUS_META[status] ?? COMPLAINT_STATUS_META.OPEN;
  const Icon = meta.icon;
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold whitespace-nowrap ${meta.badge}`}>
      <Icon className="h-3 w-3" />
      {meta.label}
    </span>
  );
};

export const ComplaintPriorityChip = ({ priority }: { priority: ComplaintPriority }) => {
  const meta = COMPLAINT_PRIORITY_META[priority] ?? COMPLAINT_PRIORITY_META.MEDIUM;
  return (
    <span className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${meta.chip}`}>
      {priority === "URGENT" && <span className="h-1.5 w-1.5 rounded-full bg-rose-500" />}
      {meta.label}
    </span>
  );
};

export const ComplaintCategoryIcon = ({ category, size = "md" }: { category: ComplaintCategory; size?: "sm" | "md" | "lg" }) => {
  const meta = COMPLAINT_CATEGORY_META[category] ?? COMPLAINT_CATEGORY_META.OTHER;
  const Icon = meta.icon;
  const box = size === "lg" ? "h-12 w-12 rounded-2xl" : size === "sm" ? "h-7 w-7 rounded-lg" : "h-10 w-10 rounded-xl";
  const icon = size === "lg" ? "h-6 w-6" : size === "sm" ? "h-3.5 w-3.5" : "h-5 w-5";
  return (
    <span className={`inline-flex shrink-0 items-center justify-center ${box} ${meta.tint}`} title={meta.label}>
      <Icon className={icon} />
    </span>
  );
};

const AVATAR_COLORS = ["bg-slate-200 text-slate-700", "bg-blue-100 text-blue-700", "bg-sky-100 text-sky-700", "bg-indigo-100 text-indigo-700"];

export const UserAvatar = ({ name, size = "md" }: { name?: string | null; size?: "xs" | "sm" | "md" }) => {
  const label = (name || "?").trim();
  const initials =
    label
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase() ?? "")
      .join("") || "?";
  const color = AVATAR_COLORS[[...label].reduce((sum, ch) => sum + ch.charCodeAt(0), 0) % AVATAR_COLORS.length];
  const dims = size === "xs" ? "h-5 w-5 text-[9px]" : size === "sm" ? "h-7 w-7 text-[10px]" : "h-9 w-9 text-xs";
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center rounded-full font-semibold ring-2 ring-white ${dims} ${color}`}
      title={label}
    >
      {initials}
    </span>
  );
};
