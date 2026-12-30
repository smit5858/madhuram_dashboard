import type { ReactNode } from "react";
import {
  Boxes,
  Building2,
  Calendar,
  CalendarCheck,
  Clock,
  ExternalLink,
  FileText,
  Gift,
  Hash,
  IndianRupee,
  Layers,
  MapPin,
  Package,
  PackageSearch,
  Phone,
  Weight,
  XCircle,
} from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import courierService, { type CourierData } from "../../../services/courier.service";
import courierCompanyService, { buildTrackingLink } from "../../../services/courierCompany.service";
import saleService from "../../../services/sells.service";
import { STATUS_LABEL, SHIPMENT_TYPE_LABEL, STATUS_BADGE_CLASS } from "../../../shared/constants/courierStatus";
import { STOCK_STATUS_LABEL, STOCK_STATUS_BADGE_CLASS } from "../../../shared/constants/productStockStatus";
import { formatDateTime, formatDisplayDate } from "../../../shared/utils/date";
import { formatPhoneDisplay } from "../../../shared/utils/phone";
import PendingReturns from "../../../shared/components/PendingReturns";
import EntryTypeBadge from "../../../shared/components/EntryTypeBadge";
import CourierShareButton from "./CourierShareButton";

const Badge = ({ className, children }: { className: string; children: ReactNode }) => (
  <span className={`inline-flex items-center rounded-full px-2.5 py-1 text-xs font-semibold ${className}`}>
    {children}
  </span>
);

const DetailItem = ({
  icon: Icon,
  label,
  value,
  full = false,
}: {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  value?: ReactNode;
  full?: boolean;
}) => (
  <div className={`flex items-start gap-2.5 ${full ? "sm:col-span-2" : ""}`}>
    <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-white text-slate-400 ring-1 ring-slate-200">
      <Icon className="h-3.5 w-3.5" />
    </div>
    <div className="min-w-0">
      <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">{label}</div>
      <div className="mt-0.5 text-sm font-medium text-slate-800 wrap-break-word">
        {value === undefined || value === null || value === "" ? (
          <span className="font-normal text-slate-300">Not provided</span>
        ) : (
          value
        )}
      </div>
    </div>
  </div>
);

const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <div className="rounded-xl border border-slate-100 bg-slate-50/60 p-4">
    <div className="mb-3 text-[11px] font-bold uppercase tracking-wider text-slate-400">{title}</div>
    <div className="grid grid-cols-1 gap-x-4 gap-y-4 sm:grid-cols-2">{children}</div>
  </div>
);

interface CourierViewModalProps {
  courier: CourierData;
  onClose: () => void;
}

/** Read-only display of a courier record, plus (for sale-linked entries) the original order
 *  reference and every sibling shipment that came from the same sale — so it's immediately
 *  clear which products are available/shipping and which are still waiting on stock, even
 *  after a Ship Available Products split. */
