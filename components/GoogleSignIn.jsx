import { useEffect, useRef, useState } from "react";
import { USE_REMOTE_API } from "../shared/config";
import { call } from "../utils/api";
import { loadGoogleIdentity, resetGoogleIdentityLoader } from "../utils/google";

/**
 * Official Google Identity Services button.
 *
 * Security lives on the server: this component only forwards the ID token
 * Google returns. The button is hidden when the API is unavailable or Google is
 * not configured, so email/password sign-in always remains the fallback.
 */
export default function GoogleSignIn({ onCredential, onError, busy = false, disabled = false }) {
  const buttonRef = useRef(null);
  const credentialRef = useRef(onCredential);
  const errorRef = useRef(onError);
  const [config, setConfig] = useState(null);
  const [status, setStatus] = useState(USE_REMOTE_API ? "loading" : "offline");

  credentialRef.current = onCredential;
  errorRef.current = onError;

  useEffect(() => {
    if (!USE_REMOTE_API) {
      setStatus("offline");
      return undefined;
    }

    let cancelled = false;

    call("googleConfig")
      .then((result) => {
        if (cancelled) return;

        if (!result?.enabled || !result?.clientId) {
          setStatus("disabled");
          return;
        }

        setConfig(result);
        setStatus("loading");
      })
      .catch(() => {
        if (cancelled) return;
        setStatus("unavailable");
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!config?.clientId) return undefined;

    let cancelled = false;
    const element = buttonRef.current;

    loadGoogleIdentity()
      .then((google) => {
        if (cancelled || !element) return;

        google.accounts.id.initialize({
          client_id: config.clientId,
          auto_select: false,
          cancel_on_tap_outside: true,
          ux_mode: "popup",
          callback: (response) => {
            if (response?.credential) {
              credentialRef.current?.(response.credential);
            } else {
              errorRef.current?.("Google sign-in was cancelled. Please try again.");
            }
          },
        });

        const width = Math.max(200, Math.min(400, element.clientWidth || 360));
        element.innerHTML = "";
        google.accounts.id.renderButton(element, {
          type: "standard",
          theme: "outline",
          size: "large",
          text: "continue_with",
          shape: "pill",
          logo_alignment: "left",
          width,
        });

        setStatus("ready");
      })
      .catch(() => {
        if (cancelled) return;
        resetGoogleIdentityLoader();
        setStatus("unavailable");
      });

    return () => {
      cancelled = true;
    };
  }, [config]);

  if (status === "disabled") return null;

  if (status === "loading") {
    // Keep the button container mounted while the config and GIS script load;
    // the render effect needs that element's ref.
    return (
      <div className="google-signin is-loading" aria-busy="true">
        <div className="auth-divider"><span>or</span></div>
        <div ref={buttonRef} className="google-button" />
        <p className="google-status" role="status">
          <span className="google-spinner" aria-hidden="true" /> Loading Google sign-in…
        </p>
      </div>
    );
  }

  if (status === "offline") {
    return (
      <div className="google-signin">
        <div className="auth-divider"><span>or</span></div>
        <p className="google-note">
          Google sign-in needs the city API. Use email and password in offline mode.
        </p>
      </div>
    );
  }

  if (status === "unavailable") {
    return (
      <div className="google-signin">
        <div className="auth-divider"><span>or</span></div>
        <p className="google-note" role="status">
          Google sign-in could not be loaded. Check your connection or use email and password.
        </p>
      </div>
    );
  }

  return (
    <div
      className={`google-signin${busy ? " is-busy" : ""}${disabled ? " is-disabled" : ""}`}
      aria-busy={busy}
    >
      <div className="auth-divider"><span>or</span></div>
      <div
        ref={buttonRef}
        className="google-button"
        aria-disabled={disabled || busy}
      />
      {busy && (
        <p className="google-status" role="status">
          <span className="google-spinner" aria-hidden="true" /> Signing you in with Google…
        </p>
      )}
    </div>
  );
}
