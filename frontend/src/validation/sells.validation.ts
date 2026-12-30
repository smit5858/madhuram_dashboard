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

export interface ReturnExchangeFormValues {
  type: "RETURN" | "EXCHANGE";
  /** One entry per product ticked as coming back. */
  returns: {
    itemId: number;
    /** Most units that can come back. */
    max: number;
    quantity: number | string;
    /** Serialized products pick serials instead, which set `quantity`. */
    serialUnitIds: number[];
  }[];
  /** Products sent instead — used only for an exchange. */
  newItems: {
    key: number;
    productId: number | "";
    quantity: number | string;
    sellingPrice: number | string;
    /** Set for a "Quick add product" row: its name is fixed, not picked from the catalog. */
    quickName?: string;
    notes?: string;
  }[];
}

export const returnExchangeSchema = z
  .object({
    type: z.enum(["RETURN", "EXCHANGE"]),
    returns: z.array(
      z.object({
        itemId: z.number(),
        max: z.number(),
        quantity: z.union([z.number(), z.string()]),
        serialUnitIds: z.array(z.number()),
      })
    ),
    newItems: z.array(
      z.object({
        key: z.number(),
        productId: z.union([z.number(), z.literal("")]),
        quantity: z.union([z.number(), z.string()]),
        sellingPrice: z.union([z.number(), z.string()]),
        quickName: z.string().optional(),
        notes: z.string().optional(),
      })
    ),
  })
  .superRefine((values, ctx) => {
    const fail = (path: (string | number)[], message: string) => ctx.addIssue({ code: "custom", path, message });
    if (values.returns.length === 0) fail(["returns"], "Select at least one product coming back");
    for (const ret of values.returns) {
      const quantity = Number(ret.quantity);
      if (!Number.isInteger(quantity) || quantity < 1) fail(["returns", ret.itemId], "Select how many are coming back, at least 1");
      else if (quantity > ret.max) fail(["returns", ret.itemId], `Only ${ret.max} can come back`);
    }
    if (values.type === "RETURN") return;
    if (values.newItems.length === 0) fail(["newItems"], "Add at least one new product");
    for (const row of values.newItems) {
      const quantity = Number(row.quantity);
      if (row.productId === "") fail(["newItems", row.key], "Select the new product");
      else if (!Number.isInteger(quantity) || quantity < 1) fail(["newItems", row.key], "Quantity must be a whole number, at least 1");
      else if (row.sellingPrice === "" || !(Number(row.sellingPrice) >= 0)) fail(["newItems", row.key], "Enter the price");
    }
  });
