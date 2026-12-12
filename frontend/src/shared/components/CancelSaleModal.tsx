import { useState } from "react";
import { useMutation, useQuery, useQueryClient, type Query } from "@tanstack/react-query";
import { Formik, Form } from "formik";
import type { AxiosError } from "axios";
import toast from "react-hot-toast";
import { Loader2, PackageCheck, PackageX, XCircle } from "lucide-react";
import saleService, { type CancelSalePayload, type SaleData } from "@/services/sells.service";
import { cancelSaleSchema, CANCEL_REASON_MAX, type CancelSaleFormValues } from "@/validation/sells.validation";

interface CancelSaleModalProps {
  sale: SaleData;
  onClose: () => void;
}

type CancelAction = "restock" | "writeoff";

const formatINR = (value: number | string | undefined | null) =>
  `₹${Number(value || 0).toLocaleString("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

// Everything a cancel can change: the sale itself, stock/serials, courier rows, Account → Income /
// daily balance, the customer ledger and every dashboard tile built on those.
const AFFECTED_QUERY_ROOTS = new Set([
  "sells",
  "sells-totals",
  "sells-totals-header",
  "sale-detail",
  "products",
  "product-detail",
  "product-autocomplete",
  "serial-sale-lines",
  "serial-lookup",
  "serial-detail",
  "couriers",
  "courier-charge",
  "courier-serials",
  "courier-view-serials",
  "courier-view-siblings",
  "courier-edit-sale-detail",
  "customers",
  "customer-ledger",
  "debtors",
  "income",
  "income-totals",
  "daily-balances",
]);

const isAffectedQuery = (query: Query) => {
  const root = query.queryKey[0];
  return typeof root === "string" && (AFFECTED_QUERY_ROOTS.has(root) || root.startsWith("dashboard-"));
};

const validate = (values: CancelSaleFormValues) => {
  const result = cancelSaleSchema.safeParse(values);
  const errors: Partial<Record<keyof CancelSaleFormValues, string>> = {};
  if (!result.success) {
    for (const issue of result.error.issues) {
      const key = issue.path[0] as keyof CancelSaleFormValues;
      if (!errors[key]) errors[key] = issue.message;
    }
  }
  return errors;
};

/** Cancel Sale dialog: required reason + two explicit outcomes (restock vs. write-off), with a
 *  backend-computed impact summary so the user sees exactly what will change before confirming. */
const CancelSaleModal = ({ sale, onClose }: CancelSaleModalProps) => {
  const queryClient = useQueryClient();
  const [pendingAction, setPendingAction] = useState<CancelAction | null>(null);
  const saleId = sale.id as number;

  const { data: preview, isLoading: isPreviewLoading } = useQuery({
    queryKey: ["sale-cancel-preview", saleId],
    queryFn: () => saleService.getCancelPreview(saleId).then((res) => res.data.data),
    staleTime: 0,
  });

  const cancelMutation = useMutation({
    mutationFn: (payload: CancelSalePayload) => saleService.cancelSale(saleId, payload),
    onSuccess: (res) => {
      toast.success(res.data?.message || "Sale cancelled successfully");
      if (res.data?.data?.cancellation?.externalCourierCancelStatus === "FAILED") {
        toast("Sale cancelled, but courier cancellation failed — cancel manually on courier portal", { icon: "⚠️", duration: 8000 });
      }
      queryClient.invalidateQueries({ predicate: isAffectedQuery });
      onClose();
    },
    onError: (err: AxiosError<{ message?: string }>) => {
      // 409 = someone else cancelled it in the meantime — refresh the list so the row updates.
      if (err.response?.status === 409) queryClient.invalidateQueries({ queryKey: ["sells"] });
      toast.error(err.response?.data?.message || err.message || "Failed to cancel sale");
    },
    onSettled: () => setPendingAction(null),
  });

  const isSubmitting = cancelMutation.isPending;
  const itemCount = (sale.items || []).filter((i) => i.fulfillmentStatus !== "CANCELLED").length;
  const orderTotal = Number(sale.sellingAmount || 0) + Number(sale.courierCharge || 0);

  const close = () => {
    if (!isSubmitting) onClose();
  };

  return (
    <div
      className="fixed inset-0 z-70 flex items-center justify-center p-4 bg-slate-950/50 backdrop-blur-sm"
      onClick={(e) => { if (e.target === e.currentTarget) close(); }}
    >
      <div className="w-full max-w-lg rounded-2xl bg-white p-5 shadow-2xl border border-slate-200">
        <div className="flex items-center justify-between border-b border-slate-100 pb-3 mb-4">
          <h3 className="text-sm font-bold text-slate-900">Cancel Sale</h3>
          <button
            type="button"
            onClick={close}
            disabled={isSubmitting}
            aria-label="Close"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 transition disabled:opacity-50"
          >
            <XCircle className="h-5 w-5" />
          </button>
        </div>

        {/* Sale summary */}
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
          <div>
            <dt className="text-slate-500">Invoice</dt>
            <dd className="font-semibold text-slate-900">{sale.invoiceNumber || `SELL-#${sale.id}`}</dd>
          </div>
          <div>
            <dt className="text-slate-500">Customer</dt>
            <dd className="font-semibold text-slate-900 truncate">{sale.customerName || "—"}</dd>
          </div>
          <div>
            <dt className="text-slate-500">Total</dt>
            <dd className="font-semibold text-slate-900">{formatINR(orderTotal)}</dd>
          </div>
          <div>
            <dt className="text-slate-500">Items</dt>
            <dd className="font-semibold text-slate-900">{itemCount}</dd>
          </div>
        </dl>

        {/* Impact summary */}
        <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50/60 p-3 text-xs text-slate-700">
          {isPreviewLoading || !preview ? (
            <span className="inline-flex items-center gap-1.5 text-slate-500">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Checking what this cancel will change…
            </span>
          ) : (
            <>
              <p className="font-semibold text-slate-800 mb-1">This will:</p>
              <ul className="list-disc pl-4 space-y-0.5">
                <li>
                  {preview.courierCount > 0
                    ? `remove ${preview.courierCount} courier entr${preview.courierCount === 1 ? "y" : "ies"}`
                    : "remove no courier entries (none exist)"}
                </li>
                {preview.incomeAmount > 0 && <li>remove the {formatINR(preview.incomeAmount)} income entry from accounts</li>}
                {preview.receivableAmount > 0 && (
                  <li>remove {formatINR(preview.receivableAmount)} receivable from the customer ledger</li>
                )}
                {preview.incomeAmount <= 0 && preview.receivableAmount <= 0 && <li>remove nothing from accounts</li>}
                <li>
                  <span className="font-semibold">Cancel &amp; Restock:</span> put {preview.restockUnits} unit(s) back in stock
                </li>
                <li>
                  <span className="font-semibold">Cancel without Restock:</span> release {preview.releaseUnits} undispatched
                  unit(s) back to stock; {preview.writeOffUnits} dispatched unit(s) are not returned
                </li>
                {preview.paidAmount > 0 && (
                  <li>
                    {preview.hasCustomer
                      ? `${formatINR(preview.paidAmount)} already paid will be added as customer credit`
                      : `${formatINR(preview.paidAmount)} already paid will be recorded as refund due (no customer linked)`}
                  </li>
                )}
                {preview.skippedProducts > 0 && (
                  <li>{preview.skippedProducts} product(s) no longer exist and will be skipped for stock</li>
                )}
              </ul>
            </>
          )}
        </div>

        <Formik<CancelSaleFormValues>
          initialValues={{ reason: "" }}
          validate={validate}
          validateOnMount
          onSubmit={() => undefined}
        >
          {({ values, errors, touched, isValid, handleChange, handleBlur, setFieldTouched }) => {
            const submit = async (action: CancelAction) => {
              await setFieldTouched("reason", true);
              if (!isValid || isSubmitting) return;
              setPendingAction(action);
              cancelMutation.mutate({ reason: values.reason.trim(), restock: action === "restock" });
            };
            const disabled = !isValid || isSubmitting;

            return (
              <Form className="mt-3">
                <label htmlFor="cancel-reason" className="block text-xs font-semibold text-slate-700 mb-1">
                  Reason <span className="text-rose-600">*</span>
                </label>
                <textarea
                  id="cancel-reason"
                  name="reason"
                  value={values.reason}
                  onChange={handleChange}
                  onBlur={handleBlur}
                  rows={3}
                  maxLength={CANCEL_REASON_MAX + 50}
                  disabled={isSubmitting}
                  placeholder="e.g. customer changed mind / unit damaged in transit"
                  className={`w-full rounded-lg border bg-slate-50 px-3 py-2 text-xs text-slate-900 focus:bg-white focus:outline-none resize-none ${
                    touched.reason && errors.reason ? "border-rose-400 focus:border-rose-500" : "border-slate-200 focus:border-[#3d6fe0]"
                  }`}
                />
                <div className="mt-1 flex justify-between text-[11px]">
                  <span className="text-rose-600">{touched.reason && errors.reason ? errors.reason : ""}</span>
                  <span className="text-slate-400">{values.reason.trim().length}/{CANCEL_REASON_MAX}</span>
                </div>

                <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                  <button
                    type="button"
                    onClick={close}
                    disabled={isSubmitting}
                    className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                  >
                    Close
                  </button>
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => submit("writeoff")}
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-rose-300 bg-white px-4 py-2 text-xs font-bold text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                  >
                    {pendingAction === "writeoff" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <PackageX className="h-3.5 w-3.5" />}
                    {pendingAction === "writeoff" ? "Cancelling..." : "Cancel without Restock"}
                  </button>
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => submit("restock")}
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-rose-600 px-4 py-2 text-xs font-bold text-white hover:bg-rose-700 disabled:opacity-50"
                  >
                    {pendingAction === "restock" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <PackageCheck className="h-3.5 w-3.5" />}
                    {pendingAction === "restock" ? "Cancelling..." : "Cancel & Restock"}
                  </button>
                </div>
              </Form>
            );
          }}
        </Formik>
      </div>
    </div>
  );
};

export default CancelSaleModal;
