import { useCallback, useMemo } from "react";
import { useSelector } from "react-redux";
import type { RootState } from "@/store/store";
import { highlightKey } from "@/store/slices/notificationSlice";

/** Row classes for an entry that was unread when the user opened the page. */
export const UNREAD_ROW_CLASS = "bg-blue-50/70 hover:bg-blue-100/60 shadow-[inset_4px_0_0_0_#3b82f6]";

/**
 * Tells a list page which of its entries had an unread notification when the user opened it
 * (see useNotifications, which records them while marking the notifications read).
 *
 * @returns `isUnread(referenceType, id)`, where referenceType matches the backend notify()
 *   payload, e.g. "sale", "courier", "accountEntry", "pendingBill", "lead", "task".
 */
const useUnreadHighlight = () => {
  const keys = useSelector((state: RootState) => state.notifications.highlight.keys);
  const keySet = useMemo(() => new Set(keys), [keys]);

  return useCallback(
    (referenceType: string, id: number | string | null | undefined) =>
      id != null && keySet.has(highlightKey(referenceType, id)),
    [keySet]
  );
};

export default useUnreadHighlight;
