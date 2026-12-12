/**
 * One Socket.IO connection for the whole app.
 *
 * - Connects only while logged in (token in Redux), disconnects on logout, and reconnects with the
 *   new token after login. Every (re)connect reads the CURRENT token from sessionStorage, which is
 *   where http-service.ts writes a refreshed access token.
 * - Routes every data event through eventHandlers.ts (query invalidation) — pages need no socket
 *   code. Components that need a raw event (bell notifications, courier highlight) use useSocket().
 * - auth:force_logout clears the session and the query cache, then sends the user to login.
 */
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useDispatch, useSelector } from "react-redux";
import { useQueryClient } from "@tanstack/react-query";
import { io, type Socket } from "socket.io-client";
import toast from "react-hot-toast";
import type { RootState } from "@/store/store";
import { logout } from "@/store/slices/authSlice";
import { clearPersonalUnlock } from "@/shared/personal/personalUnlockStore";
import notificationService from "@/services/notification.service";
import { createInvalidator, describeForToast } from "./eventHandlers";
import {
  DATA_EVENTS,
  FORCE_LOGOUT_EVENT,
  type ClientToServerEvents,
  type RealtimePayload,
  type ServerToClientEvents,
} from "./events";

export type AppSocket = Socket<ServerToClientEvents, ClientToServerEvents>;
export type SocketStatus = "connected" | "connecting" | "disconnected";

interface SocketContextValue {
  socket: AppSocket | null;
  status: SocketStatus;
}

const SocketContext = createContext<SocketContextValue>({ socket: null, status: "disconnected" });

// Socket.IO treats a URL path as a namespace, so split VITE_APP_BASE_URL into origin + path:
// "https://host/api" connects to https://host with path "/api/socket.io".
const BACKEND = new URL(import.meta.env.VITE_APP_BASE_URL ?? "http://localhost:3000", window.location.origin);
const SOCKET_PATH = `${BACKEND.pathname.replace(/\/+$/, "")}/socket.io`;
const MAX_AUTH_RETRIES = 3;
const RATE_LIMIT_RETRY_MS = 30_000;

/** Latest access token — http-service.ts stores refreshed tokens in sessionStorage only. */
const readToken = (): string | null => {
  try {
    const saved = sessionStorage.getItem("auth");
    return saved ? ((JSON.parse(saved) as { token?: string | null }).token ?? null) : null;
  } catch {
    return null;
  }
};

const errorCode = (err: Error): string | undefined =>
  (err as Error & { data?: { code?: string } }).data?.code;

export const SocketProvider = ({ children }: { children: ReactNode }) => {
  const dispatch = useDispatch();
  const queryClient = useQueryClient();
  const token = useSelector((state: RootState) => state.auth.token);
  const userId = useSelector((state: RootState) => state.auth.userId);
  const [value, setValue] = useState<SocketContextValue>({ socket: null, status: "disconnected" });

  // Read inside socket handlers without reconnecting when it changes.
  const userIdRef = useRef(userId);
  useEffect(() => {
    userIdRef.current = userId;
  }, [userId]);

  useEffect(() => {
    if (!token) return;

    let disposed = false;
    let hasConnected = false;
    let authRetries = 0;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const socket: AppSocket = io(BACKEND.origin, {
      path: SOCKET_PATH,
      transports: ["websocket"],
      auth: (cb) => cb({ token: readToken() ?? token }),
      reconnectionDelayMax: 10_000,
    });
    const invalidator = createInvalidator(queryClient);
    const setStatus = (status: SocketStatus) => {
      if (!disposed) setValue({ socket, status });
    };
    const retryLater = (ms: number) => {
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = setTimeout(() => {
        if (!disposed && readToken()) socket.connect();
        else setStatus("disconnected");
      }, ms);
    };

    setStatus("connecting");

    socket.on("connect", () => {
      authRetries = 0;
      setStatus("connected");
      // Anything that changed while we were offline: refresh what's on screen.
      if (hasConnected) invalidator.syncAll();
      hasConnected = true;
    });

    socket.on("disconnect", (reason) => {
      setStatus("connecting");
      // Server-side close (token expired, permissions re-checked): socket.io won't retry on its own.
      if (reason === "io server disconnect") retryLater(1000);
    });

    socket.on("connect_error", (err) => {
      setStatus("connecting");
      const code = errorCode(err);
      if (code === "RATE_LIMITED") {
        retryLater(RATE_LIMIT_RETRY_MS);
      } else if (code === "AUTH_FAILED") {
        // Usually an expired access token: one authenticated REST call lets http-service's 401
        // interceptor refresh it (or send the user to login if the session is really over).
        if (authRetries >= MAX_AUTH_RETRIES) {
          setStatus("disconnected");
          return;
        }
        authRetries += 1;
        notificationService
          .getNotifications(undefined, 1)
          .catch(() => undefined)
          .finally(() => retryLater(1000 * authRetries));
      }
      // Any other error (network): socket.io's own reconnection keeps trying.
    });

    DATA_EVENTS.forEach((event) => {
      socket.on(event, (payload: RealtimePayload) => {
        invalidator.schedule(event);
        if (payload.by?.id != null && payload.by.id === userIdRef.current) return; // own action
        const message = describeForToast(event, payload.saleId ?? payload.id, payload.by?.name ?? null);
        if (message) toast(message, { id: `${event}-${payload.saleId ?? payload.id ?? payload.at}`, icon: "🔔" });
      });
    });

    socket.on(FORCE_LOGOUT_EVENT, () => {
      disposed = true;
      socket.disconnect();
      queryClient.clear();
      clearPersonalUnlock();
      dispatch(logout());
      toast.error("Your session has ended. Please log in again.");
      if (window.location.pathname !== "/") window.location.assign("/");
    });

    return () => {
      disposed = true;
      if (retryTimer) clearTimeout(retryTimer);
      invalidator.dispose();
      socket.removeAllListeners();
      socket.disconnect();
      setValue({ socket: null, status: "disconnected" });
    };
  }, [token, queryClient, dispatch]);

  return <SocketContext.Provider value={value}>{children}</SocketContext.Provider>;
};

// eslint-disable-next-line react-refresh/only-export-components
export const useSocket = () => useContext(SocketContext);
