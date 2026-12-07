import { useEffect, useMemo, useRef } from "react";
import { useDispatch, useSelector } from "react-redux";
import { useLocation } from "react-router-dom";
import type { RootState } from "@/store/store";
import {
  addHighlights,
  addNotification,
  clearHighlights,
  highlightKey,
  markAsRead,
  setNotifications,
} from "@/store/slices/notificationSlice";
import notificationService, { type NotificationData } from "@/services/notification.service";
import { useSocket } from "@/socket/SocketProvider";
import { NOTIFICATION_EVENTS, type NotificationEventPayload } from "@/socket/events";
import { playNotificationSound } from "@/shared/utils/notificationSound";
import { getSidebarRouteForLocation, resolveNotificationRoute } from "@/shared/utils/notificationRoutes";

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
  const { socket } = useSocket();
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

  // The server joins this user to every notification room they may see (see backend socket.js),
  // so the app-wide socket only needs to listen.
  useEffect(() => {
    if (!socket) return;

    const handleNotification = (payload: NotificationEventPayload) => {
      if (!payload?.notification) return;
      dispatch(addNotification(payload.notification));

      const notifId = payload.notification.id;
      if (notifId != null && !playedSoundIdsRef.current.has(notifId)) {
        playedSoundIdsRef.current.add(notifId);
        playNotificationSound();
      }
    };

    NOTIFICATION_EVENTS.forEach((event) => socket.on(event, handleNotification));
    return () => {
      NOTIFICATION_EVENTS.forEach((event) => socket.off(event, handleNotification));
    };
  }, [dispatch, socket]);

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

  // Leaving the highlighted route (its own sub-pages, e.g. a Pending Bill account, still count)
  // drops its highlights, so they never outlive the visit that marked them read. Declared before
  // the effect below so a route change clears the old route before the new one's are added.
  const highlightRoute = useSelector((state: RootState) => state.notifications.highlight.route);
  useEffect(() => {
    if (highlightRoute && currentRoute !== highlightRoute && !currentRoute.startsWith(`${highlightRoute}/`)) {
      dispatch(clearHighlights());
    }
  }, [currentRoute, highlightRoute, dispatch]);

  // The entries those notifications point to stay highlighted on the page until the user leaves it.
  useEffect(() => {
    const unread = unreadByRoute[currentRoute] ?? [];
    const keys = unread
      .filter((n) => n.referenceType && n.referenceId != null)
      .map((n) => highlightKey(n.referenceType as string, n.referenceId as number));
    if (keys.length) dispatch(addHighlights({ route: currentRoute, keys }));

    unread.forEach((n) => {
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
