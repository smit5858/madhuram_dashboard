import { AlertTriangle } from "lucide-react";

interface AutoPickedBadgeProps {
  /** Compact variant for tight table cells. */
  compact?: boolean;
  className?: string;
}

/**
 * Internal-only marker for a serial the system picked (oldest available) because nobody chose
 * one. Shown wherever staff see the serial. Never rendered on customer documents (invoice PDF).
 */
const AutoPickedBadge = ({ compact = false, className = "" }: AutoPickedBadgeProps) => (
  <span
    title="The system picked this serial automatically because none was chosen. Confirm it or change it to the unit that actually went out."
    className={`inline-flex items-center gap-1 whitespace-nowrap rounded border border-amber-200 bg-amber-50 font-semibold text-amber-800 ${
      compact ? "px-1 py-0 text-[10px]" : "px-1.5 py-0.5 text-[11px]"
    } ${className}`}
  >
    <AlertTriangle className={compact ? "h-2.5 w-2.5" : "h-3 w-3"} />
    Auto-picked – verify
  </span>
);

export default AutoPickedBadge;
