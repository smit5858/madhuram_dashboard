/**
 * sidebar-data.ts
 *
 * Master list of all possible sidebar routes in the application.
 * The Sidebar component reads permissions from Redux state (loaded once at login)
 * and filters this list to show only routes where canRead === true.
 *
 * DO NOT call any API from this file.
 * Filtering is done by reading the already-stored permission state.
 */

export interface SidebarItem {
    /** Matches the routePath in the DB routes table — used for the permission check and icon
     *  lookup. Not necessarily a real mounted frontend route (see `navPath` below). */
    path: string;
    /** Display label */
    name: string;
    /**
     * Optional query string appended to the nav target (`navPath ?? path`) when navigating
     * (e.g. "?tab=foo"). Permission checks and icon lookup still key off `path` alone.
     */
    search?: string;
    /**
     * Overrides `path` for the actual `<NavLink to>` target when the permission-check path
     * isn't itself a mounted route — e.g. Incoming Courier is independently permissioned as
     * "/couriers/incoming" (a distinct DB route) but both Outgoing and Incoming render through
     * the single "/couriers" route, distinguished by `search`. Omit when `path` is itself the
     * real route (the common case).
     */
    navPath?: string;
    /** Optional child routes for grouped modules */
    children?: SidebarItem[];
}

/**
 * All possible sidebar entries.
 * The Sidebar component will show only entries where
 * the stored permissions include canRead === true for that path.
 */
export const ALL_SIDEBAR_ITEMS: SidebarItem[] = [
    { path: "/dashboard", name: "Dashboard" },
    {
        path: "/products",
        name: "Products",
        children: [
            { path: "/products", name: "Products" },
            { path: "/products", navPath: "/products/historical-serials", name: "Add Historical Record" },
        ],
    },
    { path: "/software",  name: "Software"  },
    { path: "/sells",     name: "Sells"     },
    {
        path: "/couriers",
        name: "Couriers",
        children: [
            { path: "/couriers", name: "Outgoing Couriers", search: "?direction=OUT" },
            { path: "/couriers/incoming", navPath: "/couriers", name: "Incoming Couriers", search: "?direction=IN" },
            { path: "/couriers-companies", name: "Courier Companies" },
        ],
    },
    { path: "/customers", name: "Customers" },
    { path: "/leads",     name: "Leads"     },
    { path: "/after-services", name: "After Services" },
    { path: "/complaints", name: "Complaints" },
    {
        path: "/tasks",
        name: "Tasks",
        children: [
            { path: "/tasks", name: "Tasks" },
            { path: "/projects", name: "Projects" },
        ],
    },
    { path: "/users",     name: "Users"     },
    {
        path: "/account",
        name: "Account",
        children: [
            { path: "/account/income", name: "Income" },
            { path: "/account/expense", name: "Expense" },
            { path: "/account/pending-bill", name: "Pending Bill" },
            { path: "/account/debited", name: "Debited" },
            { path: "/account/bank-accounts", name: "Manage Bank Account Details" },
            { path: "/account/bank-statement", name: "Bank Statement" },
            { path: "/account/personal", name: "Personal" },
        ],
    },
    {
        path: "/setting",
        name: "Settings",
        children: [
            { path: "/setting/route-setting", name: "Route Setting" },
            { path: "/setting/role-management", name: "Role Management" },
            { path: "/settings/platforms", name: "Platform Management" },
        ],
    },
];
