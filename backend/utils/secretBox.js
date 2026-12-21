import crypto from "node:crypto";
import { env } from "../config/env.js";

/**
 * Small AES-256-GCM helper for secrets that are optionally stored in the
 * database (currently the WhatsApp access token). The key is derived from the
 * Aadhaar encryption key when it is configured, otherwise from JWT_SECRET, so
 * an existing deployment does not need another mandatory environment variable.
 *
 * Values are versioned (`v1:iv:tag:ciphertext`) so the format can change later.
 */

const CIPHER = "aes-256-gcm";
const VERSION = "v1";

const key = () =>
  crypto
    .createHash("sha256")
    .update(`nagarik:secret-box:${env.aadhaar.encryptionKey || env.jwtSecret}`)
    .digest();

export const seal = (plain) => {
  const value = String(plain ?? "");
  if (!value) return "";

  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(CIPHER, key(), iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();

  return [VERSION, iv.toString("base64"), tag.toString("base64"), encrypted.toString("base64")].join(
    ":"
  );
};

/** Returns an empty string for empty/corrupt values instead of throwing. */
export const open = (payload) => {
  const raw = String(payload ?? "");
  if (!raw) return "";

  const [version, ivValue, tagValue, dataValue] = raw.split(":");
  if (version !== VERSION || !ivValue || !tagValue || !dataValue) return "";

  try {
    const decipher = crypto.createDecipheriv(CIPHER, key(), Buffer.from(ivValue, "base64"));
    decipher.setAuthTag(Buffer.from(tagValue, "base64"));
    return Buffer.concat([
      decipher.update(Buffer.from(dataValue, "base64")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    return "";
  }
};

export default { seal, open };
