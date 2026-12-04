import type { NotificationData } from "@/services/notification.service";

/** Sidebar entry that collects notifications the user has no better visible place for. */
const FALLBACK_ROUTE = "/dashboard";

/**
 * Candidate sidebar entries (`SidebarItem.path`, see sidebar-data.ts) for a notification, most
 * specific first. The first one the user can actually see in the sidebar gets the count, so a
 * notification is never counted on a hidden entry (e.g. a Courier user can't see Sells).
 */
const getCandidateRoutes = (n: NotificationData): string[] => {
  switch (n.type) {
    case "NEW_SALE":
      // The couriers-module copy is the "new shipment to dispatch" alert for the courier team.
      return n.recipientModule === "couriers" ? ["/couriers"] : ["/sells", "/account/income"];
    case "PAYMENT_RECEIVED":
      return ["/sells", "/account/income"];
    // Sent to the salesperson who created the sale once the courier team marks it Done.
    case "ORDER_FULFILLED":
      return ["/sells", "/couriers"];
    case "NEW_CUSTOMER":
      return ["/customers"];
    case "STOCK_LOW":
      return ["/products"];
    // Product-restocked alert for the employee whose Courier entry was waiting on this product
    // (see inventory.controller.js#notifyBackorderAllocations).
    case "BACKORDER_ALLOCATED":
      return ["/couriers"];
    case "INCOMING_COURIER_COMPLETED":
      return ["/couriers/incoming", "/couriers"];
    case "EXPENSE_PENDING_APPROVAL":
    case "EXPENSE_APPROVED":
    case "EXPENSE_REJECTED":
      return ["/account/expense"];
    case "PENDING_BILL_PENDING_APPROVAL":
    case "PENDING_BILL_APPROVED":
    case "PENDING_BILL_PAYMENT_SUBMITTED":
    case "PENDING_BILL_PAYMENT_VERIFIED":
    case "PENDING_BILL_PAYMENT_REJECTED":
    case "PENDING_BILL_PARTIALLY_PAID":
      return ["/account/pending-bill"];
    case "LEAD_APPROVAL_REQUIRED":
    case "LEAD_APPROVED":
    case "LEAD_REJECTED":
      return ["/leads"];
    case "TASK_ASSIGNED":
    case "TASK_STATUS_CHANGED":
      return ["/tasks"];
    default:
      return [];
  }
};

/**
 * The sidebar entry a notification is counted on: its first candidate the user can see, else
 * the Dashboard, else null (nowhere visible to put it).
 */
export const resolveNotificationRoute = (
  n: NotificationData,
  hasRouteAccess: (path: string) => boolean
): string | null =>
  [...getCandidateRoutes(n), FALLBACK_ROUTE].find((path) => hasRouteAccess(path)) ?? null;

/**
 * Sidebar route path the current location belongs to. Incoming Couriers renders through
 * "/couriers?direction=IN" but is its own sidebar entry ("/couriers/incoming").
 */
export const getSidebarRouteForLocation = (pathname: string, search: string): string => {
  const path = pathname.toLowerCase();
  if (path === "/couriers" && new URLSearchParams(search).get("direction")?.toUpperCase() === "IN") {
    return "/couriers/incoming";
  }
  return path;
};

/**
 * Broadcast socket rooms this user should join, mirroring the backend's
 * notification.controller.js#getAllowedBroadcastModules (which decides what the user may fetch).
 */
export const getNotificationRooms = (
  role: string | null | undefined,
  readableRoutePaths: string[]
): string[] => {
  if (role === "Admin") return ["admin", "account", "tasks"];
  const rooms = new Set<string>();
  for (const path of readableRoutePaths) {
    const p = path.toLowerCase();
    if (p.startsWith("/couriers")) rooms.add("couriers");
    if (p.startsWith("/account")) rooms.add("account");
    if (p === "/leads") rooms.add("leads");
  }
  return Array.from(rooms);
};
