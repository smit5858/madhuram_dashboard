/**
 * Realtime (Socket.IO) contract — mirrors backend/helper/realtimeEvents.js. Keep both in sync.
 *
 * Data events carry only identifiers ({ entity, action, id, ...}); the client never trusts them
 * for data, amounts or permissions — it just invalidates the matching React Query caches and the
 * pages refetch through the normal REST APIs.
 */
import type { NotificationData } from "@/services/notification.service";

/** Module data-change events, each delivered only to users who can read that module. */
export const DATA_EVENTS = [
  "sales:created",
  "sales:updated",
  "sales:cancelled",
  "courier:changed",
  "accounts:changed",
  "stock:changed",
  "customer:changed",
  "dashboard:changed",
  "leads:changed",
  "tasks:changed",
  "users:changed",
  "settings:changed",
  "afterServices:changed",
  "complaints:changed",
  "personal:changed",
] as const;

export type DataEvent = (typeof DATA_EVENTS)[number];

export interface RealtimePayload {
  /** e.g. "sale", "courier", "customer_ledger" */
  entity: string;
  /** e.g. "created", "updated", "cancelled", "payment_added" */
  action: string;
  id?: number;
  ids?: number[];
  saleId?: number;
  by: { id: number | null; name: string | null };
  /** ISO timestamp */
  at: string;
}

export const FORCE_LOGOUT_EVENT = "auth:force_logout" as const;

export interface ForceLogoutPayload {
  reason: string;
  at: string;
}

/** Bell/sidebar notification events emitted by backend services/notification.service.js#notify. */
export const NOTIFICATION_EVENTS = [
  "new_sale",
  "new_customer",
  "payment_received",
  "order_fulfilled",
  "order_delivered",
  "backorder_allocated",
  "incoming_courier_done",
  "expense_pending_approval",
  "expense_approved",
  "expense_rejected",
  "income_approved",
  "income_rejected",
  "pending_bill_created",
  "pending_bill_approved",
  "pending_bill_payment_submitted",
  "pending_bill_payment_verified",
  "pending_bill_payment_rejected",
  "pending_bill_partially_paid",
  "lead_created",
  "lead_approved",
  "lead_rejected",
  "task_assigned",
  "task_status_changed",
  "complaint_assigned",
  "complaint_status_changed",
  "complaint_issue_reported",
  "complaint_issue_resolved",
] as const;

export type NotificationEvent = (typeof NOTIFICATION_EVENTS)[number];

/** Payload of a notification event; extra fields vary by event (e.g. backorder_allocated). */
export interface NotificationEventPayload {
  notification?: NotificationData;
  saleId?: number;
  invoiceNumber?: string;
  productName?: string;
  allocatedQty?: number;
}

export type ServerToClientEvents = {
  [E in DataEvent]: (payload: RealtimePayload) => void;
} & {
  [E in NotificationEvent]: (payload: NotificationEventPayload) => void;
} & {
  [FORCE_LOGOUT_EVENT]: (payload: ForceLogoutPayload) => void;
};

/** The client never emits — rooms are joined server-side from the user's permissions. */
export type ClientToServerEvents = Record<string, never>;
