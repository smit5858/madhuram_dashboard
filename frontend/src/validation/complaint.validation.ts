import { z } from "zod";
import { COMPLAINT_CATEGORIES, COMPLAINT_PRIORITIES } from "@/shared/constants/complaint";

const idField = z.union([z.string(), z.number()]);

export const complaintEntrySchema = z.object({
  customerId: idField.optional(),
  customerName: z.string().trim().min(1, "Customer name is required").max(150, "Customer name must be under 150 characters"),
  // Optional, but when given must be the 10 digits FormikPhoneInput produces.
  customerPhone: z
    .string()
    .optional()
    .refine((v) => !v || /^\d{10}$/.test(v), { message: "Phone number must be exactly 10 digits" }),
  productId: idField.optional(),
  category: z.enum(COMPLAINT_CATEGORIES as [string, ...string[]], { error: "Category is required" }),
  priority: z.enum(COMPLAINT_PRIORITIES as [string, ...string[]], { error: "Priority is required" }),
  reason: z.string().trim().min(1, "Please describe the complaint").max(2000, "Reason must be under 2000 characters"),
  assigneeIds: z.array(z.number()).min(1, "Please allocate at least one employee").max(10, "You can allocate at most 10 employees"),
});

export type ComplaintEntryFormValues = {
  customerId: number | string;
  customerName: string;
  customerPhone: string;
  productId: number | string;
  /** Display-only: the picked product's name for the autocomplete input. */
  productName: string;
  category: string;
  priority: string;
  /** Plain text of the rich reason (validated for length). */
  reason: string;
  /** Rich reason HTML from the editor (what is saved). */
  reasonHtml: string;
  assigneeIds: number[];
};

export const complaintStatusNoteSchema = z.string().max(1000, "Note must be under 1000 characters");

export const complaintLogSchema = z.object({
  type: z.enum(["WORK_UPDATE", "NOTE", "ISSUE"], { error: "Pick a log type" }),
  message: z.string().trim().min(1, "Please write what happened").max(2000, "Log must be under 2000 characters"),
});
