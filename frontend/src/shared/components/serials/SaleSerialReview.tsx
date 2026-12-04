import { useState } from "react";
import { useMutation, useQuery, useQueryClient, type Query } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { CheckCircle2, Loader2, PackageSearch, Replace, ShieldCheck } from "lucide-react";
import saleService, { type SaleSerialLine, type SaleSerialUnit } from "@/services/sells.service";
import AutoPickedBadge from "./AutoPickedBadge";
import useCanEditSerials from "./useCanEditSerials";

interface ApiErrorLike {
  response?: { data?: { message?: string } };
  message?: string;
}

interface SaleSerialReviewProps {
  saleId: number;
  /** Only show these lines (e.g. the courier row being edited). Default: every serialized line. */
  saleItemIds?: number[];
  /** Render nothing when the sale has no serialized lines (for embedding in a detail view). */
  hideWhenEmpty?: boolean;
  /** Section title, shown only when there is something to show. */
  heading?: string;
}

// Everything that shows which unit is on a sale, or stock counts derived from it. Realtime events
// refresh these for other browsers; this refreshes them immediately for the user who acted.
const AFFECTED_ROOTS = new Set([
  "sale-serials",
  "sale-detail",
  "sells",
  "serial-review-count",
  "products",
  "product-detail",
  "product-autocomplete",
  "serial-lookup",
  "serial-detail",
  "serial-sale-lines",
  "couriers",
  "courier-serials",
  "courier-view-serials",
]);

const errorMessage = (err: ApiErrorLike, fallback: string) => err.response?.data?.message || err.message || fallback;

const formatDate = (value: string | null) => (value ? new Date(value).toLocaleDateString("en-IN") : "");

/**
 * Serial review for one sale: shows every serialized line's units, flags auto-picked ones, and
 * lets Sales/Courier staff Confirm an auto-picked serial, Change it to another available unit, or
 * Fill shipped units that have no serial. Used in Sale detail, the Courier edit modal and the
 * Products unit view (via SerialReviewModal).
 */
const SaleSerialReview = ({ saleId, saleItemIds, hideWhenEmpty = false, heading }: SaleSerialReviewProps) => {
  const canEdit = useCanEditSerials();
  const { data, isLoading, isError } = useQuery({
    queryKey: ["sale-serials", saleId],
    queryFn: () => saleService.getSaleSerials(saleId),
    select: (res) => res.data.data,
  });

  const lines = (data?.lines ?? []).filter((l) => !saleItemIds || saleItemIds.includes(l.saleItemId));

  if (isLoading) {
    if (hideWhenEmpty) return null;
    return (
      <div className="flex items-center gap-2 py-3 text-xs text-slate-500">
        <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading serial numbers…
      </div>
    );
  }
  if (isError) return <p className="py-2 text-xs text-rose-600">Couldn't load serial numbers for this sale.</p>;
  if (lines.length === 0) {
    return hideWhenEmpty ? null : <p className="py-2 text-xs text-slate-500">No serial-number products on this sale.</p>;
  }

  return (
    <div className="space-y-3">
      {heading && <h4 className="text-xs font-bold uppercase tracking-wide text-slate-500">{heading}</h4>}
      {lines.map((line) => (
        <SerialLine key={line.saleItemId} saleId={saleId} line={line} canEdit={canEdit} />
      ))}
    </div>
  );
};

const SerialLine = ({ saleId, line, canEdit }: { saleId: number; line: SaleSerialLine; canEdit: boolean }) => {
  const queryClient = useQueryClient();
  const [fillId, setFillId] = useState<string>("");

  const refresh = () =>
    queryClient.invalidateQueries({
      predicate: (q: Query) => typeof q.queryKey[0] === "string" && AFFECTED_ROOTS.has(q.queryKey[0]),
    });

  const fillMutation = useMutation({
    mutationFn: (serialUnitId: number) => saleService.fillSaleSerials(saleId, line.saleItemId, [serialUnitId]),
    onSuccess: (res) => {
      toast.success(res.data?.message || "Serial added");
      setFillId("");
      refresh();
    },
    onError: (err: ApiErrorLike) => {
      toast.error(errorMessage(err, "Failed to add serial"));
      refresh();
    },
  });

  const shipped = Math.max(0, line.fulfilledQuantity - line.returnedQuantity);
  // A chosen unit can be taken by someone else between renders; never submit a stale choice.
  const fillChoice = line.available.some((u) => String(u.id) === fillId) ? fillId : "";

  return (
    <div className="rounded-lg border border-slate-200 bg-white p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs font-bold text-slate-800">{line.productName}</div>
        <div className="text-[11px] text-slate-500">
          Qty {line.quantity}
          {shipped > 0 && ` · ${shipped} shipped`}
          {line.allocatedQuantity > 0 && ` · ${line.allocatedQuantity} reserved`}
        </div>
      </div>

      {line.units.length > 0 ? (
        <ul className="mt-2 divide-y divide-slate-100">
          {line.units.map((unit) => (
            <SerialUnitRow key={unit.id} saleId={saleId} line={line} unit={unit} canEdit={canEdit} onChanged={refresh} />
          ))}
        </ul>
      ) : (
        line.serialShortfall === 0 && <p className="mt-2 text-[11px] text-slate-500">No serial numbers assigned yet.</p>
      )}

      {line.serialShortfall > 0 && (
        <div className="mt-2 rounded-md border border-amber-200 bg-amber-50/70 p-2">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-amber-900">
            <PackageSearch className="h-3.5 w-3.5" />
            {line.serialShortfall} shipped unit{line.serialShortfall > 1 ? "s" : ""} without a serial number
          </div>
          <p className="mt-0.5 text-[11px] text-amber-800">
            No serial was in stock when this went out. {line.serialShortfall > 1 ? "These units still count" : "It still counts"} against
            stock until you pick the serial that actually went out.
          </p>
          {canEdit &&
            (line.available.length > 0 ? (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <select
                  value={fillChoice}
                  onChange={(e) => setFillId(e.target.value)}
                  className="min-w-40 rounded-md border border-slate-300 bg-white px-2 py-1 text-xs"
                >
                  <option value="">Select serial…</option>
                  {line.available.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.serialNumber}
                      {u.purchaseDate ? ` (bought ${formatDate(u.purchaseDate)})` : ""}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={!fillChoice || fillMutation.isPending}
                  onClick={() => fillMutation.mutate(Number(fillChoice))}
                  className="inline-flex items-center gap-1 rounded-md bg-amber-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
                >
                  {fillMutation.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <CheckCircle2 className="h-3 w-3" />}
                  Add serial
                </button>
              </div>
            ) : (
              <p className="mt-1.5 text-[11px] font-medium text-amber-900">
                No serial of this product is in stock. Receive the unit in Products first, then add it here.
              </p>
            ))}
        </div>
      )}
    </div>
  );
};

