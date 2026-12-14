import { Field, Form, Formik } from "formik";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { XCircle } from "lucide-react";
import bankAccountService from "@/services/bankAccount.service";
import FormikInput from "@/shared/components/formik-fields/FormikInput";
import { formatINR } from "@/shared/utils/currency";
import { formatDisplayDate, getTodayISODate } from "@/shared/utils/date";
import { openingBalanceSchema, type OpeningBalanceFormValues } from "@/validation/bankStatement.validation";

interface ApiErrorLike {
  response?: { data?: { message?: string } };
  message?: string;
}

interface OpeningBalanceModalProps {
  bankAccountId: number;
  accountName: string;
  openingBalance: number;
  openingBalanceDate: string | null;
  onClose: () => void;
}

const validate = (values: OpeningBalanceFormValues) => {
  const result = openingBalanceSchema.safeParse(values);
  if (result.success) return {};
  const errors: Partial<Record<keyof OpeningBalanceFormValues, string>> = {};
  for (const issue of result.error.issues) {
    const key = issue.path[0] as keyof OpeningBalanceFormValues;
    if (!errors[key]) errors[key] = issue.message;
  }
  return errors;
};

/** Bank Statement's "Set opening balance": updates only openingBalance / openingBalanceDate of
 *  one bank account or the Cash account (the same fields as in Manage Bank Account Details). */
const OpeningBalanceModal = ({ bankAccountId, accountName, openingBalance, openingBalanceDate, onClose }: OpeningBalanceModalProps) => {
  const queryClient = useQueryClient();

  const saveMutation = useMutation({
    mutationFn: (values: OpeningBalanceFormValues) =>
      bankAccountService.updateBankAccount(bankAccountId, {
        openingBalance: values.openingBalance ? Number(values.openingBalance) : 0,
        openingBalanceDate: values.openingBalanceDate || null,
      }),
    onSuccess: (res) => {
      toast.success(res.data?.message || "Opening balance updated successfully");
      queryClient.invalidateQueries({ queryKey: ["bank-statement-summary"] });
      queryClient.invalidateQueries({ queryKey: ["bank-statement"] });
      queryClient.invalidateQueries({ queryKey: ["bank-accounts"] });
      onClose();
    },
    onError: (err: ApiErrorLike) => {
      toast.error(err.response?.data?.message || err.message || "Failed to update opening balance");
    },
  });

  return (
    <div
      className="fixed inset-0 z-70 flex items-center justify-center p-4 bg-slate-950/50 backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-md overflow-hidden rounded-2xl bg-white shadow-2xl border border-slate-200">
        <div className="flex items-center justify-between border-b border-slate-100 px-6 py-4">
          <div>
            <h3 className="text-base font-bold text-slate-900">Opening Balance</h3>
            <p className="text-xs text-slate-500">{accountName}</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 transition">
            <XCircle className="h-5 w-5" />
          </button>
        </div>

        <Formik
          // Setting an opening balance starts fresh: empty amount, dated today, so every earlier
          // entry is left out. The previous value is shown below for reference only.
          initialValues={{ openingBalance: "", openingBalanceDate: getTodayISODate() }}
          validate={validate}
          onSubmit={(values) => saveMutation.mutate(values)}
        >
          <Form>
            <div className="grid grid-cols-1 gap-4 px-6 py-5 sm:grid-cols-2">
              <Field name="openingBalance" label="Opening Balance (₹)" placeholder="0.00" inputMode="decimal" component={FormikInput} />
              <Field name="openingBalanceDate" label="As on Date" type="date" component={FormikInput} />
              <p className="sm:col-span-2 text-[11px] leading-relaxed text-slate-500">
                The real balance of this account on the chosen date. Bank Statement starts from this amount and adds only
                entries on or after this date — earlier entries are ignored. Leave the date empty to count every entry.
              </p>
              <p className="sm:col-span-2 text-[11px] text-slate-400">
                Previously set: {formatINR(Number(openingBalance) || 0)}
                {openingBalanceDate ? ` as on ${formatDisplayDate(openingBalanceDate)}` : " (no date)"}
              </p>
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-100 px-6 py-4">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saveMutation.isPending}
                className="rounded-lg bg-[#3d6fe0] px-4 py-2 text-xs font-bold text-white hover:bg-[#3560c4] disabled:opacity-50"
              >
                {saveMutation.isPending ? "Saving..." : "Save"}
              </button>
            </div>
          </Form>
        </Formik>
      </div>
    </div>
  );
};

export default OpeningBalanceModal;
