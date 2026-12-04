import { useEffect, useMemo, useRef } from "react";
import { useDispatch, useSelector } from "react-redux";
import { useLocation } from "react-router-dom";
import type { RootState } from "@/store/store";
import { addNotification, markAsRead, setNotifications } from "@/store/slices/notificationSlice";
import notificationService, { type NotificationData } from "@/services/notification.service";
import { initSocket } from "@/services/socket.service";
import { playNotificationSound } from "@/shared/utils/notificationSound";
import {
  getNotificationRooms,
  getSidebarRouteForLocation,
  resolveNotificationRoute,
} from "@/shared/utils/notificationRoutes";

// Every socket event notify() / the customer controller emits (see backend `event:` fields).
const LIVE_NOTIFICATION_EVENTS = [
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
] as const;

/**
 * Loads the user's notifications, listens for live ones over the socket, and marks a route's
 * notifications as read once the user opens that route. Returns the unread count per sidebar
 * route path. Mount it once (the Sidebar does).
 *
 * @param hasRouteAccess - whether a sidebar route is visible to this user; keep it referentially
 *   stable (useCallback) since it drives memoization.
 */
const useNotifications = (hasRouteAccess: (path: string) => boolean) => {
  const dispatch = useDispatch();
  const location = useLocation();
  const items = useSelector((state: RootState) => state.notifications.items);
  const { userId, role, permissions } = useSelector((state: RootState) => state.auth);
  // Tracks notification ids we've already played a sound for, so a socket reconnect or a
  // duplicate emit for the same notification never plays the sound twice.
  const playedSoundIdsRef = useRef<Set<number>>(new Set());

  useEffect(() => {
    notificationService
      .getNotifications()
      .then((res) => {
        if (res.data?.success) {
          dispatch(setNotifications({ items: res.data.data, unreadCount: res.data.unreadCount }));
        }
      })
      .catch((err: unknown) => {
        console.error("Failed to fetch notifications:", err);
      });
  }, [dispatch]);

  // notify() emits a broadcast to a room named after its recipientModule ("couriers", "account",
  // "admin", ...), so join every module room this user is allowed to see, not just "all".
  const roomsKey = useMemo(
    () =>
      getNotificationRooms(
        role,
        (permissions ?? []).filter((p) => p.canRead).map((p) => p.routePath)
      ).join(","),
    [role, permissions]
  );

  useEffect(() => {
    const socket = initSocket("all", userId);
    roomsKey.split(",").filter(Boolean).forEach((room) => initSocket(room, userId));

    const handleNotification = (payload: { notification: NotificationData }) => {
      if (!payload?.notification) return;
      dispatch(addNotification(payload.notification));

      const notifId = payload.notification.id;
      if (notifId != null && !playedSoundIdsRef.current.has(notifId)) {
        playedSoundIdsRef.current.add(notifId);
        playNotificationSound();
      }
    };

    LIVE_NOTIFICATION_EVENTS.forEach((event) => socket.on(event, handleNotification));
    return () => {
      LIVE_NOTIFICATION_EVENTS.forEach((event) => socket.off(event, handleNotification));
    };
  }, [dispatch, userId, roomsKey]);

  // Unread notifications grouped by the sidebar route they're counted on.
  const unreadByRoute = useMemo(() => {
    const groups: Record<string, NotificationData[]> = {};
    for (const n of items) {
      if (n.isRead) continue;
      const route = resolveNotificationRoute(n, hasRouteAccess);
      if (!route) continue;
      (groups[route] ??= []).push(n);
    }
    return groups;
  }, [items, hasRouteAccess]);

  // Opening a route clears its badge: mark every unread notification counted on it as read.
  // Also re-runs when a live notification for the route the user is already on arrives.
  const currentRoute = getSidebarRouteForLocation(location.pathname, location.search);
  useEffect(() => {
    (unreadByRoute[currentRoute] ?? []).forEach((n) => {
      dispatch(markAsRead(n.id));
      notificationService.markRead(n.id).catch((err: unknown) => {
        console.error("Failed to mark notification as read:", err);
      });
    });
  }, [unreadByRoute, currentRoute, dispatch]);

  return useMemo(() => {
    const counts: Record<string, number> = {};
    for (const [route, list] of Object.entries(unreadByRoute)) counts[route] = list.length;
    return counts;
  }, [unreadByRoute]);
};

export default useNotifications;
