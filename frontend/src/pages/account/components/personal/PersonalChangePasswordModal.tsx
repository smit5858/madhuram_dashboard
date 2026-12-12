import { useMutation } from "@tanstack/react-query";
import { Form, Formik } from "formik";
import toast from "react-hot-toast";
import { KeyRound, X } from "lucide-react";
import personalService from "@/services/personal.service";
import { setPersonalUnlock } from "@/shared/personal/personalUnlockStore";
import {
  personalChangePasswordSchema,
  zodFormikValidate,
  type PersonalChangePasswordValues,
} from "@/validation/personal.validation";
import PasswordField from "./PasswordField";

interface ApiErrorLike {
  response?: { data?: { message?: string } };
  message?: string;
}

/** Change the Personal password (needs the current one). The server revokes older unlock tokens and returns a fresh one. */
const PersonalChangePasswordModal = ({ onClose }: { onClose: () => void }) => {
  const mutation = useMutation({
    mutationFn: (v: PersonalChangePasswordValues) => personalService.changePassword(v.currentPassword, v.newPassword, v.confirmPassword),
    onSuccess: (res) => {
      setPersonalUnlock(res.data.data.unlockToken, res.data.data.expiresAt);
      toast.success(res.data.message || "Personal password changed");
      onClose();
    },
    onError: (err: ApiErrorLike) => toast.error(err.response?.data?.message || err.message || "Failed to change password"),
  });

  return (
    <div
      className="fixed inset-0 z-70 flex items-center justify-center p-4 bg-slate-950/50 backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === e.currentTarget && !mutation.isPending) onClose();
      }}
    >
      <div className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-2xl border border-slate-200">
        <div className="mb-4 flex items-center justify-between">
          <h3 className="inline-flex items-center gap-2 text-sm font-bold text-slate-900">
            <KeyRound className="h-4 w-4 text-violet-600" /> Change Personal password
          </h3>
          <button type="button" onClick={onClose} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100" title="Close">
            <X className="h-4 w-4" />
          </button>
        </div>
        <Formik<PersonalChangePasswordValues>
          initialValues={{ currentPassword: "", newPassword: "", confirmPassword: "" }}
          validate={zodFormikValidate(personalChangePasswordSchema)}
          onSubmit={(v) => mutation.mutate(v)}
        >
          <Form className="flex flex-col gap-3">
            <PasswordField name="currentPassword" label="Current Personal password" autoComplete="current-password" autoFocus />
            <PasswordField name="newPassword" label="New password (min 6 characters)" autoComplete="new-password" />
            <PasswordField name="confirmPassword" label="Confirm new password" autoComplete="new-password" />
            <div className="mt-1 flex justify-end gap-2">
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
                {mutation.isPending ? "Saving..." : "Change password"}
              </button>
            </div>
          </Form>
        </Formik>
      </div>
    </div>
  );
};

export default PersonalChangePasswordModal;
