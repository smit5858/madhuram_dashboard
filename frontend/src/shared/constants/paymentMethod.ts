// "COD" (Collect On Delivery) was retired — "Cash" now unambiguously means paid in person at the
// office/store, and COD-style collection is no longer a distinct payment method in this system.
export type PaymentMethod = "Cash" | "UPI" | "Card" | "BankTransfer" | "Other";

export const PAYMENT_METHODS: PaymentMethod[] = ["Cash", "UPI", "Card", "BankTransfer", "Other"];

export const PAYMENT_METHOD_LABEL: Record<PaymentMethod, string> = {
    Cash: "Cash",
    UPI: "UPI",
    Card: "Card",
    BankTransfer: "Bank Transfer",
    Other: "Other",
};

/** Money received by these methods lands in a specific bank account, so Income / Sells /
 *  Customer Ledger require "Select Bank". Mirrors backend helper/paymentMethod.js — Card was
 *  added for Bank Statement. Expense / Pending Bill (money going out) keep their own rule. */
export const BANK_REQUIRED_PAYMENT_METHODS: readonly string[] = ["BankTransfer", "UPI", "Card"];

export const requiresBankAccount = (method?: string | null): boolean =>
    !!method && BANK_REQUIRED_PAYMENT_METHODS.includes(method);

export const PAYMENT_METHOD_OPTIONS = PAYMENT_METHODS.map((value) => ({
    value,
    label: PAYMENT_METHOD_LABEL[value],
}));
