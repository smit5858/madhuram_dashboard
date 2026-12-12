import { useState } from "react";
import { useSelector } from "react-redux";
import { AlertTriangle, XCircle } from "lucide-react";
import type { RootState } from "@/store/store";
import type { CourierData } from "../../../services/courier.service";
import { STATUS_LABEL, STATUS_HELPER, type CourierStatus } from "../../../shared/constants/courierStatus";

// Waiting for Stock is system-managed (see updateCourier's WAITING_FOR_STOCK guard) — it's
// shown here only when the courier is currently in that state, and is never selectable.
const SELECTABLE_STATUSES: CourierStatus[] = ["PENDING", "IN_PROGRESS", "OUT_FOR_DELIVERY", "DONE"];
// Same order as the backend's STATUS_RANK (courier.controller.js).
const STATUS_RANK: Record<string, number> = { PENDING: 0, WAITING_FOR_STOCK: 1, IN_PROGRESS: 2, OUT_FOR_DELIVERY: 3, DONE: 4 };
const DISPATCHED_RANK = STATUS_RANK.OUT_FOR_DELIVERY;

interface CourierStatusModalProps {
  courier: CourierData;
  onClose: () => void;
  /** confirmNoStockRestore is true only when an Admin confirmed moving a dispatched courier back. */
  onConfirm: (status: CourierStatus, confirmNoStockRestore?: boolean) => void;
  isSubmitting?: boolean;
  /** "Delivery failed" (shown only while Out for Delivery, for Admin / Courier) — restores stock. */
  onDeliveryFailed?: (reason: string) => void;
  isDeliveryFailedSubmitting?: boolean;
  /** Overrides the subtitle's product line — used when updating a whole shipment group at once
   *  (see Couriers.tsx's group Truck action), where "productName" would only reflect one product. */
  productLabel?: string;
}

