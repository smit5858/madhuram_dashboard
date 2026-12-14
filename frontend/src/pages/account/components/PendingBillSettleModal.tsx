import { Field, Form, Formik } from "formik";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { XCircle } from "lucide-react";
import pendingBillService from "@/services/pendingBill.service";
import FormikInput from "@/shared/components/formik-fields/FormikInput";
import FormikDate from "@/shared/components/formik-fields/FormikDate";
import {
  createPendingBillSettlementSchema,
  type PendingBillSettlementFormValues,
} from "@/validation/pendingBill.validation";
import { getTodayISODate } from "@/shared/utils/date";

interface ApiErrorLike {
  response?: { data?: { message?: string } };
  message?: string;
}

interface PendingBillSettleModalProps {
  accountKey: string;
  accountName: string;
  /** The account's current outstanding balance — the most that can be settled. */
  outstanding: number;
  onClose: () => void;
}

const formatCurrency = (amount: number) => `₹${amount.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

/** Account page "Settle" — records how much of the outstanding the seller agreed to write off.
 *  Like Debited's Discount, no money moves, so it has no payment method and never creates an
 *  Expense entry; it only lowers the account's outstanding. */
const PendingBillSettleModal = ({ accountKey, accountName, outstanding, onClose }: PendingBillSettleModalProps) => {
  const queryClient = useQueryClient();
  const schema = createPendingBillSettlementSchema(outstanding);

  const settleMutation = useMutation({
    mutationFn: (values: PendingBillSettlementFormValues) =>
      pendingBillService.createAccountSettlement(accountKey, {
        amount: Number(values.amount),
        settlementDate: values.settlementDate,
        notes: values.notes?.trim() || undefined,
      }),
    onSuccess: (res) => {
      toast.success(res.data?.message || "Settlement recorded successfully");
      queryClient.invalidateQueries({ queryKey: ["pending-bill"] });
      onClose();
    },
    onError: (err: ApiErrorLike) => {
      toast.error(err.response?.data?.message || err.message || "Failed to record settlement");
    },
  });

  const validate = (values: PendingBillSettlementFormValues) => {
    const result = schema.safeParse(values);
    const errors: Partial<Record<keyof PendingBillSettlementFormValues, string>> = {};
    if (!result.success) {
      for (const issue of result.error.issues) {
        const key = issue.path[0] as keyof PendingBillSettlementFormValues;
        if (!errors[key]) errors[key] = issue.message;
      }
    }
    return errors;
  };

  return (
    <div
      className="fixed inset-0 z-70 flex items-center justify-center p-4 bg-slate-950/50 backdrop-blur-sm"
      onClick={(e) => { if (e.target === e.currentTarget && !settleMutation.isPending) onClose(); }}
    >
      <div className="w-full max-w-md overflow-hidden rounded-2xl bg-white shadow-2xl border border-slate-200 flex flex-col">
        <div className="flex items-center justify-between border-b border-slate-100 px-6 py-4">
          <h3 className="text-base font-bold text-slate-900">Settle — {accountName}</h3>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 transition">
            <XCircle className="h-5 w-5" />
          </button>
        </div>

        <Formik<PendingBillSettlementFormValues>
          initialValues={{ amount: "", settlementDate: getTodayISODate(), notes: "" }}
          validate={validate}
          onSubmit={(values) => {
            // Guard against a double click firing a second request before isPending re-renders.
            if (settleMutation.isPending) return;
            settleMutation.mutate(values);
          }}
        >
          {({ values, setFieldValue }) => {
            const settled = Number(values.amount) || 0;
            const remaining = Math.max(0, Math.round((outstanding - settled) * 100) / 100);
            return (
              <Form className="flex flex-col">
                <div className="px-6 py-5 flex flex-col gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Current Outstanding</label>
                    <input
                      readOnly
                      disabled
                      value={formatCurrency(outstanding)}
                      className="w-full rounded-lg border border-slate-200 bg-slate-100 px-3 py-2 text-xs font-semibold text-rose-600"
                    />
                  </div>
                  <div className="flex flex-col gap-2">
                    <Field name="amount" label="Settled Amount" type="number" placeholder="0.00" component={FormikInput} />
                    <button
                      type="button"
                      onClick={() => setFieldValue("amount", outstanding.toFixed(2))}
                      className="self-start rounded-full border border-slate-200 bg-slate-50 px-3 py-1.5 text-[11px] font-semibold text-slate-600 hover:bg-slate-100"
                    >
                      Settle full outstanding
                    </button>
                  </div>
                  <Field name="settlementDate" label="Date" component={FormikDate} />
                  <Field name="notes" label="Note" placeholder="Optional note (e.g. reason for settlement)" multiline component={FormikInput} />

                  <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-xs">
                    <span className="font-semibold text-slate-700">Remaining Outstanding</span>
                    <span className={`text-sm font-bold ${remaining === 0 ? "text-emerald-600" : "text-slate-900"}`}>{formatCurrency(remaining)}</span>
                  </div>
                  <p className="text-[11px] text-slate-400">
                    A settlement only lowers what's owed to this seller — no Expense entry is created and Total Out is not affected.
                  </p>
                </div>

                <div className="flex justify-end gap-2 border-t border-slate-100 px-6 py-4">
                  <button
                    type="button"
                    onClick={onClose}
                    disabled={settleMutation.isPending}
                    className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={settleMutation.isPending}
                    className="rounded-lg bg-[#3d6fe0] px-4 py-2 text-xs font-bold text-white hover:bg-[#3560c4] disabled:opacity-50"
                  >
                    {settleMutation.isPending ? "Saving..." : "Settle"}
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

export default PendingBillSettleModal;