const SerialUnitRow = ({
  saleId,
  line,
  unit,
  canEdit,
  onChanged,
}: {
  saleId: number;
  line: SaleSerialLine;
  unit: SaleSerialUnit;
  canEdit: boolean;
  onChanged: () => void;
}) => {
  const [changing, setChanging] = useState(false);
  const [newId, setNewId] = useState<string>("");
  const choice = line.available.some((u) => String(u.id) === newId) ? newId : "";

  const confirmMutation = useMutation({
    mutationFn: () => saleService.confirmSaleSerial(saleId, line.saleItemId, unit.id),
    onSuccess: (res) => {
      toast.success(res.data?.message || "Serial confirmed");
      onChanged();
    },
    onError: (err: ApiErrorLike) => toast.error(errorMessage(err, "Failed to confirm serial")),
  });
  const swapMutation = useMutation({
    mutationFn: (newSerialUnitId: number) => saleService.swapSaleSerial(saleId, line.saleItemId, unit.id, newSerialUnitId),
    onSuccess: (res) => {
      toast.success(res.data?.message || "Serial changed");
      setChanging(false);
      setNewId("");
      onChanged();
    },
    onError: (err: ApiErrorLike) => {
      toast.error(errorMessage(err, "Failed to change serial"));
      onChanged();
    },
  });

  return (
    <li className="py-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-xs font-semibold text-slate-800">{unit.serialNumber}</span>
        <span className="text-[10px] uppercase tracking-wide text-slate-400">{unit.status === "SOLD" ? "Sold" : "Reserved"}</span>
        {unit.autoPicked ? (
          <AutoPickedBadge compact />
        ) : (
          unit.confirmedAt && (
            <span className="inline-flex items-center gap-0.5 text-[10px] text-emerald-700">
              <ShieldCheck className="h-3 w-3" />
              Confirmed{unit.confirmedBy?.name ? ` by ${unit.confirmedBy.name}` : ""}
            </span>
          )
        )}
        {canEdit && !changing && (
          <div className="ml-auto flex items-center gap-1.5">
            {unit.autoPicked && (
              <button
                type="button"
                disabled={confirmMutation.isPending}
                onClick={() => confirmMutation.mutate()}
                className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 hover:bg-emerald-100 disabled:opacity-50"
              >
                {confirmMutation.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <CheckCircle2 className="h-3 w-3" />}
                Confirm serial
              </button>
            )}
            <button
              type="button"
              onClick={() => setChanging(true)}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
            >
              <Replace className="h-3 w-3" />
              Change serial
            </button>
          </div>
        )}
      </div>
      {unit.autoPicked && unit.autoPickedAt && (
        <p className="mt-0.5 text-[10px] text-slate-400">
          Picked {formatDate(unit.autoPickedAt)} by {unit.autoPickedBy?.name || "the system"} — oldest unit in stock
        </p>
      )}
      {changing && (
        <div className="mt-1.5 flex flex-wrap items-center gap-2">
          {line.available.length > 0 ? (
            <>
              <select
                value={choice}
                onChange={(e) => setNewId(e.target.value)}
                className="min-w-40 rounded-md border border-slate-300 bg-white px-2 py-1 text-xs"
              >
                <option value="">Replace with…</option>
                {line.available.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.serialNumber}
                    {u.purchaseDate ? ` (bought ${formatDate(u.purchaseDate)})` : ""}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={!choice || swapMutation.isPending}
                onClick={() => swapMutation.mutate(Number(choice))}
                className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {swapMutation.isPending && <Loader2 className="h-3 w-3 animate-spin" />}
                Save
              </button>
            </>
          ) : (
            <span className="text-[11px] text-slate-500">No other serial of this product is in stock.</span>
          )}
          <button
            type="button"
            onClick={() => {
              setChanging(false);
              setNewId("");
            }}
            className="rounded-md px-2 py-1 text-xs text-slate-500 hover:bg-slate-100"
          >
            Cancel
          </button>
          <span className="w-full text-[10px] text-slate-400">{unit.serialNumber} goes back into stock.</span>
        </div>
      )}
    </li>
  );
};

export default SaleSerialReview;
