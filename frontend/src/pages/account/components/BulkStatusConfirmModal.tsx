interface BulkStatusConfirmModalProps {
  action: "approve" | "reject";
  /** Singular label shown in the copy, e.g. "expense" or "selling entry". */
  kindLabel: string;
  /** Plural form; defaults to kindLabel + "s". */
  pluralLabel?: string;
  count: number;
  totalAmount: string;
  note: string;
  isPending: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

const BulkStatusConfirmModal = ({
  action,
  kindLabel,
  pluralLabel = `${kindLabel}s`,
  count,
  totalAmount,
  note,
  isPending,
  onConfirm,
  onClose,
}: BulkStatusConfirmModalProps) => {
  const isApprove = action === "approve";
  const verb = isApprove ? "Approve" : "Reject";
  const plural = count === 1 ? kindLabel : pluralLabel;

  return (
    <div
      className="fixed inset-0 z-70 flex items-center justify-center p-4 bg-slate-950/50 backdrop-blur-sm"
      onClick={(e) => { if (e.target === e.currentTarget && !isPending) onClose(); }}
    >
      <div className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-2xl border border-slate-200">
        <h3 className="text-sm font-bold text-slate-900 mb-2 capitalize">
          {verb} {count} {plural}
        </h3>
        <p className="text-xs text-slate-500 mb-1">
          Are you sure you want to {action} <span className="font-semibold text-slate-800">{count}</span> pending{" "}
          {plural} totalling <span className="font-semibold text-slate-800">{totalAmount}</span>?
        </p>
        <p className="text-xs text-slate-500 mb-4">{note}</p>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            disabled={isPending}
            onClick={onClose}
            className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={isPending}
            onClick={onConfirm}
            className={`rounded-lg px-4 py-2 text-xs font-bold text-white disabled:opacity-50 ${
              isApprove ? "bg-emerald-600 hover:bg-emerald-700" : "bg-rose-600 hover:bg-rose-700"
            }`}
          >
            {isPending ? (isApprove ? "Approving..." : "Rejecting...") : `${verb} ${count}`}
          </button>
        </div>
      </div>
    </div>
  );
};

export default BulkStatusConfirmModal;
