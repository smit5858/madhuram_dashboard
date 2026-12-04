import { XCircle } from "lucide-react";
import type { SaleData } from "@/services/sells.service";
import { formatDateTime } from "@/shared/utils/date";

const formatINR = (value: number | string | null | undefined) =>
  `₹${Number(value || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

/** One-line summary: "Cancelled by {name} on {date} — {reason} — Restocked: Yes/No". */
const getCancellationSummary =(sale: SaleData): string => {
  const by = sale.canceller?.name || "Unknown";
  const on = formatDateTime(sale.cancelledAt ?? null) || "—";
  const restocked = sale.restocked === null || sale.restocked === undefined ? "—" : sale.restocked ? "Yes" : "No";
  return `Cancelled by ${by} on ${on} — ${sale.cancelReason || "No reason recorded"} — Restocked: ${restocked}`;
};

/** Sells-table badge for a cancelled sale; the native tooltip carries the full cancellation summary. */
export const CancelledSaleBadge = ({ sale }: { sale: SaleData }) => (
  <span
    title={getCancellationSummary(sale)}
    className="mt-1 inline-flex w-fit cursor-help items-center gap-1 rounded bg-rose-50 px-1.5 py-0.5 text-[10px] font-bold text-rose-700 border border-rose-100"
  >
    <XCircle className="h-3 w-3" /> Cancelled
  </span>
);

/** Detail-modal block: who/when/why/restocked plus what was removed from courier and accounts. */
const SaleCancellationDetails = ({ sale }: { sale: SaleData }) => {
  if (sale.status !== "CANCELLED") return null;
  const log = sale.cancellationLogs?.[0];
  const accounts = log?.accountsSnapshot;
  const couriers = log?.courierSnapshot || [];
  const stockChanges = log?.stockChanges || [];

  return (
    <div className="rounded-xl border border-rose-200 bg-rose-50/60 p-3 text-xs text-slate-700">
      <p className="font-bold text-rose-700 mb-1">Cancelled</p>
      <p>{getCancellationSummary(sale)}</p>

      {log && (
        <ul className="mt-2 list-disc pl-4 space-y-0.5">
          <li>
            Courier:{" "}
            {couriers.length === 0
              ? "no entries"
              : `${couriers.length} entr${couriers.length === 1 ? "y" : "ies"} removed (${couriers
                  .map((c) => [c.courierName, c.trackId ? `AWB ${c.trackId}` : null, c.status].filter(Boolean).join(" · "))
                  .join("; ")})`}
          </li>
          {accounts && (
            <li>
              Accounts: removed {formatINR(accounts.removedIncomeTotal)} income
              {accounts.removedReceivable > 0 ? ` and ${formatINR(accounts.removedReceivable)} receivable` : ""}
              {accounts.refundCreditAmount > 0 && accounts.refundCreditEntryId
                ? `; ${formatINR(accounts.refundCreditAmount)} added as customer credit`
                : ""}
              {accounts.refundDueWithoutCustomer > 0 ? `; ${formatINR(accounts.refundDueWithoutCustomer)} refund due (no customer linked)` : ""}
            </li>
          )}
          {stockChanges.length > 0 && (
            <li>
              Stock:{" "}
              {stockChanges
                .map((c) =>
                  c.skipped
                    ? `${c.name || `Product #${c.productId}`} skipped (${c.reason})`
                    : `${c.name}: ${c.before} → ${c.after}${c.writtenOffQty ? ` (${c.writtenOffQty} written off)` : ""}`
                )
                .join("; ")}
            </li>
          )}
          {log.externalCourierCancelStatus === "FAILED" && (
            <li className="text-amber-700 font-semibold">External courier cancellation failed — cancel manually on the courier portal.</li>
          )}
        </ul>
      )}
    </div>
  );
};

export default SaleCancellationDetails;
