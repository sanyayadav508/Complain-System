import crypto from "node:crypto";
import { AppError, ERROR_CODES } from "../../shared/errors.js";
import { env } from "../config/env.js";

/**
 * Google Identity Services ID-token verification.
 *
 * The browser never proves who the user is: it only receives an ID token from
 * Google and forwards it. This module validates the RS256 signature against
 * Google's published JWKS and checks issuer, audience, expiry and the verified
 * email claim before the token is trusted. No client secret and no Google
 * password is involved, and the existing JWT session takes over afterwards.
 */

export const GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";

const GOOGLE_ISSUERS = new Set([
  "accounts.google.com",
  "https://accounts.google.com",
]);

const DEFAULT_CACHE_MS = 60 * 60 * 1000;
const MIN_CACHE_MS = 60 * 1000;
const MAX_CACHE_MS = 24 * 60 * 60 * 1000;
const CLOCK_SKEW_MS = 5 * 60 * 1000;

/** Cache of `{ keys: Map<kid, jwk>, expiresAt }`, shared by the process. */
let keyCache = null;
let keyRequest = null;

const invalid = (message = "Google sign-in could not be verified. Please try again.") =>
  new AppError(ERROR_CODES.UNAUTHENTICATED, message);

const decodePart = (part) => {
  try {
    return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
  } catch {
    throw invalid();
  }
};

const cacheTtlMs = (response) => {
  const header = response?.headers?.get?.("cache-control") || "";
  const match = /max-age\s*=\s*(\d+)/i.exec(header);
  const seconds = match ? Number(match[1]) : DEFAULT_CACHE_MS / 1000;

  if (!Number.isFinite(seconds) || seconds <= 0) return DEFAULT_CACHE_MS;
  return Math.min(Math.max(seconds * 1000, MIN_CACHE_MS), MAX_CACHE_MS);
};

const fetchGoogleKeys = async (fetchImpl) => {
  let response;

  try {
    response = await fetchImpl(GOOGLE_JWKS_URL, {
      headers: { Accept: "application/json" },
    });
  } catch {
    throw new AppError(
      ERROR_CODES.SERVICE_UNAVAILABLE,
      "Google sign-in is temporarily unavailable. Please try again."
    );
  }

  if (!response?.ok) {
    throw new AppError(
      ERROR_CODES.SERVICE_UNAVAILABLE,
      "Google sign-in is temporarily unavailable. Please try again."
    );
  }

  const body = await response.json().catch(() => null);
  const keys = new Map();

  for (const jwk of body?.keys || []) {
    if (jwk?.kid && jwk?.kty === "RSA" && jwk?.n && jwk?.e) {
      keys.set(jwk.kid, jwk);
    }
  }

  if (!keys.size) {
    throw new AppError(
      ERROR_CODES.SERVICE_UNAVAILABLE,
      "Google sign-in is temporarily unavailable. Please try again."
    );
  }

  keyCache = { keys, expiresAt: Date.now() + cacheTtlMs(response) };
  return keys;
};

const loadKeys = async (fetchImpl, { force = false } = {}) => {
  if (!force && keyCache && keyCache.expiresAt > Date.now()) {
    return keyCache.keys;
  }

  if (!force && keyRequest) return keyRequest;

  const request = fetchGoogleKeys(fetchImpl).finally(() => {
    if (keyRequest === request) keyRequest = null;
  });

  keyRequest = request;
  return request;
};

const keyFor = async (kid, fetchImpl) => {
  const keys = await loadKeys(fetchImpl);
  if (keys.has(kid)) return keys.get(kid);

  // Google rotates signing keys. One forced refresh handles a token signed
  // with a key published after our cached copy was fetched.
  const refreshed = await loadKeys(fetchImpl, { force: true });
  return refreshed.get(kid) || null;
};

const audienceMatches = (audience, clientId) => {
  if (Array.isArray(audience)) return audience.includes(clientId);
  return audience === clientId;
};

