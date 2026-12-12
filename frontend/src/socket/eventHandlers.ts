/**
 * The ONE place that decides what a realtime event refreshes. Pages carry no socket code: they
 * keep their own useQuery hooks and refresh because the matching query groups are invalidated.
 */
import type { Query, QueryClient } from "@tanstack/react-query";
import {
  DASHBOARD_KEY_PREFIX,
  FORM_SOURCE_QUERY_KEYS,
  NON_REALTIME_QUERY_KEYS,
  QUERY_KEY_GROUPS,
} from "@/constants/queryKeys";
import type { DataEvent } from "./events";

type QueryGroup = keyof typeof QUERY_KEY_GROUPS | "dashboard";

/** Event -> query groups to invalidate. */
export const EVENT_INVALIDATIONS: Record<DataEvent, readonly QueryGroup[]> = {
  "sales:created": ["sales", "dashboard"],
  "sales:updated": ["sales", "dashboard"],
  "sales:cancelled": ["sales", "dashboard"],
  "courier:changed": ["courier"],
  "accounts:changed": ["accounts"],
  "stock:changed": ["stock"],
  "customer:changed": ["customers"],
  "dashboard:changed": ["dashboard"],
  "leads:changed": ["leads"],
  "tasks:changed": ["tasks"],
  "users:changed": ["users"],
  "settings:changed": ["settings"],
  "afterServices:changed": ["afterServices"],
  "complaints:changed": ["complaints"],
  "personal:changed": ["personal"],
};

/** Bulk operations fire many events at once — collect them and refetch once per window. */
const BATCH_WINDOW_MS = 300;

const rootKeyOf = (query: Query): string | null => {
  const root = query.queryKey[0];
  return typeof root === "string" ? root : null;
};

const matches = (root: string, keys: ReadonlySet<string>, includeDashboard: boolean) =>
  keys.has(root) || (includeDashboard && root.startsWith(DASHBOARD_KEY_PREFIX));

/**
 * Invalidate the given root keys. Lists/totals refetch now; queries feeding an open form only
 * go stale (refetch on next mount), so the user's in-progress edit is never reset.
 */
const invalidateRoots = (queryClient: QueryClient, keys: ReadonlySet<string>, includeDashboard: boolean) => {
  queryClient.invalidateQueries({
    predicate: (query) => {
      const root = rootKeyOf(query);
      return (
        !!root &&
        !NON_REALTIME_QUERY_KEYS.has(root) &&
        !FORM_SOURCE_QUERY_KEYS.has(root) &&
        matches(root, keys, includeDashboard)
      );
    },
  });
  queryClient.invalidateQueries({
    refetchType: "none",
    predicate: (query) => {
      const root = rootKeyOf(query);
      return !!root && FORM_SOURCE_QUERY_KEYS.has(root) && matches(root, keys, includeDashboard);
    },
  });
};

export interface RealtimeInvalidator {
  /** Queue the invalidations for an event; flushed together after a short window. */
  schedule: (event: DataEvent) => void;
  /** After a reconnect: refresh everything currently on screen, in case events were missed. */
  syncAll: () => void;
  dispose: () => void;
}

export const createInvalidator = (queryClient: QueryClient): RealtimeInvalidator => {
  const pendingKeys = new Set<string>();
  let pendingDashboard = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const flush = () => {
    timer = null;
    if (pendingKeys.size === 0 && !pendingDashboard) return;
    invalidateRoots(queryClient, new Set(pendingKeys), pendingDashboard);
    pendingKeys.clear();
    pendingDashboard = false;
  };

  return {
    schedule: (event) => {
      for (const group of EVENT_INVALIDATIONS[event]) {
        if (group === "dashboard") pendingDashboard = true;
        else QUERY_KEY_GROUPS[group].forEach((key) => pendingKeys.add(key));
      }
      if (!timer) timer = setTimeout(flush, BATCH_WINDOW_MS);
    },
    syncAll: () => {
      queryClient.invalidateQueries({
        predicate: (query) => {
          const root = rootKeyOf(query);
          return !!root && !NON_REALTIME_QUERY_KEYS.has(root) && !FORM_SOURCE_QUERY_KEYS.has(root);
        },
      });
      queryClient.invalidateQueries({
        refetchType: "none",
        predicate: (query) => {
          const root = rootKeyOf(query);
          return !!root && FORM_SOURCE_QUERY_KEYS.has(root);
        },
      });
    },
    dispose: () => {
      if (timer) clearTimeout(timer);
      timer = null;
      pendingKeys.clear();
      pendingDashboard = false;
    },
  };
};

/** Short toast text for another user's action, or null when it isn't worth interrupting for. */
export const describeForToast = (event: DataEvent, saleId: number | undefined, byName: string | null): string | null => {
  const who = byName ? ` by ${byName}` : "";
  const sale = saleId ? `Sale #${saleId}` : "A sale";
  if (event === "sales:created") return `${sale} added${who}`;
  if (event === "sales:cancelled") return `${sale} cancelled${who}`;
  return null;
};
