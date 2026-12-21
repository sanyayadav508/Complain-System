import { SESSION_KEYS } from "../shared/constants";

/**
 * Session storage only. Business data now lives in the shared service
 * (`utils/api.js`), so signing out must never wipe complaints or accounts.
 */

export const getToken = () => {
  try {
    return window.localStorage.getItem(SESSION_KEYS.token);
  } catch {
    return null;
  }
};

export const getUser = () => {
  try {
    const raw = window.localStorage.getItem(SESSION_KEYS.user);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
};

export const setSession = ({ token, user }) => {
  window.localStorage.setItem(SESSION_KEYS.token, token);
  window.localStorage.setItem(SESSION_KEYS.user, JSON.stringify(user));
};

export const clearSession = () => {
  window.localStorage.removeItem(SESSION_KEYS.token);
  window.localStorage.removeItem(SESSION_KEYS.user);
};

/** Kept for existing call sites that only clear the session. */
export const clearStorage = clearSession;

/**
 * A one-shot message survives a client-side redirect without adding query
 * parameters to the URL. Used for the "Signed in with Google" confirmation.
 */
const FLASH_KEY = "nagarik.flash";
const FLASH_TTL_MS = 5 * 60 * 1000;

export const setFlash = (message) => {
  if (!message) return;

  try {
    window.sessionStorage.setItem(
      FLASH_KEY,
      JSON.stringify({ message: String(message), at: Date.now() })
    );
  } catch {
    // Private browsing can reject storage; the redirect still works.
  }
};

export const consumeFlash = () => {
  try {
    const raw = window.sessionStorage.getItem(FLASH_KEY);
    if (!raw) return "";

    window.sessionStorage.removeItem(FLASH_KEY);
    const parsed = JSON.parse(raw);

    if (!parsed?.message) return "";
    if (Date.now() - Number(parsed.at || 0) > FLASH_TTL_MS) return "";

    return String(parsed.message);
  } catch {
    return "";
  }
};
