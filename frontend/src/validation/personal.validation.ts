import { z } from "zod";

// Mirrors backend controllers/personal.controller.js#validateNewPassword (6–72 characters).
const newPassword = z.string().min(6, "Password must be at least 6 characters").max(72, "Password must be at most 72 characters");

const withConfirm = <T extends z.ZodRawShape>(shape: T, field: "password" | "newPassword") =>
  z.object(shape).refine((v) => (v as Record<string, string>)[field] === (v as Record<string, string>).confirmPassword, {
    message: "Passwords do not match",
    path: ["confirmPassword"],
  });

export const personalSetPasswordSchema = withConfirm({ password: newPassword, confirmPassword: z.string() }, "password");
export type PersonalSetPasswordValues = { password: string; confirmPassword: string };

export const personalUnlockSchema = z.object({ password: z.string().min(1, "Enter your Personal password") });
export type PersonalUnlockValues = z.infer<typeof personalUnlockSchema>;

export const personalChangePasswordSchema = withConfirm(
  { currentPassword: z.string().min(1, "Enter your current Personal password"), newPassword, confirmPassword: z.string() },
  "newPassword"
);
export type PersonalChangePasswordValues = { currentPassword: string; newPassword: string; confirmPassword: string };

export const personalResetPasswordSchema = withConfirm(
  { loginPassword: z.string().min(1, "Enter your login password"), newPassword, confirmPassword: z.string() },
  "newPassword"
);
export type PersonalResetPasswordValues = { loginPassword: string; newPassword: string; confirmPassword: string };

export const moveToPersonalSchema = z.object({ note: z.string().max(1000, "Note must be under 1000 characters") });
export type MoveToPersonalValues = z.infer<typeof moveToPersonalSchema>;

/** Formik `validate` adapter: zod issues → { field: firstMessage }. */
export const zodFormikValidate =
  <T>(schema: z.ZodType<T>) =>
  (values: T) => {
    const result = schema.safeParse(values);
    if (result.success) return {};
    const errors: Record<string, string> = {};
    for (const issue of result.error.issues) {
      const key = String(issue.path[0] ?? "");
      if (key && !errors[key]) errors[key] = issue.message;
    }
    return errors;
  };
