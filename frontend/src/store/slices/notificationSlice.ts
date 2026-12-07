import { createSlice, type PayloadAction } from "@reduxjs/toolkit";
import type { NotificationData } from "../../services/notification.service";

interface NotificationState {
  items: NotificationData[];
  unreadCount: number;
  /**
   * Entries whose notifications were still unread when the user opened their module (keys from
   * `highlightKey`), so the page can highlight them. Scoped to the sidebar route they were read
   * on; cleared once the user leaves that route (see useNotifications).
   */
  highlight: { route: string | null; keys: string[] };
}

const initialState: NotificationState = {
  items: [],
  unreadCount: 0,
  highlight: { route: null, keys: [] },
};

/** Key identifying one highlighted entry, e.g. "sale:12". */
export const highlightKey = (referenceType: string, referenceId: number | string) =>
  `${referenceType}:${referenceId}`;

const notificationSlice = createSlice({
  name: "notifications",
  initialState,
  reducers: {
    /** Load all notifications from the API */
    setNotifications: (
      state,
      action: PayloadAction<{ items: NotificationData[]; unreadCount: number }>
    ) => {
      state.items = action.payload.items;
      state.unreadCount = action.payload.unreadCount;
    },

    /** Prepend a new real-time notification (from WebSocket) */
    addNotification: (state, action: PayloadAction<NotificationData>) => {
      state.items = [action.payload, ...state.items];
      if (!action.payload.isRead) {
        state.unreadCount += 1;
      }
    },

    /** Mark a single notification as read */
    markAsRead: (state, action: PayloadAction<number>) => {
      const notif = state.items.find((n) => n.id === action.payload);
      if (notif && !notif.isRead) {
        notif.isRead = true;
        state.unreadCount = Math.max(0, state.unreadCount - 1);
      }
    },

    /** Highlight entries read on `route`; a different route replaces the previous highlights. */
    addHighlights: (state, action: PayloadAction<{ route: string; keys: string[] }>) => {
      const { route, keys } = action.payload;
      if (state.highlight.route !== route) {
        state.highlight = { route, keys: Array.from(new Set(keys)) };
        return;
      }
      state.highlight.keys = Array.from(new Set([...state.highlight.keys, ...keys]));
    },

    clearHighlights: (state) => {
      state.highlight = { route: null, keys: [] };
    },

    /** Mark all notifications as read */
    markAllAsRead: (state) => {
      state.items.forEach((n) => {
        n.isRead = true;
      });
      state.unreadCount = 0;
    },
  },
});

export const {
  setNotifications,
  addNotification,
  markAsRead,
  markAllAsRead,
  addHighlights,
  clearHighlights,
} = notificationSlice.actions;

export default notificationSlice.reducer;
