import { Field, Form, Formik } from "formik";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import type { AxiosError } from "axios";
import { XCircle } from "lucide-react";
import customerLedgerService from "@/services/customerLedger.service";
import FormikInput from "@/shared/components/formik-fields/FormikInput";
import { createSettleAdvanceSchema, type SettleAdvanceFormValues } from "@/validation/customerLedger.validation";

interface SettleAdvanceModalProps {
  customerId: number;
  customerName: string;
  /** Customer's current advance (positive) — the most that can be settled. */
  advanceAmount: number;
  onClose: () => void;
}

/** Settles part or all of a customer's advance (the full amount is pre-filled) — used by Debited's Settled tab and the Ledger page. */
const SettleAdvanceModal = ({ customerId, customerName, advanceAmount, onClose }: SettleAdvanceModalProps) => {
  const queryClient = useQueryClient();
  const schema = createSettleAdvanceSchema(advanceAmount);

  const settleMutation = useMutation({
    mutationFn: (values: SettleAdvanceFormValues) =>
      customerLedgerService.settleAdvance(customerId, { amount: Number(values.amount) }),
    onSuccess: (res) => {
      toast.success(res.data?.message || "Advance settled successfully");
      queryClient.invalidateQueries({ queryKey: ["customer-ledger", customerId] });
      queryClient.invalidateQueries({ queryKey: ["sells"] });
      queryClient.invalidateQueries({ queryKey: ["debtors"] });
      onClose();
    },
    onError: (err: AxiosError<{ message?: string }>) => {
      toast.error(err.response?.data?.message || err.message || "Failed to settle advance");
    },
  });

  const validate = (values: SettleAdvanceFormValues) => {
    const result = schema.safeParse(values);
    return result.success ? {} : { amount: result.error.issues[0].message };
  };

  return (
    <div
      className="fixed inset-0 z-70 flex items-center justify-center p-4 bg-slate-950/50 backdrop-blur-sm"
      onClick={(e) => { if (e.target === e.currentTarget && !settleMutation.isPending) onClose(); }}
    >
      <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl border border-slate-200">
        <div className="flex items-center justify-between border-b border-slate-100 pb-3 mb-4">
          <h3 className="text-sm font-bold text-slate-900">Settle Advance</h3>
          <button
            type="button"
            onClick={onClose}
            disabled={settleMutation.isPending}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 transition"
          >
            <XCircle className="h-5 w-5" />
          </button>
        </div>

        <Formik<SettleAdvanceFormValues>
          initialValues={{ amount: String(advanceAmount) }}
          validate={validate}
          onSubmit={(values) => {
            // Guard against a double click firing a second request before isPending re-renders.
            if (settleMutation.isPending) return;
            settleMutation.mutate(values);
          }}
        >
          {({ values }) => {
            const remaining = Math.max(0, Math.round((advanceAmount - (Number(values.amount) || 0)) * 100) / 100);
            return (
              <Form>
                <p className="mb-4 text-xs text-slate-500">
                  <span className="font-semibold text-slate-700">{customerName}</span> has an advance of{" "}
                  <span className="font-semibold text-emerald-600">₹{advanceAmount.toLocaleString("en-IN")}</span>. No Income or
                  Expense entry is created.
                </p>

                <Field name="amount" label="Settled Amount" type="number" placeholder="0.00" component={FormikInput} />
                <p className="mt-2 text-xs text-slate-500">
                  Advance left after this:{" "}
                  <span className="font-semibold text-slate-700">₹{remaining.toLocaleString("en-IN")}</span>
                </p>

                <div className="mt-4 flex justify-end gap-2">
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
                    className="rounded-lg bg-amber-600 px-4 py-2 text-xs font-bold text-white hover:bg-amber-700 disabled:opacity-50"
                  >
                    {settleMutation.isPending ? "Settling..." : "Settle"}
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

export default SettleAdvanceModal;
