import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { PackagePlus, XCircle } from "lucide-react";
import productService from "@/services/product.service";
import inventoryService, {
  type AddHistoricalSerialsPayload,
  type AddHistoricalSerialsResult,
} from "@/services/inventory.service";

interface ApiErrorLike {
  response?: { data?: { message?: string } };
  message?: string;
}

interface HistoricalSerialRowValues {
  serialNumber: string;
  customerName: string;
  date: string;
}

const EMPTY_ROW: HistoricalSerialRowValues = { serialNumber: "", customerName: "", date: "" };

/**
 * Standalone module for backfilling old paper/pre-system serial records — separate from the
 * normal Products flow since it's a different kind of entry (already-completed history, not a
 * current purchase). Deliberately minimal: just serial number + customer name + optional date,
 * no price or invoice. Status is always SOLD or RETURNED, never AVAILABLE — Receive Stock
 * (on the Products page) is what adds units actually in hand.
 */
const AddHistoricalSerials = () => {
  const queryClient = useQueryClient();
  const [productId, setProductId] = useState<number | "">("");
  const [status, setStatus] = useState<"SOLD" | "RETURNED">("SOLD");
  const [rows, setRows] = useState<HistoricalSerialRowValues[]>([{ ...EMPTY_ROW }]);
  const [result, setResult] = useState<AddHistoricalSerialsResult | null>(null);

  const { data: productsResponse, isLoading: isLoadingProducts } = useQuery({
    queryKey: ["products", "serialized-active-for-historical"],
    queryFn: () => productService.getProducts({ productType: "SERIALIZED", status: "active", limit: 500 }),
  });
  const products = productsResponse?.data?.data || [];

  const mutation = useMutation({
    mutationFn: (payload: AddHistoricalSerialsPayload) => inventoryService.addHistoricalSerials(payload),
    onSuccess: (res) => {
      toast.success(res.data?.message || "Historical records added");
      queryClient.invalidateQueries({ queryKey: ["products"] });
      if (productId) queryClient.invalidateQueries({ queryKey: ["product-detail", productId] });
      setResult(res.data?.data || null);
      setRows([{ ...EMPTY_ROW }]);
    },
    onError: (err: ApiErrorLike) => {
      toast.error(err.response?.data?.message || err.message || "Failed to add historical records");
    },
  });

  const updateRow = (idx: number, patch: Partial<HistoricalSerialRowValues>) =>
    setRows((prev) => prev.map((r, i) => (i === idx ? { ...r, ...patch } : r)));
  const addRow = () => setRows((prev) => [...prev, { ...EMPTY_ROW }]);
  const removeRow = (idx: number) => setRows((prev) => (prev.length > 1 ? prev.filter((_, i) => i !== idx) : prev));

  const handleSubmit = () => {
    if (!productId) {
      toast.error("Select a product first");
      return;
    }
    const cleaned = rows
      .map((r) => ({ serialNumber: r.serialNumber.trim(), customerName: r.customerName.trim(), date: r.date || undefined }))
      .filter((r) => r.serialNumber);
    if (cleaned.length === 0) {
      toast.error("Enter at least one serial number");
      return;
    }
    setResult(null);
    mutation.mutate({ productId, status, rows: cleaned });
  };

  return (
    <div className="p-4 sm:p-6 max-w-2xl mx-auto">
      <div className="flex items-center gap-2 mb-1">
        <PackagePlus className="h-5 w-5 text-[#3d6fe0]" />
        <h1 className="text-lg font-bold text-slate-900">Add Historical Record</h1>
      </div>
      <p className="text-xs text-slate-500 mb-5">
        Backfill old paper/pre-system serial numbers — just who had it and (optionally) when. No price or invoice.
      </p>

      <div className="rounded-2xl bg-white p-5 shadow-sm border border-slate-200 space-y-4">
        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">Product *</label>
          <select
            value={productId}
            onChange={(e) => setProductId(e.target.value ? Number(e.target.value) : "")}
            className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 focus:border-[#3d6fe0] focus:bg-white focus:outline-none"
          >
            <option value="">{isLoadingProducts ? "Loading products..." : "-- Select a serialized product --"}</option>
            {products.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <p className="mt-1 text-[11px] text-slate-400">Only serialized products are listed — this tool tracks individual serial numbers.</p>
        </div>

        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">Status *</label>
          <div className="flex gap-2">
            {(["SOLD", "RETURNED"] as const).map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setStatus(s)}
                className={`flex-1 rounded-lg border px-3 py-2 text-xs font-semibold transition ${
                  status === s ? "border-[#3d6fe0] bg-[#3d6fe0]/10 text-[#3d6fe0]" : "border-slate-200 text-slate-600 hover:bg-slate-50"
                }`}
              >
                {s === "SOLD" ? "Sold" : "Returned"}
              </button>
            ))}
          </div>
          <p className="mt-1 text-[11px] text-slate-400">Applies to every row below. Use Receive Stock (on Products) instead to add units actually in hand.</p>
        </div>

        <div className="space-y-2">
          <p className="text-xs font-semibold text-slate-700">Serial Numbers</p>
          {rows.map((row, idx) => (
            <div key={idx} className="grid grid-cols-[1.2fr_1.2fr_1fr_auto] gap-1.5 items-start">
              <input
                type="text"
                value={row.serialNumber}
                onChange={(e) => updateRow(idx, { serialNumber: e.target.value })}
                placeholder="Serial number *"
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs text-slate-900 font-mono focus:border-[#3d6fe0] focus:bg-white focus:outline-none"
              />
              <input
                type="text"
                value={row.customerName}
                onChange={(e) => updateRow(idx, { customerName: e.target.value })}
                placeholder="Customer name"
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs text-slate-900 focus:border-[#3d6fe0] focus:bg-white focus:outline-none"
              />
              <input
                type="date"
                value={row.date}
                onChange={(e) => updateRow(idx, { date: e.target.value })}
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2 py-2 text-xs text-slate-900 focus:border-[#3d6fe0] focus:bg-white focus:outline-none"
              />
              <button
                type="button"
                onClick={() => removeRow(idx)}
                disabled={rows.length === 1}
                className="rounded-lg p-2 text-slate-400 hover:bg-rose-50 hover:text-rose-500 disabled:opacity-30 disabled:hover:bg-transparent transition"
              >
                <XCircle className="h-4 w-4" />
              </button>
            </div>
          ))}
          <button type="button" onClick={addRow} className="text-[11px] font-semibold text-[#3d6fe0] hover:text-[#3162d2]">
            + Add another row
          </button>
        </div>

        {result && (
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-[11px] space-y-1">
            <p className="font-semibold text-emerald-600">{result.created.length} added</p>
            {result.skipped.length > 0 && (
              <div className="text-amber-600">
                <p className="font-semibold">{result.skipped.length} skipped:</p>
                <ul className="list-disc pl-4">
                  {result.skipped.map((s, i) => (
                    <li key={i}>
                      {s.serialNumber || "(blank)"} — {s.reason}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        <div className="flex items-center justify-end pt-3 border-t border-slate-100">
          <button
            type="button"
            onClick={handleSubmit}
            disabled={mutation.isPending}
            className="rounded-lg bg-[#3d6fe0] px-5 py-2 text-xs font-semibold text-white shadow hover:bg-[#3162d2] disabled:opacity-50 transition"
          >
            {mutation.isPending ? "Saving..." : "Add Records"}
          </button>
        </div>
      </div>
    </div>
  );
};

export default AddHistoricalSerials;
