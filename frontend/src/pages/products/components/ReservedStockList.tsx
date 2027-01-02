import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { AxiosError } from "axios";
import toast from "react-hot-toast";
import { Lock, XCircle } from "lucide-react";
import inventoryService from "@/services/inventory.service";
import type { ReservedLine } from "@/services/product.service";
import { STATUS_BADGE_CLASS, STATUS_LABEL } from "@/shared/constants/courierStatus";
import { formatDisplayDate } from "@/shared/utils/date";

interface ReservedStockListProps {
  productName: string;
  isSerialized: boolean;
  reservations: ReservedLine[];
  /** Products "update" permission — hides the Free action (the backend enforces it). */
  canFree: boolean;
}

// Everything freeing a reservation changes: stock/serials, the order's status and its courier row.
const AFFECTED_QUERY_ROOTS = [
  "products",
  "product-detail",
  "product-autocomplete",
  "serial-sale-lines",
  "serial-lookup",
  "serial-detail",
  "sells",
  "sale-detail",
  "couriers",
  "courier-serials",
  "courier-view-serials",
  "courier-view-siblings",
  "courier-edit-sale-detail",
];

/** Product detail: which orders hold this product's reserved stock, with a confirmed "Free" per order. */
const ReservedStockList = ({ productName, isSerialized, reservations, canFree }: ReservedStockListProps) => {
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState<ReservedLine | null>(null);
  const totalReserved = reservations.reduce((sum, r) => sum + r.quantity, 0);

  const refresh = () => {
    for (const root of AFFECTED_QUERY_ROOTS) queryClient.invalidateQueries({ queryKey: [root] });
  };

  const freeMutation = useMutation({
    mutationFn: (saleItemId: number) => inventoryService.freeReservation(saleItemId),
    onSuccess: (res) => {
      toast.success(res.data?.message || "Reserved stock freed");
      setConfirming(null);
      refresh();
    },
    onError: (err: AxiosError<{ message?: string }>) => {
      toast.error(err.response?.data?.message || err.message || "Failed to free reserved stock");
      // The order may have moved on (dispatched, cancelled) since the list was loaded.
      setConfirming(null);
      refresh();
    },
  });

  const closeConfirm = () => {
    if (!freeMutation.isPending) setConfirming(null);
  };

  return (
    <div className="rounded-xl bg-slate-50 p-4 border border-slate-100">
      <div className="flex items-center gap-2 text-slate-500 font-medium mb-2">
        <Lock className="h-3.5 w-3.5" /> Reserved For ({totalReserved} pc)
      </div>
      <div className="max-h-72 overflow-auto">
        <table className="w-full text-left text-[11px]">
          <thead className="text-slate-400 uppercase tracking-wide sticky top-0 bg-slate-50">
            <tr>
              <th className="py-1.5 pr-3 whitespace-nowrap">Customer</th>
              <th className="py-1.5 pr-3 whitespace-nowrap">Invoice</th>
              <th className="py-1.5 pr-3 whitespace-nowrap">Sale Date</th>
              <th className="py-1.5 pr-3 whitespace-nowrap">Qty</th>
              {isSerialized && <th className="py-1.5 pr-3 whitespace-nowrap">Serial No.</th>}
              <th className="py-1.5 pr-3 whitespace-nowrap">Courier</th>
              {canFree && <th className="py-1.5 whitespace-nowrap text-right">Action</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {reservations.map((r) => {
              const notPicked = r.quantity - r.serialNumbers.length;
              return (
                <tr key={r.saleItemId}>
                  <td className="py-1.5 pr-3 font-semibold text-slate-700">{r.customerName || "—"}</td>
                  <td className="py-1.5 pr-3 whitespace-nowrap">{r.invoiceNumber || "—"}</td>
                  <td className="py-1.5 pr-3 whitespace-nowrap">{r.saleDate ? formatDisplayDate(r.saleDate) : "—"}</td>
                  <td className="py-1.5 pr-3 whitespace-nowrap">{r.quantity}</td>
                  {isSerialized && (
                    <td className="py-1.5 pr-3">
                      {r.serialNumbers.length > 0 && (
                        <div className="font-mono text-slate-700 break-all">{r.serialNumbers.join(", ")}</div>
                      )}
                      {notPicked > 0 && <div className="italic text-slate-400">{notPicked} not selected yet</div>}
                    </td>
                  )}
                  <td className="py-1.5 pr-3 whitespace-nowrap">
                    {r.courierStatus ? (
                      <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${STATUS_BADGE_CLASS[r.courierStatus]}`}>
                        {STATUS_LABEL[r.courierStatus]}
                      </span>
                    ) : (
                      "—"
                    )}
                  </td>
                  {canFree && (
                    <td className="py-1.5 whitespace-nowrap text-right">
                      <button
                        type="button"
                        onClick={() => setConfirming(r)}
                        disabled={!r.canFree}
                        title={r.canFree ? "Free this reserved stock" : "Already gone Out for Delivery — can't be freed"}
                        className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-700 hover:bg-amber-100 transition disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        Free
                      </button>
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {confirming && (
        <div
          className="fixed inset-0 z-70 flex items-center justify-center p-4 bg-slate-950/50 backdrop-blur-sm"
          onClick={(e) => { if (e.target === e.currentTarget) closeConfirm(); }}
        >
          <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl border border-slate-200">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3 mb-4">
              <h3 className="text-sm font-bold text-slate-900">Free Reserved Stock</h3>
              <button
                type="button"
                onClick={closeConfirm}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 transition"
              >
                <XCircle className="h-5 w-5" />
              </button>
            </div>
            <p className="text-xs text-slate-600">
              Free <span className="font-semibold text-slate-800">{confirming.quantity} pc</span> of{" "}
              <span className="font-semibold text-slate-800">{productName}</span> reserved for{" "}
              <span className="font-semibold text-slate-800">{confirming.customerName || "this order"}</span>
              {confirming.invoiceNumber ? ` (${confirming.invoiceNumber})` : ""}?
            </p>
            {confirming.serialNumbers.length > 0 && (
              <p className="mt-2 text-xs text-slate-600 break-all">
                Serial No.: <span className="font-mono">{confirming.serialNumbers.join(", ")}</span>
              </p>
            )}
            <p className="mt-2 text-xs text-slate-500">
              The stock becomes Available for other sales. This order is not cancelled — it goes to Waiting for Stock
              and gets stock again when more is received.
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={closeConfirm}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={freeMutation.isPending}
                onClick={() => freeMutation.mutate(confirming.saleItemId)}
                className="rounded-lg bg-amber-600 px-4 py-2 text-xs font-bold text-white hover:bg-amber-700 disabled:opacity-50"
              >
                {freeMutation.isPending ? "Freeing..." : "Yes, Free Stock"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default ReservedStockList;
