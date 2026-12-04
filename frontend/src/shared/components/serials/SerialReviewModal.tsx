import { ShieldCheck, XCircle } from "lucide-react";
import SaleSerialReview from "./SaleSerialReview";

interface SerialReviewModalProps {
  saleId: number;
  /** Shown in the header, e.g. the invoice number or customer name. */
  title?: string;
  /** Limit to these sale lines (e.g. the courier row's line). Default: all serialized lines. */
  saleItemIds?: number[];
  onClose: () => void;
}

/** Serial review (Confirm / Change serial / Fill) for one sale, opened from Courier or Products. */
const SerialReviewModal = ({ saleId, title, saleItemIds, onClose }: SerialReviewModalProps) => (
  <div
    className="fixed inset-0 z-80 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-sm"
    onClick={(e) => {
      if (e.target === e.currentTarget) onClose();
    }}
  >
    <div className="max-h-[85vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-slate-200 bg-slate-50 p-5 shadow-2xl">
      <div className="mb-3 flex items-center justify-between border-b border-slate-200 pb-3">
        <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
          <ShieldCheck className="h-4 w-4 text-blue-600" />
          Serial numbers{title ? ` — ${title}` : ""}
        </h3>
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
        >
          <XCircle className="h-5 w-5" />
        </button>
      </div>
      <SaleSerialReview saleId={saleId} saleItemIds={saleItemIds} />
    </div>
  </div>
);

export default SerialReviewModal;
