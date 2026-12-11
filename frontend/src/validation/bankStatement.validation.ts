import { z } from "zod";

export const bankStatementFilterSchema = z
  .object({
    search: z.string().max(100, "Search term is too long").optional(),
    from: z.string().min(1, "Select a from date"),
    to: z.string().min(1, "Select a to date"),
  })
  .superRefine((values, ctx) => {
    if (values.from && values.to && values.from > values.to) {
      ctx.addIssue({ code: "custom", path: ["to"], message: "'To' date must be on or after 'From' date" });
    }
  });

export type BankStatementFilterValues = z.infer<typeof bankStatementFilterSchema>;

export const openingBalanceSchema = z.object({
  // May be negative (e.g. an overdraft).
  openingBalance: z.union([z.string().regex(/^-?\d+(\.\d{1,2})?$/, "Enter a valid amount (up to 2 decimals)"), z.literal("")]),
  openingBalanceDate: z.string().optional(),
});

export type OpeningBalanceFormValues = z.infer<typeof openingBalanceSchema>;