/** Focused modal for moving a courier through Pending -> In Progress -> Out for Delivery -> Done. */
const CourierStatusModal = ({
  courier,
  onClose,
  onConfirm,
  isSubmitting,
  productLabel,
  onDeliveryFailed,
  isDeliveryFailedSubmitting,
}: CourierStatusModalProps) => {
  const currentStatus = (courier.status as CourierStatus) || "PENDING";
  const isWaiting = currentStatus === "WAITING_FOR_STOCK";
  const [status, setStatus] = useState<CourierStatus>(isWaiting ? "PENDING" : currentStatus);
  const role = useSelector((state: RootState) => state.auth.role);
  const isAdmin = role === "Admin";
  // The courier came back undelivered: the proper way back from Out for Delivery (restores stock).
  const canMarkDeliveryFailed =
    !!onDeliveryFailed && currentStatus === "OUT_FOR_DELIVERY" && (role === "Admin" || role === "Courier");
  const [showDeliveryFailed, setShowDeliveryFailed] = useState(false);
  const [deliveryFailedReason, setDeliveryFailedReason] = useState("");
  // Stock is deducted at Out for Delivery / Done and moving back doesn't restore it (the backend
  // refuses the move without confirmNoStockRestore). Non-Admin can't move backward at all.
  const [confirmingNoRestore, setConfirmingNoRestore] = useState(false);
  const isBackward = (value: CourierStatus) => (STATUS_RANK[value] ?? 0) < (STATUS_RANK[currentStatus] ?? 0);
  const movesBackFromDispatch = (STATUS_RANK[currentStatus] ?? 0) >= DISPATCHED_RANK && (STATUS_RANK[status] ?? 0) < DISPATCHED_RANK;
  const handleSave = () => {
    if (movesBackFromDispatch && !confirmingNoRestore) {
      setConfirmingNoRestore(true);
      return;
    }
    onConfirm(status, movesBackFromDispatch);
  };

  return (
    <div
      className="fixed inset-0 z-70 flex items-center justify-center p-4 bg-slate-950/50 backdrop-blur-sm"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl border border-slate-200">
        <div className="flex items-center justify-between border-b border-slate-100 pb-3 mb-4">
          <h3 className="text-sm font-bold text-slate-900">Update Status</h3>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 transition"
          >
            <XCircle className="h-5 w-5" />
          </button>
        </div>

        <p className="mb-3 text-xs text-slate-500">
          {courier.customerName || courier.name || "This courier record"}
          {productLabel ? ` — ${productLabel}` : courier.productName ? ` — ${courier.productName}` : ""}
        </p>

        {isWaiting && (
          <div className="mb-3 rounded-lg border border-orange-200 bg-orange-50/60 p-3 text-xs text-orange-800">
            <span className="font-semibold">{STATUS_LABEL.WAITING_FOR_STOCK}</span> — {STATUS_HELPER.WAITING_FOR_STOCK} This
            shipment can't be advanced manually until then.
          </div>
        )}

        <fieldset disabled={isWaiting} className="space-y-2 disabled:opacity-50">
          {SELECTABLE_STATUSES.map((value) => {
            const locked = !isAdmin && isBackward(value);
            return (
            <label
              key={value}
              title={locked ? "Only Admin can move a courier status backward" : undefined}
              className={`flex items-start gap-2 rounded-lg border p-3 transition ${isWaiting || locked ? "cursor-not-allowed opacity-50" : "cursor-pointer"} ${
                status === value ? "border-[#3d6fe0] bg-blue-50/60" : "border-slate-200 hover:bg-slate-50"
              }`}
            >
              <input
                type="radio"
                name="courier-status"
                value={value}
                checked={status === value}
                disabled={locked}
                onChange={() => {
                  setStatus(value);
                  setConfirmingNoRestore(false);
                }}
                className="mt-0.5 h-4 w-4 border-slate-300 text-[#3d6fe0] focus:ring-[#3d6fe0]"
              />
              <span className="text-xs text-slate-700">
                <span className="font-semibold">{STATUS_LABEL[value]}</span>
                <br />
                {STATUS_HELPER[value]}
              </span>
            </label>
            );
          })}
        </fieldset>

        {confirmingNoRestore && (
          <div className="mt-3 flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              <span className="font-semibold">Stock won't be restored.</span> Use Cancel or Return for that. Click{" "}
              <span className="font-semibold">Move back anyway</span> to change only the status.
            </span>
          </div>
        )}

        {canMarkDeliveryFailed && (
          <div className="mt-3 rounded-lg border border-rose-200 bg-rose-50/50 p-3 text-xs">
            {!showDeliveryFailed ? (
              <button
                type="button"
                onClick={() => setShowDeliveryFailed(true)}
                className="font-semibold text-rose-700 hover:underline"
              >
                Delivery failed? Bring the goods back to stock
              </button>
            ) : (
              <>
                <p className="mb-2 text-slate-700">
                  Stock comes back and stays reserved for this sale (same serials). The shipment goes back to{" "}
                  <span className="font-semibold">Pending</span> so it can be sent again.
                </p>
                <textarea
                  value={deliveryFailedReason}
                  onChange={(e) => setDeliveryFailedReason(e.target.value)}
                  rows={2}
                  maxLength={500}
                  placeholder="Reason (optional), e.g. customer not available"
                  className="w-full rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs focus:border-rose-400 focus:outline-none resize-none"
                />
                <div className="mt-2 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowDeliveryFailed(false)}
                    className="rounded-lg border border-slate-200 px-3 py-1.5 font-semibold text-slate-700 hover:bg-white"
                  >
                    Back
                  </button>
                  <button
                    type="button"
                    disabled={isDeliveryFailedSubmitting}
                    onClick={() => onDeliveryFailed?.(deliveryFailedReason.trim())}
                    className="rounded-lg bg-rose-600 px-3 py-1.5 font-bold text-white hover:bg-rose-700 disabled:opacity-50"
                  >
                    {isDeliveryFailedSubmitting ? "Saving..." : "Confirm delivery failed"}
                  </button>
                </div>
              </>
            )}
          </div>
        )}

        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={isSubmitting || isWaiting}
            onClick={handleSave}
            className={`rounded-lg px-4 py-2 text-xs font-bold text-white disabled:opacity-50 ${
              confirmingNoRestore ? "bg-amber-600 hover:bg-amber-700" : "bg-[#3d6fe0] hover:bg-[#3162d2]"
            }`}
          >
            {isSubmitting ? "Saving..." : confirmingNoRestore ? "Move back anyway" : "Save Status"}
          </button>
        </div>
      </div>
    </div>
  );
};

export default CourierStatusModal;
