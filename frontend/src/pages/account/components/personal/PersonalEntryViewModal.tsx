import type { ReactNode } from "react";
import { X } from "lucide-react";
import type { PersonalEntry } from "@/services/personal.service";
import { PAYMENT_METHOD_LABEL } from "@/shared/constants/paymentMethod";
import { formatDateTime, formatDisplayDate } from "@/shared/utils/date";
import { formatPhoneDisplay } from "@/shared/utils/phone";

const formatCurrency = (amount: number | string) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 }).format(Number(amount) || 0);

const Row = ({ label, value }: { label: string; value?: ReactNode }) => (
  <div className="grid grid-cols-3 gap-3 py-2 text-sm">
    <dt className="text-xs font-semibold uppercase tracking-wide text-slate-400">{label}</dt>
    <dd className="col-span-2 wrap-break-word text-slate-800">
      {value === undefined || value === null || value === "" ? <span className="text-slate-300">—</span> : value}
    </dd>
  </div>
);

/** Read-only details of one Personal entry. */
const PersonalEntryViewModal = ({ entry, onClose }: { entry: PersonalEntry; onClose: () => void }) => (
  <div
    className="fixed inset-0 z-70 flex items-center justify-center p-4 bg-slate-950/50 backdrop-blur-sm"
    onClick={(e) => {
      if (e.target === e.currentTarget) onClose();
    }}
  >
    <div className="w-full max-w-lg rounded-2xl bg-white p-5 shadow-2xl border border-slate-200">
      <div className="mb-2 flex items-start justify-between gap-3">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-wider text-violet-600">
            Personal {entry.entryType === "INCOME" ? "Income" : "Expense"}
          </p>
          <h3 className="text-lg font-bold text-slate-900">{formatCurrency(entry.amount)}</h3>
        </div>
        <button type="button" onClick={onClose} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100" title="Close">
          <X className="h-5 w-5" />
        </button>
      </div>
      <dl className="divide-y divide-slate-100">
        <Row label="Date" value={formatDisplayDate(entry.entryDate)} />
        <Row label="Original type" value={entry.entryType === "INCOME" ? "Income" : "Expense"} />
        <Row label="Category" value={entry.category} />
        <Row label="Party" value={entry.party} />
        <Row label="Phone" value={entry.partyPhone ? formatPhoneDisplay(entry.partyPhone) : null} />
        <Row label="Product" value={entry.productName} />
        <Row
          label="Payment"
          value={[entry.paymentMethod ? PAYMENT_METHOD_LABEL[entry.paymentMethod] ?? entry.paymentMethod : null, entry.bank]
            .filter(Boolean)
            .join(" · ")}
        />
        <Row label="Notes" value={entry.description} />
        <Row label="Reason (Personal)" value={entry.personalNote} />
        <Row
          label="Moved on"
          value={`${formatDateTime(entry.personalMarkedAt) ?? ""}${entry.personalMarker ? ` by ${entry.personalMarker.name}` : ""}`}
        />
        <Row label="Created by" value={entry.creator?.name} />
      </dl>
    </div>
  </div>
);

export default PersonalEntryViewModal;
