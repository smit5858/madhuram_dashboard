import {
  CircleCheckBig,
  CircleHelp,
  CirclePlay,
  CreditCard,
  Download,
  Lock,
  MonitorX,
  Inbox,
  Truck,
  Wrench,
  StickyNote,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";

export type ComplaintStatus = "OPEN" | "IN_PROGRESS" | "RESOLVED" | "CLOSED";
export type ComplaintCategory = "SOFTWARE_INSTALLATION" | "DEVICE_NOT_WORKING" | "COURIER" | "PAYMENT" | "OTHER";
export type ComplaintPriority = "LOW" | "MEDIUM" | "HIGH" | "URGENT";
export type ComplaintLogType = "WORK_UPDATE" | "NOTE" | "ISSUE";

/** Order here is also the progress stepper's order. */
export const COMPLAINT_STATUSES: ComplaintStatus[] = ["OPEN", "IN_PROGRESS", "RESOLVED", "CLOSED"];
export const COMPLAINT_CATEGORIES: ComplaintCategory[] = ["SOFTWARE_INSTALLATION", "DEVICE_NOT_WORKING", "COURIER", "PAYMENT", "OTHER"];
export const COMPLAINT_PRIORITIES: ComplaintPriority[] = ["LOW", "MEDIUM", "HIGH", "URGENT"];

interface StatusMeta {
  label: string;
  icon: LucideIcon;
  /** Pill/badge classes. */
  badge: string;
  /** Solid dot / stepper colour. */
  dot: string;
  /** Soft icon tile for KPI cards. */
  tint: string;
}

export const COMPLAINT_STATUS_META: Record<ComplaintStatus, StatusMeta> = {
  OPEN: {
    label: "Open",
    icon: Inbox,
    badge: "bg-amber-50 text-amber-700 ring-1 ring-amber-200/70",
    dot: "bg-amber-500",
    tint: "bg-amber-50 text-amber-600",
  },
  IN_PROGRESS: {
    label: "In Progress",
    icon: CirclePlay,
    badge: "bg-blue-50 text-blue-700 ring-1 ring-blue-200/70",
    dot: "bg-blue-500",
    tint: "bg-blue-50 text-blue-600",
  },
  RESOLVED: {
    label: "Resolved",
    icon: CircleCheckBig,
    badge: "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/70",
    dot: "bg-emerald-500",
    tint: "bg-emerald-50 text-emerald-600",
  },
  CLOSED: {
    label: "Closed",
    icon: Lock,
    badge: "bg-slate-100 text-slate-600 ring-1 ring-slate-200",
    dot: "bg-slate-500",
    tint: "bg-slate-100 text-slate-600",
  },
};

interface CategoryMeta {
  label: string;
  icon: LucideIcon;
  tint: string;
}

export const COMPLAINT_CATEGORY_META: Record<ComplaintCategory, CategoryMeta> = {
  SOFTWARE_INSTALLATION: { label: "Software Installation", icon: Download, tint: "bg-slate-100 text-slate-600" },
  DEVICE_NOT_WORKING: { label: "Device Not Working", icon: MonitorX, tint: "bg-slate-100 text-slate-600" },
  COURIER: { label: "Courier", icon: Truck, tint: "bg-slate-100 text-slate-600" },
  PAYMENT: { label: "Payment", icon: CreditCard, tint: "bg-slate-100 text-slate-600" },
  OTHER: { label: "Other", icon: CircleHelp, tint: "bg-slate-100 text-slate-600" },
};

interface PriorityMeta {
  label: string;
  chip: string;
  /** Left accent strip on cards. */
  accent: string;
}

export const COMPLAINT_PRIORITY_META: Record<ComplaintPriority, PriorityMeta> = {
  LOW: { label: "Low", chip: "bg-slate-100 text-slate-600", accent: "bg-slate-200" },
  MEDIUM: { label: "Medium", chip: "bg-blue-50 text-blue-700", accent: "bg-blue-300" },
  HIGH: { label: "High", chip: "bg-amber-50 text-amber-700", accent: "bg-amber-400" },
  URGENT: { label: "Urgent", chip: "bg-rose-50 text-rose-700", accent: "bg-rose-500" },
};

export const COMPLAINT_LOG_TYPES: ComplaintLogType[] = ["WORK_UPDATE", "ISSUE", "NOTE"];

interface LogTypeMeta {
  label: string;
  icon: LucideIcon;
  /** Shown under the type picker. */
  hint: string;
  chip: string;
  tint: string;
}

export const COMPLAINT_LOG_TYPE_META: Record<ComplaintLogType, LogTypeMeta> = {
  WORK_UPDATE: {
    label: "Work Update",
    icon: Wrench,
    hint: "Progress made on this complaint.",
    chip: "bg-blue-50 text-blue-700 ring-1 ring-blue-200/70",
    tint: "bg-blue-50 text-blue-600",
  },
  ISSUE: {
    label: "Issue",
    icon: TriangleAlert,
    hint: "A problem you can't fix yourself (e.g. the product is not working). Admin is notified to solve it.",
    chip: "bg-rose-50 text-rose-700 ring-1 ring-rose-200/70",
    tint: "bg-rose-50 text-rose-600",
  },
  NOTE: {
    label: "Note",
    icon: StickyNote,
    hint: "Anything else worth recording.",
    chip: "bg-slate-100 text-slate-600 ring-1 ring-slate-200",
    tint: "bg-slate-100 text-slate-600",
  },
};

export const complaintRef = (id: number) => `CMP-${String(id).padStart(4, "0")}`;

interface TransitionContext {
  status: ComplaintStatus;
  assigneeIds: number[];
  createdBy: number;
}

/**
 * Status changes the current user may make — mirrors backend complaint.controller.js#canTransition
 * (which is the real rule; this only decides which buttons to show).
 */
export const allowedComplaintTransitions = (c: TransitionContext, userId: number | null, isAdmin: boolean): ComplaintStatus[] => {
  if (isAdmin) return COMPLAINT_STATUSES.filter((s) => s !== c.status);
  if (c.status === "CLOSED") return [];
  const next = new Set<ComplaintStatus>();
  if (userId !== null && c.assigneeIds.includes(userId)) {
    const byFrom: Record<ComplaintStatus, ComplaintStatus[]> = {
      OPEN: ["IN_PROGRESS", "RESOLVED"],
      IN_PROGRESS: ["RESOLVED", "OPEN"],
      RESOLVED: ["IN_PROGRESS"],
      CLOSED: [],
    };
    byFrom[c.status].forEach((s) => next.add(s));
  }
  if (c.createdBy === userId && c.status === "RESOLVED") next.add("IN_PROGRESS");
  return COMPLAINT_STATUSES.filter((s) => next.has(s));
};

/** Button label for moving to a status, relative to where the complaint is now. */
export const transitionLabel = (from: ComplaintStatus, to: ComplaintStatus): string => {
  if (to === "IN_PROGRESS") return from === "OPEN" ? "Start Work" : "Reopen";
  if (to === "RESOLVED") return "Mark Resolved";
  if (to === "CLOSED") return "Close Complaint";
  return "Move to Open";
};
