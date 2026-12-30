import { useState } from "react";
import { useMutation, useQuery, useQueryClient, type Query } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { CheckCircle2, Loader2, Undo2 } from "lucide-react";
import saleService, { type PendingReturn, type ReceiveReturnPayload } from "@/services/sells.service";
import { blurNumberInputOnWheel } from "@/shared/utils/input";
import useCanEditSerials from "./serials/useCanEditSerials";

interface ApiErrorLike {
  response?: { data?: { message?: string } };
  message?: string;
}

// Everything that shows stock, serial status or the courier row of the product that came back.
const AFFECTED_ROOTS = new Set([
  "pending-returns",
  "sale-serials",
  "sale-detail",
  "sells",
  "products",
  "product-detail",
  "product-autocomplete",
  "serial-lookup",
  "serial-detail",
  "serial-sale-lines",
  "couriers",
  "courier-serials",
  "courier-view-serials",
  "courier-view-siblings",
]);

/** Small marker for a product removed from a sale after dispatch that isn't back in the office yet. */
export const ReturnPendingBadge = ({ quantity }: { quantity?: number }) =>
  quantity && quantity > 0 ? (
    <span
      className="inline-flex items-center gap-1 rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] font-bold text-amber-700 whitespace-nowrap"
      title="Returned or exchanged after dispatch. Stock is added back when it's marked as received."
    >
      <Undo2 className="h-3 w-3" /> Return pending ×{quantity}
    </span>
  ) : null;

/**
 * Products removed from or swapped on a sale after dispatch that still have to come back. Sales or
 * Courier staff mark them as received here, which is what puts the stock back. Used in Sale detail
 * and the Courier view modal; renders nothing when the sale has none.
 */
const PendingReturns = ({ saleId }: { saleId: number }) => {
  const canEdit = useCanEditSerials();
  const { data: lines = [], isError } = useQuery({
    queryKey: ["pending-returns", saleId],
    queryFn: () => saleService.getPendingReturns(saleId),
    select: (res) => res.data.data,
  });

  if (isError) return <p className="py-2 text-xs text-rose-600">Couldn't load pending returns for this sale.</p>;
  if (lines.length === 0) return null;

  return (
    <div className="space-y-2">
      <h4 className="text-xs font-bold uppercase tracking-wide text-slate-500">Waiting to come back</h4>
      {lines.map((line) => (
        // Remounts after a partial receive so the quantity and serial choices start fresh.
        <PendingReturnLine key={`${line.saleItemId}-${line.pendingQuantity}`} saleId={saleId} line={line} canEdit={canEdit} />
      ))}
    </div>
  );
};

const PendingReturnLine = ({ saleId, line, canEdit }: { saleId: number; line: PendingReturn; canEdit: boolean }) => {
  const queryClient = useQueryClient();
  const [quantity, setQuantity] = useState(String(line.pendingQuantity));
  const [serialIds, setSerialIds] = useState<number[]>(line.serialUnits.length === 1 ? [line.serialUnits[0].id] : []);
  const [damaged, setDamaged] = useState(false);

  const receiveMutation = useMutation({
    mutationFn: (payload: ReceiveReturnPayload) => saleService.receiveReturnedItem(saleId, line.saleItemId, payload),
    onSuccess: (res) => toast.success(res.data?.message || "Marked as received"),
    onError: (err: ApiErrorLike) => toast.error(err.response?.data?.message || err.message || "Failed to mark as received"),
    onSettled: () =>
      queryClient.invalidateQueries({
        predicate: (q: Query) => typeof q.queryKey[0] === "string" && AFFECTED_ROOTS.has(q.queryKey[0]),
      }),
  });

  // A serial can be received by someone else between renders; never submit a stale choice.
  const chosenIds = serialIds.filter((id) => line.serialUnits.some((u) => u.id === id));
  const qty = Number(quantity);
  const isValid = line.isSerialized ? chosenIds.length > 0 : Number.isInteger(qty) && qty >= 1 && qty <= line.pendingQuantity;

  return (
    <div className="rounded-lg border border-amber-200 bg-amber-50/60 p-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-bold text-slate-800">{line.productName}</span>
        <ReturnPendingBadge quantity={line.pendingQuantity} />
      </div>
      <p className="mt-0.5 text-[11px] text-slate-500">
        {line.replacedBy.length > 0
          ? `Exchange return, sent instead: ${line.replacedBy.map((p) => `${p.productName || "another product"} ×${p.quantity}`).join(", ")}`
          : "Return"}
        {line.removedAt && ` on ${new Date(line.removedAt).toLocaleDateString("en-IN")}`}
        {line.removedBy && ` by ${line.removedBy}`}
      </p>

      {canEdit && (
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2">
          {line.isSerialized ? (
            line.serialUnits.map((unit) => (
              <label key={unit.id} className="inline-flex items-center gap-1.5 font-mono font-semibold text-slate-800">
                <input
                  type="checkbox"
                  checked={chosenIds.includes(unit.id)}
                  onChange={(e) =>
                    setSerialIds((prev) => (e.target.checked ? [...prev, unit.id] : prev.filter((id) => id !== unit.id)))
                  }
                />
                {unit.serialNumber}
              </label>
            ))
          ) : (
            <label className="inline-flex items-center gap-1.5 text-slate-600">
              Qty
              <input
                type="number"
                min="1"
                max={line.pendingQuantity}
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
                onWheel={blurNumberInputOnWheel}
                className="w-16 rounded-md border border-slate-300 bg-white px-2 py-1 text-xs"
              />
            </label>
          )}
          <select
            aria-label="Condition"
            value={damaged ? "damaged" : "good"}
            onChange={(e) => setDamaged(e.target.value === "damaged")}
            className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs"
          >
            <option value="good">Good: add to stock</option>
            <option value="damaged">Damaged: don't add to stock</option>
          </select>
          <button
            type="button"
            disabled={!isValid || receiveMutation.isPending}
            onClick={() => receiveMutation.mutate({ ...(line.isSerialized ? { serialUnitIds: chosenIds } : { quantity: qty }), damaged })}
            className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
          >
            {receiveMutation.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <CheckCircle2 className="h-3 w-3" />}
            Mark as received
          </button>
        </div>
      )}
    </div>
  );
};

export default PendingReturns;
