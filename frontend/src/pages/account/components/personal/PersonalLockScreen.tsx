import { useEffect, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Form, Formik } from "formik";
import toast from "react-hot-toast";
import { AlertTriangle, KeyRound, Lock, ShieldCheck, type LucideIcon } from "lucide-react";
import personalService, { type PersonalUnlockData } from "@/services/personal.service";
import { setPersonalUnlock } from "@/shared/personal/personalUnlockStore";
import {
  personalResetPasswordSchema,
  personalSetPasswordSchema,
  personalUnlockSchema,
  zodFormikValidate,
  type PersonalResetPasswordValues,
  type PersonalSetPasswordValues,
  type PersonalUnlockValues,
} from "@/validation/personal.validation";
import PasswordField from "./PasswordField";

interface ApiErrorLike {
  response?: { status?: number; data?: { message?: string; lockedUntil?: string } };
  message?: string;
}

const errorText = (err: ApiErrorLike, fallback: string) => err.response?.data?.message || err.message || fallback;

/** Re-renders every second while `until` is in the future; returns the remaining "m:ss". */
const useCountdown = (until: string | null) => {
  const [now, setNow] = useState(() => Date.now());
  const target = until ? new Date(until).getTime() : 0;
  useEffect(() => {
    if (!target || target <= Date.now()) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [target]);
  const left = Math.max(0, target - now);
  if (!left) return null;
  const minutes = Math.floor(left / 60000);
  const seconds = Math.floor((left % 60000) / 1000);
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
};

const Card = ({ icon: Icon, title, subtitle, children }: { icon: LucideIcon; title: string; subtitle: string; children: ReactNode }) => (
  <div className="flex min-h-[60vh] items-center justify-center p-4">
    <div className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
      <div className="mb-5 flex flex-col items-center text-center">
        <span className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-violet-50 text-violet-600 ring-1 ring-violet-100">
          <Icon className="h-6 w-6" />
        </span>
        <h1 className="text-base font-bold text-slate-900">{title}</h1>
        <p className="mt-1 text-xs text-slate-500">{subtitle}</p>
      </div>
      {children}
    </div>
  </div>
);

const SubmitButton = ({ pending, label }: { pending: boolean; label: string }) => (
  <button
    type="submit"
    disabled={pending}
    className="w-full rounded-xl bg-violet-600 py-2.5 text-sm font-bold text-white hover:bg-violet-700 disabled:opacity-60"
  >
    {pending ? "Please wait..." : label}
  </button>
);

/**
 * Shown while Account → Personal is locked: first visit → set a Personal password; later →
 * unlock with it, or reset it with the login password ("Forgot password"). Every success returns
 * a 15-minute unlock token, kept in memory only (personalUnlockStore).
 */
const PersonalLockScreen = () => {
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<"unlock" | "forgot">("unlock");

  const { data, isLoading, isError, error } = useQuery({
    queryKey: ["personal-status"],
    queryFn: () => personalService.getStatus(),
  });
  const status = data?.data?.data;
  const [lockedUntil, setLockedUntil] = useState<string | null>(null);
  const effectiveLockedUntil = lockedUntil ?? status?.lockedUntil ?? null;
  const countdown = useCountdown(effectiveLockedUntil);

  const onUnlocked = (res: { data: { message?: string; data: PersonalUnlockData } }) => {
    setPersonalUnlock(res.data.data.unlockToken, res.data.data.expiresAt);
    queryClient.invalidateQueries({ queryKey: ["personal-status"] });
    toast.success(res.data.message || "Personal unlocked");
  };
  const onFailed = (err: ApiErrorLike, fallback: string) => {
    if (err.response?.data?.lockedUntil) setLockedUntil(err.response.data.lockedUntil);
    toast.error(errorText(err, fallback));
  };

  const setMutation = useMutation({
    mutationFn: (v: PersonalSetPasswordValues) => personalService.setPassword(v.password, v.confirmPassword),
    onSuccess: onUnlocked,
    onError: (err: ApiErrorLike) => onFailed(err, "Failed to set the Personal password"),
  });
  const unlockMutation = useMutation({
    mutationFn: (v: PersonalUnlockValues) => personalService.unlock(v.password),
    onSuccess: onUnlocked,
    onError: (err: ApiErrorLike) => onFailed(err, "Failed to unlock"),
  });
  const resetMutation = useMutation({
    mutationFn: (v: PersonalResetPasswordValues) => personalService.resetPassword(v.loginPassword, v.newPassword, v.confirmPassword),
    onSuccess: onUnlocked,
    onError: (err: ApiErrorLike) => onFailed(err, "Failed to reset the Personal password"),
  });

  if (isLoading) {
    return (
      <div className="flex h-64 items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-violet-500 border-t-transparent" />
      </div>
    );
  }
  if (isError || !status) {
    return (
      <div className="flex h-64 flex-col items-center justify-center gap-2 text-rose-600">
        <AlertTriangle className="h-8 w-8" />
        <p className="text-sm font-semibold">{errorText(error as ApiErrorLike, "Failed to load Personal")}</p>
      </div>
    );
  }

  if (!status.hasPassword) {
    return (
      <Card icon={ShieldCheck} title="Set Personal password" subtitle="Personal has its own password, separate from your login password.">
        <Formik<PersonalSetPasswordValues>
          initialValues={{ password: "", confirmPassword: "" }}
          validate={zodFormikValidate(personalSetPasswordSchema)}
          onSubmit={(v) => setMutation.mutate(v)}
        >
          <Form className="flex flex-col gap-3">
            <PasswordField name="password" label="Personal password (min 6 characters)" autoComplete="new-password" autoFocus />
            <PasswordField name="confirmPassword" label="Confirm password" autoComplete="new-password" />
            <SubmitButton pending={setMutation.isPending} label="Set password & open Personal" />
          </Form>
        </Formik>
      </Card>
    );
  }

  const lockoutNotice = countdown && (
    <p className="mb-3 rounded-xl bg-rose-50 px-3 py-2 text-center text-xs font-medium text-rose-700">
      Too many wrong attempts. Try again in {countdown}.
    </p>
  );

  if (mode === "forgot") {
    return (
      <Card icon={KeyRound} title="Reset Personal password" subtitle="Confirm with your login password. Your personal entries are kept.">
        {lockoutNotice}
        <Formik<PersonalResetPasswordValues>
          initialValues={{ loginPassword: "", newPassword: "", confirmPassword: "" }}
          validate={zodFormikValidate(personalResetPasswordSchema)}
          onSubmit={(v) => resetMutation.mutate(v)}
        >
          <Form className="flex flex-col gap-3">
            <PasswordField name="loginPassword" label="Your login password" autoComplete="current-password" autoFocus />
            <PasswordField name="newPassword" label="New Personal password" autoComplete="new-password" />
            <PasswordField name="confirmPassword" label="Confirm new password" autoComplete="new-password" />
            <SubmitButton pending={resetMutation.isPending} label="Reset & open Personal" />
            <button type="button" onClick={() => setMode("unlock")} className="text-xs font-semibold text-slate-500 hover:text-slate-800">
              Back to unlock
            </button>
          </Form>
        </Formik>
      </Card>
    );
  }

  return (
    <Card icon={Lock} title="Personal is locked" subtitle="Enter your Personal password. It stays unlocked for 15 minutes.">
      {lockoutNotice}
      <Formik<PersonalUnlockValues>
        initialValues={{ password: "" }}
        validate={zodFormikValidate(personalUnlockSchema)}
        onSubmit={(v, helpers) => unlockMutation.mutate(v, { onError: () => helpers.resetForm() })}
      >
        <Form className="flex flex-col gap-3">
          <PasswordField name="password" label="Personal password" autoComplete="current-password" autoFocus />
          <SubmitButton pending={unlockMutation.isPending} label="Unlock" />
          <button type="button" onClick={() => setMode("forgot")} className="text-xs font-semibold text-violet-600 hover:text-violet-800">
            Forgot password?
          </button>
        </Form>
      </Formik>
    </Card>
  );
};

export default PersonalLockScreen;
