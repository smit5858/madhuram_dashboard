/**
 * React Query root keys, grouped by the data domain they show. The app keys every query by a
 * root string (`["sells", page, filters]`, `["dashboard-sales-today"]`, ...); realtime events
 * invalidate whole groups by that root key (see src/socket/eventHandlers.ts).
 *
 * When you add a query, add its root key to the matching group here, or it won't refresh live.
 */
export const QUERY_KEY_GROUPS = {
  sales: [
    "sells",
    "sells-totals",
    "sells-totals-header",
    "sale-detail",
    "serial-sale-lines",
    "courier-edit-sale-detail",
    "sale-serials",
    "pending-returns",
    "serial-review-count",
  ],
  courier: [
    "sale-serials",
    "pending-returns",
    "couriers",
    "courier-charge",
    "courier-companies",
    "courier-companies-picker",
    "courier-edit-sale-detail",
    "courier-view-siblings",
    "courier-view-serials",
    "courier-serials",
  ],
  accounts: [
    "income",
    "income-totals",
    "expense",
    "expense-totals",
    "expense-employee-suggestions",
    "pending-bill",
    "daily-balances",
    "bank-accounts",
    "bank-accounts-active",
    "bank-statement-summary",
    "bank-statement",
    "customer-ledger",
    "debtors",
  ],
  stock: [
    "products",
    "product-detail",
    "product-autocomplete",
    "software",
    "dealers",
    "serial-lookup",
    "serial-detail",
    "serial-sale-lines",
    "sale-serials",
  ],
  customers: ["customers", "customer-autocomplete", "customer-ledger", "debtors"],
  leads: ["leads", "lead-stats"],
  tasks: ["tasks", "projects"],
  users: ["users", "user-roles", "roles", "role-assign-users", "route-setting-users", "route-setting-permissions"],
  settings: ["platforms", "platforms-picker", "roles", "user-roles", "route-setting-permissions"],
  afterServices: ["after-services", "after-service"],
  personal: ["personal-status", "personal-entries", "personal-summary", "personal-audit"],
  complaints: ["complaints", "complaint-stats", "complaint-detail", "complaint-assignees", "complaint-customer-lookup", "complaint-product-lookup"],
} as const;

/** Every Dashboard widget query starts with this prefix. */
export const DASHBOARD_KEY_PREFIX = "dashboard-";

/**
 * Detail/picker queries that feed an open form or modal. A realtime event only marks these stale
 * (they refetch next time they mount) instead of refetching them in place, so a form the user is
 * editing is never reset under them — only the lists and totals behind it refresh.
 */
export const FORM_SOURCE_QUERY_KEYS: ReadonlySet<string> = new Set([
  "sale-detail",
  "product-detail",
  "serial-detail",
  "courier-edit-sale-detail",
  "after-service",
  "route-setting-permissions",
  "bank-accounts-active",
  "courier-companies-picker",
  "platforms-picker",
  "customer-autocomplete",
  "product-autocomplete",
  "expense-employee-suggestions",
  "user-roles",
  "complaint-assignees",
  "complaint-customer-lookup",
  "complaint-product-lookup",
]);

/** Never refetched by realtime events (generated files). */
export const NON_REALTIME_QUERY_KEYS: ReadonlySet<string> = new Set([
  "sale-invoice-pdf",
  "product-share-pdf",
  "after-service-share-files",
]);
