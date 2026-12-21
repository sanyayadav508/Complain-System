import crypto from "node:crypto";
import { AppError, ERROR_CODES } from "../../shared/errors.js";
import { signJwt, verifyJwt } from "../../shared/jwt.js";
import { mobileNumber, phoneDigits } from "../../shared/validation.js";
import { env } from "../config/env.js";
import * as otps from "../repositories/phoneOtp.repository.js";
import * as audit from "../repositories/audit.repository.js";
import { logger } from "../utils/logger.js";
import * as whatsapp from "./whatsapp.service.js";

/**
 * Mobile number ownership verification.
 *
 * A six-digit code is sent over WhatsApp, stored only as a keyed hash, limited
 * to five attempts and consumed on success. The short-lived signed token that
 * follows proves the number during registration or a profile change without
 * trusting a client-side flag.
 */

export const OTP_TTL_MINUTES = 10;
const OTP_TTL_MS = OTP_TTL_MINUTES * 60_000;
const RESEND_COOLDOWN_MS = 30_000;
const MAX_ATTEMPTS = 5;
const TOKEN_TTL_SECONDS = 15 * 60;

const hashCode = (digits, code, purpose) =>
  crypto
    .createHmac("sha256", env.jwtSecret)
    .update(`nagarik:phone-otp:${purpose}:${digits}:${code}`)
    .digest("hex");

const safeEqual = (left, right) => {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

const purposeFor = (value) =>
  ["registration", "profile", "login"].includes(value) ? value : "registration";

export const request = async (payload = {}, context = {}) => {
  let formatted;
  try {
    formatted = mobileNumber(payload.phone);
  } catch (error) {
    throw new AppError(ERROR_CODES.VALIDATION, "Enter a valid 10-digit mobile number.");
  }

  const normalised = whatsapp.normalizePhone(formatted);
  if (!normalised.valid) {
    throw new AppError(
      ERROR_CODES.VALIDATION,
      normalised.reason || "Enter a valid mobile number."
    );
  }

  const purpose = purposeFor(payload.purpose);
  const lastSent = await otps.lastSentAt(normalised.digits, purpose).catch(() => null);

  if (lastSent && Date.now() - new Date(lastSent).getTime() < RESEND_COOLDOWN_MS) {
    throw new AppError(
      ERROR_CODES.CONFLICT,
      "A verification code was just sent. Please wait a few seconds before requesting another."
    );
  }

  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
  const expiresAt = new Date(Date.now() + OTP_TTL_MS).toISOString();

  const record = await otps.create({
    phoneDigits: normalised.digits,
    codeHash: hashCode(normalised.digits, code, purpose),
    purpose,
    expiresAt,
  });

  const message = await whatsapp
    .queueMessage({
      phone: normalised.e164,
      templateKey: "phoneOtp",
      vars: { otp: code, minutes: OTP_TTL_MINUTES },
      userId: context.actorId || "",
      dedupeKey: `otp:${record.id}`,
      requireVerified: false,
      force: true,
    })
    .catch((error) => {
      logger.warn("WhatsApp OTP queue failed", { error: error.message });
      return null;
    });

  const sent =
    Boolean(message && ["queued", "sent", "delivered"].includes(message.status)) &&
    whatsapp.isConfigured(await whatsapp.credentials().catch(() => null));

  if (!sent) {
    logger.info("Phone verification code generated without WhatsApp delivery", {
      phone: whatsapp.maskPhone(normalised.e164),
      purpose,
    });
  }

  await audit.record({
    actorId: context.actorId || null,
    action: "auth.phone_otp_requested",
    entity: "user",
    entityId: context.actorId || "",
    ip: context.ip,
    userAgent: context.userAgent,
    metadata: {
      phone: whatsapp.maskPhone(normalised.e164),
      purpose,
      sent,
      channel: sent ? "whatsapp" : "log",
    },
  });

  return {
    sent,
    channel: sent ? "whatsapp" : "log",
    phone: whatsapp.maskPhone(normalised.e164),
    expiresInMinutes: OTP_TTL_MINUTES,
    expiresAt,
    // Only exposed outside production, and only when the provider is not
    // configured, so local/demo installs can still complete the flow.
    ...(!env.isProduction && env.whatsapp.exposeOtp && !sent ? { devCode: code } : {}),
  };
};

export const verify = async (payload = {}, context = {}) => {
  let formatted;
  try {
    formatted = mobileNumber(payload.phone);
  } catch {
    throw new AppError(ERROR_CODES.VALIDATION, "Enter a valid 10-digit mobile number.");
  }

  const normalised = whatsapp.normalizePhone(formatted);
  const purpose = purposeFor(payload.purpose);
  const code = String(payload.code ?? "").replace(/\D/g, "").slice(0, 6);

  if (!normalised.valid) {
    throw new AppError(ERROR_CODES.VALIDATION, "Enter a valid mobile number.");
  }
  if (code.length !== 6) {
    throw new AppError(ERROR_CODES.VALIDATION, "Enter the 6-digit code from WhatsApp.");
  }

  const record = await otps.latestActive(normalised.digits, purpose);
  if (!record) {
    throw new AppError(
      ERROR_CODES.VALIDATION,
      "That code has expired. Request a new verification code."
    );
  }

  if (Number(record.attempts || 0) >= MAX_ATTEMPTS) {
    throw new AppError(
      ERROR_CODES.FORBIDDEN,
      "Too many incorrect attempts. Request a new verification code."
    );
  }

  const expected = hashCode(normalised.digits, code, purpose);
  if (!safeEqual(expected, record.code_hash)) {
    await otps.incrementAttempts(record.id);
    throw new AppError(
      ERROR_CODES.VALIDATION,
      "That verification code is incorrect. Check the message and try again."
    );
  }

  await otps.consume(record.id);

  const verificationToken = await signJwt(
    { typ: "phone-verify", phone: normalised.digits, purpose },
    env.jwtSecret,
    TOKEN_TTL_SECONDS
  );

  await audit.record({
    actorId: context.actorId || null,
    action: "auth.phone_verified",
    entity: "user",
    entityId: context.actorId || "",
    ip: context.ip,
    userAgent: context.userAgent,
    metadata: { phone: whatsapp.maskPhone(normalised.e164), purpose },
  });

  return {
    verificationToken,
    phone: whatsapp.maskPhone(normalised.e164),
    message: "Mobile number verified.",
  };
};

/**
 * Validate a verification token against the number being saved. Throws a
 * user-facing error when the token is missing, expired or for another number.
 */
export const assertVerified = async (token, phone, purpose = "registration") => {
  if (!token) {
    throw new AppError(
      ERROR_CODES.VALIDATION,
      "Verify your mobile number with the WhatsApp code before continuing."
    );
  }

  const digits = phoneDigits(phone);

  try {
    const claims = await verifyJwt(String(token), env.jwtSecret);
    if (claims?.typ !== "phone-verify" || String(claims?.phone || "") !== digits) {
      throw new Error("mismatch");
    }
    if (claims.purpose !== purpose) {
      // A token issued for a profile change cannot be reused at registration
      // (and vice versa).
      throw new Error("purpose");
    }
  } catch {
    throw new AppError(
      ERROR_CODES.VALIDATION,
      "Your mobile verification expired. Request a new code and try again."
    );
  }

  return true;
};

export default { request, verify, assertVerified, OTP_TTL_MINUTES };
