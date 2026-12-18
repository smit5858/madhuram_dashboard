// Dealer / Regular customer type, and for Regular customers a business type. Mirrors
// backend/helper/customerType.js. The business type is free text; these are just suggestions.
export type CustomerType = "Dealer" | "Regular";

export const CUSTOMER_TYPES: CustomerType[] = ["Dealer", "Regular"];

export const REGULAR_CUSTOMER_CATEGORIES = ["Workshop", "Key Maker", "ECU Repairing"];

/** Form state for the Customer Type fields — see CustomerTypeFields. */
export interface CustomerTypeValue {
  type: CustomerType | "";
  /** Business type for Regular customers — a suggestion or anything typed. */
  category: string;
}

export const EMPTY_CUSTOMER_TYPE_VALUE: CustomerTypeValue = { type: "", category: "" };

/** Builds the form state from a saved customer's customerType / customerCategory. */
export const toCustomerTypeValue = (
  customerType?: string | null,
  customerCategory?: string | null
): CustomerTypeValue => {
  const type = CUSTOMER_TYPES.includes(customerType as CustomerType) ? (customerType as CustomerType) : "";
  return { type, category: type === "Regular" ? customerCategory || "" : "" };
};

/** The customerType / customerCategory to send to the API. Type omitted when none is chosen. */
export const toCustomerTypePayload = (
  value: CustomerTypeValue
): { customerType?: CustomerType; customerCategory?: string | null } => {
  if (!value.type) return {};
  if (value.type !== "Regular") return { customerType: value.type, customerCategory: null };
  return { customerType: value.type, customerCategory: value.category.trim() || null };
};

/** Short display text, e.g. "Dealer" or "Regular · Workshop". */
export const formatCustomerType = (customerType?: string | null, customerCategory?: string | null) => {
  if (!customerType) return "";
  return customerType === "Regular" && customerCategory ? `${customerType} · ${customerCategory}` : customerType;
};