const CourierViewModal = ({ courier, onClose }: CourierViewModalProps) => {
  const { data: siblingsResponse } = useQuery({
    queryKey: ["courier-view-siblings", courier.saleId],
    queryFn: () => courierService.getCouriers({ saleId: courier.saleId! }),
    enabled: !!courier.saleId,
  });
  const siblings = siblingsResponse?.data?.data || [];

  // Each line's currently-assigned serial numbers come from the Courier API (same source the edit
  // modal uses), not the Sells detail — so a Courier Employee without Sells access still sees the
  // real serials instead of "Not Required". Read-only here: "Not Required" for non-serialized
  // lines, the actual assigned serials for serialized ones.
  const { data: serialLinesResponse } = useQuery({
    queryKey: ["courier-view-serials", courier.id],
    queryFn: () => courierService.getCourierSerials(courier.id!),
    enabled: !!courier.saleId && !!courier.id,
    staleTime: 0,
    gcTime: 0,
  });
  const serialLines = serialLinesResponse?.data?.data || [];

  // The sale's own notes still come from the Sells detail; it's optional, so a user without Sells
  // access simply doesn't get them (a failed fetch leaves this undefined).
  const { data: saleDetailResponse } = useQuery({
    queryKey: ["courier-edit-sale-detail", courier.saleId],
    queryFn: () => saleService.getSaleById(courier.saleId!),
    enabled: !!courier.saleId,
    retry: false,
  });
  const saleNotes = saleDetailResponse?.data?.data?.notes;
  /** null = no serial data to show a Serial Number field for at all (not a sale-linked line,
   *  or the fetch hasn't resolved yet). Otherwise an empty array means "not a serialized
   *  product" (renders as "Not Required"), non-empty means the serials currently
   *  reserved/sold against this line. */
  const serialInfoForSaleItem = (saleItemId?: number | null): string[] | null => {
    const line = saleItemId ? serialLines.find((l) => l.saleItemId === saleItemId) : undefined;
    if (!line) return null;
    if (line.isNonInventory) return line.serialNumber ? [line.serialNumber] : [];
    return line.isSerialized ? line.assigned.map((u) => u.serialNumber) : [];
  };
  /** What to show when serialInfoForSaleItem returns an empty array — a serialized line whose
   *  serials haven't been picked yet is "Not Selected", not "Not Required". */
  const emptySerialLabel = (saleItemId?: number | null): string => {
    const line = saleItemId ? serialLines.find((l) => l.saleItemId === saleItemId) : undefined;
    if (line?.isRemoved) return "Removed from sale";
    return line?.isSerialized && line.requiredCount > 0 ? "Not Selected" : "Not Required";
  };

  const { data: companiesResponse } = useQuery({
    queryKey: ["courier-companies-picker"],
    queryFn: () => courierCompanyService.getCourierCompanies(),
    enabled: !!courier.courierName && !!courier.trackId,
  });
  const matchedCompany = (companiesResponse?.data?.data || []).find((c) => c.name === courier.courierName);
  const trackingLink = buildTrackingLink(matchedCompany?.trackingLinkTemplate, courier.trackId);

  const status = courier.status || "PENDING";

  return (
    <div
      className="fixed inset-0 z-70 flex items-center justify-center p-4 bg-slate-950/50 backdrop-blur-sm"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="w-full max-w-2xl overflow-hidden rounded-2xl bg-white shadow-2xl border border-slate-200 max-h-[90vh] flex flex-col">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-slate-100 bg-white px-6 py-5">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-[#3d6fe0]">
              <PackageSearch className="h-5.5 w-5.5" />
            </div>
            <div className="min-w-0">
              <h3 className="text-lg font-bold text-slate-900">
                {courier.customerName || courier.name || "Courier Record"}
              </h3>
              <div className="mt-1 flex flex-wrap items-center gap-1.5">
                <Badge className={STATUS_BADGE_CLASS[status]}>{STATUS_LABEL[status]}</Badge>
                <EntryTypeBadge type={courier.entryType} />
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 transition"
          >
            <XCircle className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="overflow-y-auto px-6 py-5">
          {courier.saleId && (
            <div className="mb-4 rounded-xl border border-blue-100 bg-blue-50/50 p-3.5">
              <div className="text-[10px] font-semibold uppercase tracking-wide text-blue-400">Original Order</div>
              <div className="mt-0.5 text-sm font-medium text-slate-800">
                {courier.Sale?.invoiceNumber ? `Invoice ${courier.Sale.invoiceNumber}` : `Sale #${courier.saleId}`}
                {courier.Sale?.customerName ? ` — ${courier.Sale.customerName}` : ""}
              </div>
              {courier.shipmentType && (
                <div className="mt-1 text-xs text-slate-500">
                  Shipment Decision: <span className="font-semibold text-slate-700">{SHIPMENT_TYPE_LABEL[courier.shipmentType]}</span>
                </div>
              )}
            </div>
          )}

          <div className="flex flex-col gap-4">
            {courier.saleId && <PendingReturns saleId={courier.saleId} />}

            <Section title="Contact & Address">
              <DetailItem icon={Phone} label="Mobile No." value={formatPhoneDisplay(courier.mobileNo || courier.phone)} />
              <DetailItem icon={MapPin} label="City" value={courier.city} />
              <DetailItem icon={Hash} label="Pincode" value={courier.pincode} />
              <DetailItem icon={MapPin} label="Address" value={courier.address} full />
              <DetailItem icon={Building2} label="To" value={courier.to} />
            </Section>

            <Section title="Shipment Details">
              <DetailItem icon={Package} label="Product Name" value={courier.productName} />
              <DetailItem
                icon={Boxes}
                label="Product Stock Status"
                value={
                  courier.productStockStatus ? (
                    <span
                      className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold ${STOCK_STATUS_BADGE_CLASS[courier.productStockStatus]}`}
                    >
                      {courier.productStockStatus === "IN_STOCK" ? "✓" : "⚠"} {STOCK_STATUS_LABEL[courier.productStockStatus]}
                    </span>
                  ) : undefined
                }
              />
              <DetailItem icon={Layers} label="Quantity" value={courier.quantity} />
              {(() => {
                const serials = serialInfoForSaleItem(courier.saleItemId);
                // A manual (non-sale) entry has no serial-line data, but may carry its own optional serial.
                if (serials === null) {
                  return courier.serialNumber ? <DetailItem icon={Hash} label="Serial Number" value={courier.serialNumber} full /> : null;
                }
                return (
                  <DetailItem
                    icon={Hash}
                    label={serials.length > 1 ? "Serial Numbers" : "Serial Number"}
                    value={serials.length > 0 ? serials.join(", ") : emptySerialLabel(courier.saleItemId)}
                    full
                  />
                );
              })()}
              <DetailItem icon={Weight} label="Weight (KG)" value={courier.kg !== undefined && courier.kg !== null ? `${courier.kg} kg` : undefined} />
              <DetailItem icon={Building2} label="Courier Company" value={courier.courierName} />
              <DetailItem
                icon={Hash}
                label="Track ID"
                value={
                  courier.trackId ? (
                    trackingLink ? (
                      <a
                        href={trackingLink}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-blue-600 hover:text-blue-700 hover:underline"
                      >
                        {courier.trackId} <ExternalLink className="h-3 w-3" />
                      </a>
                    ) : (
                      courier.trackId
                    )
                  ) : undefined
                }
              />
              <DetailItem icon={Gift} label="Free Pickup" value={courier.freePickup ? "Yes" : "No"} />
              <DetailItem
                icon={IndianRupee}
                label="Charge"
                value={courier.charge !== undefined && courier.charge !== null ? `₹${Number(courier.charge).toFixed(2)}` : undefined}
              />
              {courier.direction === "IN" && courier.linkedCourierId && (
                <DetailItem icon={Package} label="Linked Outgoing Courier" value={`#${courier.linkedCourierId}`} />
              )}
            </Section>

            <Section title="Timeline">
              <DetailItem icon={Calendar} label="Submitted" value={formatDateTime(courier.createdAt)} />
              {courier.updatedAt && courier.updatedAt !== courier.createdAt && (
                <DetailItem icon={Clock} label="Last Updated" value={formatDateTime(courier.updatedAt)} />
              )}
              <DetailItem icon={CalendarCheck} label="Delivered Date" value={formatDisplayDate(courier.completedDate)} />
            </Section>

            {courier.note && (
              <Section title="Note">
                <div className="sm:col-span-2 flex items-start gap-2.5">
                  <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-white text-slate-400 ring-1 ring-slate-200">
                    <FileText className="h-3.5 w-3.5" />
                  </div>
                  <p className="text-sm font-medium text-slate-800 whitespace-pre-line">{courier.note}</p>
                </div>
              </Section>
            )}

            {saleNotes && (
              <Section title="Sale Notes">
                <div className="sm:col-span-2 flex items-start gap-2.5">
                  <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-white text-slate-400 ring-1 ring-slate-200">
                    <FileText className="h-3.5 w-3.5" />
                  </div>
                  <p className="text-sm font-medium text-slate-800 whitespace-pre-line">{saleNotes}</p>
                </div>
              </Section>
            )}
          </div>

          {siblings.length > 1 && (
            <div className="mt-5 border-t border-slate-100 pt-4">
              <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-2">
                Products in this Order
              </div>
              <div className="overflow-x-auto rounded-xl border border-slate-200">
                <table className="min-w-full text-xs">
                  <thead className="bg-slate-50 text-slate-500">
                    <tr>
                      <th className="px-3 py-2.5 text-left font-semibold">Product</th>
                      <th className="px-3 py-2.5 text-left font-semibold">Serial Number</th>
                      <th className="px-3 py-2.5 text-left font-semibold">Status</th>
                      <th className="px-3 py-2.5 text-left font-semibold">Shipment</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {siblings.map((s) => {
                      const serials = serialInfoForSaleItem(s.saleItemId);
                      return (
                        <tr key={s.id} className={s.id === courier.id ? "bg-blue-50/40" : ""}>
                          <td className="px-3 py-2.5 text-slate-700">
                            {s.productName}
                            {s.quantity ? ` × ${s.quantity}` : ""} <EntryTypeBadge type={s.entryType} />
                          </td>
                          <td className="px-3 py-2.5 font-mono text-[10px] text-slate-600">
                            {serials === null ? "—" : serials.length > 0 ? serials.join(", ") : emptySerialLabel(s.saleItemId)}
                          </td>
                          <td className="px-3 py-2.5">
                            <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold ${STATUS_BADGE_CLASS[s.status || "PENDING"]}`}>
                              {STATUS_LABEL[s.status || "PENDING"]}
                            </span>
                          </td>
                          <td className="px-3 py-2.5 text-slate-500 font-mono text-[10px]">{s.shipmentGroupId || "—"}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-slate-100 bg-white px-6 py-4">
          {courier.direction === "OUT" ? (
            <CourierShareButton courier={courier} siblings={siblings} />
          ) : (
            <span />
          )}
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-200 px-5 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 transition"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};

export default CourierViewModal;
