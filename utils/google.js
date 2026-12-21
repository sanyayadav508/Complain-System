/**
 * Loading helper for Google Identity Services.
 *
 * The official GIS script is loaded on demand instead of from index.html so the
 * static bundle keeps working without Google configured and the sign-in pages
 * stay in control of what is loaded.
 */

const SCRIPT_ID = "google-identity-services";
const SCRIPT_SRC = "https://accounts.google.com/gsi/client";

let loader = null;

export const loadGoogleIdentity = () => {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return Promise.reject(new Error("Google sign-in is only available in the browser."));
  }

  if (window.google?.accounts?.id) return Promise.resolve(window.google);
  if (loader) return loader;

  loader = new Promise((resolve, reject) => {
    const existing = document.getElementById(SCRIPT_ID);
    const script = existing || document.createElement("script");

    const onLoad = () => {
      if (window.google?.accounts?.id) {
        resolve(window.google);
        return;
      }

      loader = null;
      reject(new Error("Google Identity Services did not load."));
    };

    const onError = () => {
      loader = null;
      if (!existing) script.remove();
      reject(new Error("Google Identity Services could not be loaded."));
    };

    script.addEventListener("load", onLoad, { once: true });
    script.addEventListener("error", onError, { once: true });

    if (!existing) {
      script.id = SCRIPT_ID;
      script.src = SCRIPT_SRC;
      script.async = true;
      script.defer = true;
      document.head.appendChild(script);
    }
  });

  return loader;
};

/** Allow a later mount to retry after a network failure. */
export const resetGoogleIdentityLoader = () => {
  loader = null;
};
