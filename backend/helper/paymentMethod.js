/**
 * Money received by one of these methods lands in a specific bank account, so the
 * Income / Sells / Customer Ledger forms must name that account ("Select Bank"). Card was added
 * so card settlements show up under the right bank in Bank Statement. Older Card rows saved
 * without a bank are left as they are and appear under "Unassigned".
 *
 * Shared by income.controller.js, order.service.js and customerLedger.service.js so the rule
 * can't drift between modules. Expense / Pending Bill (money going out) keep their own rule.
 */
const BANK_REQUIRED_METHODS = ["BankTransfer", "UPI", "Card"];

const requiresBankAccount = (paymentMethod) => BANK_REQUIRED_METHODS.includes(paymentMethod);

module.exports = { BANK_REQUIRED_METHODS, requiresBankAccount };
