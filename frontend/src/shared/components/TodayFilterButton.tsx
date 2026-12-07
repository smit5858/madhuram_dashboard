import { CalendarCheck } from "lucide-react";

interface TodayFilterButtonProps {
  /** True while the date range is exactly today–today; the button is highlighted then. */
  active: boolean;
  onClick: () => void;
  className?: string;
}

/** "Today" shortcut beside a list page's date-range filter: sets the range to today–today. */
const TodayFilterButton = ({ active, onClick, className }: TodayFilterButtonProps) => (
  <button
    type="button"
    onClick={onClick}
    aria-pressed={active}
    title="Show only today's entries"
    className={
      className ??
      `inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-full border px-4 py-2.5 text-xs font-semibold transition ${
        active ? "border-[#3d6fe0] bg-[#3d6fe0] text-white" : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
      }`
    }
  >
    <CalendarCheck className="h-3.5 w-3.5" /> Today
  </button>
);

export default TodayFilterButton;