const emailVerified = (value) => value === true || value === "true";

/**
 * Public client configuration. The client ID is not a secret; the browser
 * needs it to initialise Google Identity Services. An empty value disables the
 * Google button while email/password sign-in keeps working.
 */
export const googleConfig = () => ({
  enabled: Boolean(env.google.clientId),
  clientId: env.google.clientId,
});

/**
 * Verify a Google ID token and return only the profile fields the application
 * needs. Throws an AppError for anything that is not a valid, verified token.
 */
export const verifyGoogleIdToken = async (
  token,
  { fetchImpl = globalThis.fetch, now = Date.now() } = {}
) => {
  const clientId = env.google.clientId;

  if (!clientId) {
    throw new AppError(
      ERROR_CODES.SERVICE_UNAVAILABLE,
      "Google sign-in is not configured on this server."
    );
  }

  if (typeof token !== "string" || token.length === 0) {
    throw invalid("Google did not return a sign-in token. Please try again.");
  }

  // A Google ID token is around 1 KB; reject anything absurd before parsing.
  if (token.length > 10_000) throw invalid();

  if (typeof fetchImpl !== "function") {
    throw new AppError(
      ERROR_CODES.SERVICE_UNAVAILABLE,
      "Google sign-in is temporarily unavailable. Please try again."
    );
  }

  const parts = token.split(".");

  if (parts.length !== 3) throw invalid();

  const [encodedHeader, encodedPayload, encodedSignature] = parts;
  const header = decodePart(encodedHeader);
  const payload = decodePart(encodedPayload);

  if (header?.alg !== "RS256" || !header?.kid) throw invalid();

  const jwk = await keyFor(header.kid, fetchImpl);

  if (!jwk) throw invalid();

  let signatureValid = false;

  try {
    const publicKey = crypto.createPublicKey({ key: jwk, format: "jwk" });
    signatureValid = crypto.verify(
      "RSA-SHA256",
      Buffer.from(`${encodedHeader}.${encodedPayload}`),
      publicKey,
      Buffer.from(encodedSignature, "base64url")
    );
  } catch {
    signatureValid = false;
  }

  if (!signatureValid) throw invalid();

  if (!GOOGLE_ISSUERS.has(payload?.iss)) throw invalid();

  if (!audienceMatches(payload?.aud, clientId)) throw invalid();

  if (payload?.azp && payload.azp !== clientId) throw invalid();

  const expiresAt = Number(payload?.exp);
  if (!Number.isFinite(expiresAt) || expiresAt * 1000 <= now) {
    throw invalid("Your Google sign-in expired. Please try again.");
  }

  const issuedAt = Number(payload?.iat);
  if (Number.isFinite(issuedAt) && issuedAt * 1000 > now + CLOCK_SKEW_MS) {
    throw invalid();
  }

  const notBefore = Number(payload?.nbf);
  if (Number.isFinite(notBefore) && notBefore * 1000 > now + CLOCK_SKEW_MS) {
    throw invalid();
  }

  const email = String(payload?.email || "").trim().toLowerCase();
  const subject = String(payload?.sub || "").trim();

  if (!subject || !email) throw invalid();
  if (!emailVerified(payload?.email_verified)) {
    throw invalid(
      "Your Google email address is not verified. Verify it with Google and try again."
    );
  }

  const picture = String(payload?.picture || "").trim();
  const name = String(payload?.name || "").trim().slice(0, 60);

  return {
    sub: subject,
    email,
    name,
    picture: /^https:\/\//i.test(picture) ? picture.slice(0, 1000) : "",
    givenName: String(payload?.given_name || "").trim().slice(0, 60),
    familyName: String(payload?.family_name || "").trim().slice(0, 60),
    emailVerified: true,
  };
};

/** Test hook: drop the in-memory JWKS cache. */
export const clearGoogleKeyCache = () => {
  keyCache = null;
  keyRequest = null;
};

export default { googleConfig, verifyGoogleIdToken, clearGoogleKeyCache };
