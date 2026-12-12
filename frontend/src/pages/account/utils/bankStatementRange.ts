import { getBusinessISODate, getTodayISODate } from "@/shared/utils/date";

export type RangePreset = "today" | "week" | "month" | "custom";

export const RANGE_PRESETS: { value: Exclude<RangePreset, "custom">; label: string }[] = [
  { value: "today", label: "Today" },
  { value: "week", label: "This Week" },
  { value: "month", label: "This Month" },
];

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

const toISO = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

const parseISO = (value: string) => {
  const [y, m, d] = value.split("-").map(Number);
  return new Date(y, m - 1, d);
};

/**
 * Date range for a preset. "Today" is the calendar date only. Week/Month run to the business
 * date (an entry made after 6 PM is dated the next business day) so tonight's entries aren't
 * missed. The week starts on Monday (the business is closed on Sunday).
 */
export const getPresetRange = (preset: Exclude<RangePreset, "custom">): { from: string; to: string } => {
  if (preset === "today") {
    const calendarToday = getTodayISODate();
    return { from: calendarToday, to: calendarToday };
  }
  const today = getBusinessISODate();
  const date = parseISO(today);
  if (preset === "week") {
    const offset = (date.getDay() + 6) % 7; // Monday = 0
    date.setDate(date.getDate() - offset);
    return { from: toISO(date), to: today };
  }
  return { from: `${today.slice(0, 8)}01`, to: today };
};

export interface StatementRangeState {
  preset: RangePreset;
  from: string;
  to: string;
}

/** Reads ?preset=&from=&to= (default: Today). A custom range with missing/invalid dates falls
 *  back to Today. */
export const readRangeFromParams = (params: URLSearchParams): StatementRangeState => {
  const preset = params.get("preset") as RangePreset | null;
  if (preset === "week" || preset === "month" || preset === "today") return { preset, ...getPresetRange(preset) };
  const from = params.get("from") ?? "";
  const to = params.get("to") ?? "";
  if (preset === "custom" && DATE_ONLY.test(from) && DATE_ONLY.test(to) && from <= to) return { preset, from, to };
  return { preset: "today", ...getPresetRange("today") };
};

/** Writes the range into a copy of `params` (presets store only their name, so a bookmarked
 *  "This Month" link stays current). */
export const writeRangeToParams = (params: URLSearchParams, range: StatementRangeState): URLSearchParams => {
  const next = new URLSearchParams(params);
  next.set("preset", range.preset);
  if (range.preset === "custom") {
    next.set("from", range.from);
    next.set("to", range.to);
  } else {
    next.delete("from");
    next.delete("to");
  }
  return next;
};
