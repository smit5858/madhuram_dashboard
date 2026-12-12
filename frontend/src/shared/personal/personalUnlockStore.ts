import { useSyncExternalStore } from "react";

/**
 * Account → Personal unlock token (issued by POST /personal/unlock, valid 15 minutes).
 *
 * Kept in memory only — never sessionStorage — so a page refresh, a closed tab or logout always
 * locks Personal again. The backend is the real gate (middlewares/requirePersonalUnlock.js); this
 * store only decides which screen to show and which header to send.
 */
interface UnlockState {
  token: string | null;
  expiresAt: number | null;
}

let state: UnlockState = { token: null, expiresAt: null };
let expiryTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

const emit = () => listeners.forEach((l) => l());

export const clearPersonalUnlock = () => {
  if (expiryTimer) clearTimeout(expiryTimer);
  expiryTimer = null;
  if (state.token === null) return;
  state = { token: null, expiresAt: null };
  emit();
};

export const setPersonalUnlock = (token: string, expiresAt: number) => {
  if (expiryTimer) clearTimeout(expiryTimer);
  state = { token, expiresAt };
  // Auto-lock when the token expires.
  expiryTimer = setTimeout(clearPersonalUnlock, Math.max(0, expiresAt - Date.now()));
  emit();
};

/** The current token, or null when locked/expired. */
export const getPersonalUnlockToken = (): string | null => {
  if (!state.token || !state.expiresAt) return null;
  if (state.expiresAt <= Date.now()) {
    clearPersonalUnlock();
    return null;
  }
  return state.token;
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const getSnapshot = () => state;

/** Re-renders when Personal is unlocked, locked or expires. */
export const usePersonalUnlock = () => {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot);
  return { isUnlocked: Boolean(snapshot.token), expiresAt: snapshot.expiresAt };
};
