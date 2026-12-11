const INR_FORMATTER = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** ₹ with Indian digit grouping and always two decimals, e.g. ₹1,00,000.00. Accepts the string
 *  form the API returns for DECIMAL columns. */
export const formatINR = (amount: number | string | null | undefined): string => INR_FORMATTER.format(Number(amount) || 0);
