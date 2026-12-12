import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Field, Form, Formik } from "formik";
import toast from "react-hot-toast";
import { Lock, X } from "lucide-react";
import personalService, { type PersonalMoveProblem } from "@/services/personal.service";
import { PERSONAL_MOVE_INVALIDATES } from "./personalQueryKeys";
import { moveToPersonalSchema, zodFormikValidate, type MoveToPersonalValues } from "@/validation/personal.validation";

interface ApiErrorLike {
  response?: { data?: { message?: string; problems?: PersonalMoveProblem[] } };
  message?: string;
}

export interface MoveCandidate {
  id: number;
  amount: number | string;
}

interface MoveToPersonalModalProps {
  entries: MoveCandidate[];
  /** "Income" / "Expense" — wording only. */
  kindLabel: string;
  onClose: () => void;
  /** Called after a successful move (e.g. to clear the row selection). */
  onMoved?: () => void;
}

const formatCurrency = (amount: number) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 }).format(amount);

/**
 * Confirmation for moving one or more Income/Expense entries to Account → Personal. Doesn't need
 * the Personal password (moving in reveals nothing). The backend re-checks every rule and refuses
 * the whole batch if any entry can't move.
 */
const MoveToPersonalModal = ({ entries, kindLabel, onClose, onMoved }: MoveToPersonalModalProps) => {
  const queryClient = useQueryClient();
  const total = entries.reduce((sum, e) => sum + (Number(e.amount) || 0), 0);
  const count = entries.length;

  const mutation = useMutation({
    mutationFn: (note: string) => personalService.moveToPersonal(entries.map((e) => e.id), note.trim() || undefined),
    onSuccess: (res) => {
      toast.success(res.data?.message || "Moved to Personal");
      PERSONAL_MOVE_INVALIDATES.forEach((key) => queryClient.invalidateQueries({ queryKey: [key] }));
      onMoved?.();
      onClose();
    },
    onError: (err: ApiErrorLike) => {
      const problems = err.response?.data?.problems;
      const detail = problems && problems.length > 1 ? ` (${problems.map((p) => `#${p.id}: ${p.reason}`).join("; ")})` : "";
      toast.error((err.response?.data?.message || err.message || "Failed to move to Personal") + detail);
    },
  });

  return (
    <div
      className="fixed inset-0 z-70 flex items-center justify-center p-4 bg-slate-950/50 backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === e.currentTarget && !mutation.isPending) onClose();
      }}
    >
      <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl border border-slate-200">
        <div className="mb-3 flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-violet-50 text-violet-600">
              <Lock className="h-4 w-4" />
            </span>
            <div>
              <h3 className="text-sm font-bold text-slate-900">Move to Personal</h3>
              <p className="text-xs text-slate-500">
                {count} {kindLabel.toLowerCase()} entr{count === 1 ? "y" : "ies"} · {formatCurrency(total)}
              </p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100" title="Close">
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="mb-3 text-xs text-slate-600">
          {count === 1 ? "This entry" : "These entries"} will disappear from the {kindLabel} list and from every business total. The
          money stays in the Bank Statement and the daily balance as a "Personal" line. You can move{" "}
          {count === 1 ? "it" : "them"} back from Account → Personal.
        </p>

        <Formik<MoveToPersonalValues>
          initialValues={{ note: "" }}
          validate={zodFormikValidate(moveToPersonalSchema)}
          onSubmit={(values) => mutation.mutate(values.note)}
        >
          {({ errors }) => (
            <Form className="flex flex-col gap-3">
              <div>
                <label htmlFor="personal-note" className="mb-1 block text-xs font-semibold text-slate-700">
                  Reason <span className="font-normal text-slate-400">(optional)</span>
                </label>
                <Field
                  as="textarea"
                  id="personal-note"
                  name="note"
                  rows={3}
                  maxLength={1000}
                  placeholder="e.g. Family expense paid from the business account"
                  className="w-full resize-none rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700 focus:border-[#3d6fe0] focus:bg-white focus:outline-none"
                />
                {errors.note && <p className="mt-1 text-[11px] font-medium text-rose-600">{errors.note}</p>}
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={mutation.isPending}
                  className="rounded-lg bg-violet-600 px-4 py-2 text-xs font-bold text-white hover:bg-violet-700 disabled:opacity-50"
                >
                  {mutation.isPending ? "Moving..." : "Move to Personal"}
                </button>
              </div>
            </Form>
          )}
        </Formik>
      </div>
    </div>
  );
};

export default MoveToPersonalModal;
