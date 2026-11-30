import { XCircle } from "lucide-react";

interface Props {
  title: string;
  message: React.ReactNode;
  confirmLabel: string;
  pendingLabel?: string;
  tone?: "danger" | "primary";
  isSubmitting?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

/** Confirmation dialog for After Service actions (delete entry/file, revoke/regenerate link) —
 *  same look as DeletePlatformModal / DeleteCourierModal. */
const ConfirmActionModal = ({ title, message, confirmLabel, pendingLabel, tone = "danger", isSubmitting, onConfirm, onClose }: Props) => (
  <div
    className="fixed inset-0 z-70 flex items-center justify-center p-4 bg-slate-950/50 backdrop-blur-sm"
    onClick={(e) => {
      if (e.target === e.currentTarget) onClose();
    }}
  >
    <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl border border-slate-200">
      <div className="flex items-center justify-between border-b border-slate-100 pb-3 mb-4">
        <h3 className="text-sm font-bold text-slate-900">{title}</h3>
        <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 transition">
          <XCircle className="h-5 w-5" />
        </button>
      </div>
      <div className="text-xs text-slate-500">{message}</div>
      <div className="mt-4 flex justify-end gap-2">
        <button type="button" onClick={onClose} className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50">
          Cancel
        </button>
        <button
          type="button"
          disabled={isSubmitting}
          onClick={onConfirm}
          className={`rounded-lg px-4 py-2 text-xs font-bold text-white disabled:opacity-50 ${
            tone === "danger" ? "bg-rose-600 hover:bg-rose-700" : "bg-[#3d6fe0] hover:bg-[#3162d2]"
          }`}
        >
          {isSubmitting ? pendingLabel || "Please wait..." : confirmLabel}
        </button>
      </div>
    </div>
  </div>
);

export default ConfirmActionModal;
