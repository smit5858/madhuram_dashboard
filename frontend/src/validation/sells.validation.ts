import { z } from "zod";

export const CANCEL_REASON_MIN = 5;
export const CANCEL_REASON_MAX = 500;

// Mirrors the backend check in sells.controller.js#validateCancelBody — the backend stays the
// real gate; this only gives inline feedback before the request is sent.
export const cancelSaleSchema = z.object({
  reason: z
    .string()
    .trim()
    .min(1, "Reason is required")
    .min(CANCEL_REASON_MIN, `Reason must be at least ${CANCEL_REASON_MIN} characters`)
    .max(CANCEL_REASON_MAX, `Reason must be at most ${CANCEL_REASON_MAX} characters`),
});

export type CancelSaleFormValues = z.infer<typeof cancelSaleSchema>;
