import { Lock } from "lucide-react";

interface MoveToPersonalButtonProps {
  /** From the API's personalMoveBlockedReason: null/undefined = can move. */
  blockedReason?: string | null;
  onClick: () => void;
}

/** Row action on the Income/Expense lists. Disabled (with the reason as tooltip) for entries that can't move. */
const MoveToPersonalButton = ({ blockedReason, onClick }: MoveToPersonalButtonProps) => (
  <span title={blockedReason || "Move to Personal"}>
    <button
      type="button"
      onClick={onClick}
      disabled={Boolean(blockedReason)}
      aria-label="Move to Personal"
      className="rounded-lg p-1.5 text-violet-600 hover:bg-violet-50 disabled:cursor-not-allowed disabled:text-slate-300 disabled:hover:bg-transparent"
    >
      <Lock className="h-4 w-4" />
    </button>
  </span>
);

export default MoveToPersonalButton;
