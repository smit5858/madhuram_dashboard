/**
 * Customer Type (Dealer / Regular) and, for Regular customers only, a business category
 * (Workshop, Key Maker, ECU Repairing, or any free text typed under "Other").
 *
 * Shared by customer.controller.js, order.service.js and sells.controller.js so the Customers
 * page and the Sells form save the same values the same way.
 */
const CUSTOMER_TYPES = ["Dealer", "Regular"];

/**
 * Returns the fields to write on a Customer, or null when `customerType` was not sent at all
 * (so callers can leave an existing customer's type untouched). Throws a 400 for an unknown type.
 * A Dealer never keeps a category.
 */
const normalizeCustomerType = (customerType, customerCategory) => {
  if (customerType === undefined) return null;
  if (customerType === null || customerType === "") {
    return { customerType: null, customerCategory: null };
  }
  if (!CUSTOMER_TYPES.includes(customerType)) {
    const err = new Error(`Customer type must be one of: ${CUSTOMER_TYPES.join(", ")}`);
    err.statusCode = 400;
    throw err;
  }
  const category = customerType === "Regular" && typeof customerCategory === "string" ? customerCategory.trim() : "";
  return { customerType, customerCategory: category || null };
};

module.exports = { CUSTOMER_TYPES, normalizeCustomerType };
