import crypto from "node:crypto";
import { AppError, ERROR_CODES } from "../../shared/errors.js";
import { signJwt, verifyJwt } from "../../shared/jwt.js";
import { hashPassword, verifyPassword } from "../../shared/password.js";
import {
  ROLES,
  TOKEN_TTL_SECONDS,
  USER_STATUS,
} from "../../shared/constants.js";
import {
  aadhaarNumber,
  emailAddress,
  loginIdentifier,
  mobileNumber,
  optionalEmail,
  password as passwordRule,
  phoneDigits,
  phoneNumber,
  requiredText,
} from "../../shared/validation.js";
import { env } from "../config/env.js";
import * as users from "../repositories/user.repository.js";
import * as wards from "../repositories/ward.repository.js";
import * as notifications from "../repositories/notification.repository.js";
import * as resets from "../repositories/passwordReset.repository.js";
import * as settings from "../repositories/settings.repository.js";
import * as audit from "../repositories/audit.repository.js";
import { publicUser } from "../utils/serialize.js";
import {
  aadhaarLast4,
  encryptAadhaar,
  hashAadhaar,
} from "../utils/aadhaar.js";
import { withTransaction } from "../config/database.js";
import * as google from "./google.service.js";
import * as phones from "./phone.service.js";

const hashResetToken = (token) => crypto.createHash("sha256").update(token).digest("hex");

const tokenFor = async (user, overrides = {}) => {
  const ttl = TOKEN_TTL_SECONDS[user.role] || TOKEN_TTL_SECONDS[ROLES.USER];

  return signJwt(
    {
      sub: user.id,
      role: user.role,
      name: user.name,
      email: user.email,
      tv: user.token_version,
      ...overrides,
    },
    env.jwtSecret,
    ttl
  );
};

const requireWard = async (wardId) => {
  if (!wardId) return "";

  const ward = await wards.findRowById(wardId);
  if (!ward) throw new AppError(ERROR_CODES.VALIDATION, "Choose a valid ward.");
  return ward.id;
};

/** Verify a bearer token and re-check the account on every request. */
export const authenticateToken = async (token) => {
  const claims = await verifyJwt(token, env.jwtSecret);
  const user = await users.findById(claims.sub);

  if (!user) {
    throw new AppError(ERROR_CODES.UNAUTHENTICATED, "Your account no longer exists. Please sign in again.");
  }

  if (user.status === USER_STATUS.BLOCKED) {
    throw new AppError(ERROR_CODES.BLOCKED, "Your account has been blocked. Contact the city office.");
  }

  if (Number(claims.tv || 0) !== Number(user.token_version || 0)) {
    throw new AppError(
      ERROR_CODES.UNAUTHENTICATED,
      "Your session ended because the password changed. Please sign in again."
    );
  }

  return { user, claims };
};

export const register = async (payload = {}, context = {}) => {
  const config = await settings.get();

  if (!config.allowRegistration) {
    throw new AppError(
      ERROR_CODES.FORBIDDEN,
      "New registrations are closed right now. Contact the city office for help."
    );
  }

  const name = requiredText(payload.name, { field: "Full name", min: 2, max: 60 });
  const email = optionalEmail(payload.email);
  const rawPassword = passwordRule(payload.password);
  const phone = mobileNumber(payload.phone);
  const aadhaar = aadhaarNumber(payload.aadhaarNumber ?? payload.aadhaar);
  const wardId = await requireWard(payload.wardId ? String(payload.wardId) : "");

  // The number is used for WhatsApp updates, so it must be proved with a
  // one-time code before the account is created. Installations that explicitly
  // disable the requirement keep the old flow but start unverified.
  let phoneVerified = false;
  if (config.requirePhoneVerification !== false || payload.phoneVerificationToken) {
    await phones.assertVerified(payload.phoneVerificationToken, phone, "registration");
    phoneVerified = true;
  }

  if (email && (await users.findByEmail(email))) {
    throw new AppError(ERROR_CODES.EMAIL_TAKEN, "An account with that email already exists.");
  }

  if (await users.phoneTaken(phoneDigits(phone))) {
    throw new AppError(ERROR_CODES.CONFLICT, "That mobile number is already registered.");
  }

  const aadhaarHash = hashAadhaar(aadhaar);

  if (await users.aadhaarHashTaken(aadhaarHash)) {
    throw new AppError(ERROR_CODES.CONFLICT, "That Aadhaar number is already registered.");
  }

  const encryptedAadhaar = encryptAadhaar(aadhaar);
  const last4 = aadhaarLast4(aadhaar);
  const passwordHash = await hashPassword(rawPassword);

  const user = await users.create({
    name,
    email,
    phone,
    wardId,
    role: ROLES.USER,
    status: USER_STATUS.ACTIVE,
    passwordHash,
    aadhaarNumber: encryptedAadhaar,
    aadhaarLast4: last4,
    aadhaarHash,
    aadhaarVerified: false,
    aadhaarVerifiedAt: null,
    verificationStatus: "Pending",
    verificationRemarks: "",
    aadhaarSubmittedAt: new Date().toISOString(),
    phoneVerified,
    phoneVerifiedAt: phoneVerified ? new Date().toISOString() : null,
  });

  await notifications.create({
    userId: user.id,
    title: "Welcome to Nagarik Bhopal",
    body: "Track your reports, upvote issues around you and follow the fix.",
    type: "system",
  });

  await notifications.create({
    userId: user.id,
    title: "Aadhaar verification submitted",
    body: `Your Aadhaar ending ${last4} is waiting for city office review. You can submit complaints once it is verified.`,
    type: "system",
  });

  await notifications.createForUsers(await users.listAdminIds(), {
    title: "New Aadhaar verification request",
    body: `${user.name} submitted Aadhaar ending ${last4} for verification.`,
    type: "admin",
  });

  await audit.record({
    actorId: user.id,
    action: "auth.register",
    entity: "user",
    entityId: user.id,
    ip: context.ip,
    userAgent: context.userAgent,
  });

  await audit.record({
    actorId: user.id,
    action: "aadhaar.submitted",
    entity: "user",
    entityId: user.id,
    ip: context.ip,
    userAgent: context.userAgent,
    metadata: { last4, source: "registration", status: "Pending" },
  });

  return { token: await tokenFor(user), user: publicUser(user) };
};

/**
 * Complete or retry Aadhaar verification from the resident profile. Login is
 * never gated on this; only complaint submission is.
 */
export const submitAadhaar = async (actor, payload = {}, context = {}) => {
  if (!actor || actor.role !== ROLES.USER) {
    throw new AppError(
      ERROR_CODES.FORBIDDEN,
      "Only resident accounts have Aadhaar verification."
    );
  }

  if (actor.verification_status === "Verified" || actor.aadhaar_verified) {
    throw new AppError(ERROR_CODES.CONFLICT, "Your identity is already verified.");
  }

  const aadhaar = aadhaarNumber(payload.aadhaarNumber ?? payload.aadhaar);
  const aadhaarHash = hashAadhaar(aadhaar);

  if (await users.aadhaarHashTaken(aadhaarHash, actor.id)) {
    throw new AppError(ERROR_CODES.CONFLICT, "That Aadhaar number is already registered.");
  }

  const encryptedAadhaar = encryptAadhaar(aadhaar);
  const last4 = aadhaarLast4(aadhaar);
  const updated = await users.updateAadhaar(actor.id, {
    encrypted: encryptedAadhaar,
    last4,
    hash: aadhaarHash,
  });

  if (!updated) {
    throw new AppError(ERROR_CODES.NOT_FOUND, "That resident account could not be found.");
  }

  await notifications.create({
    userId: updated.id,
    title: "Aadhaar verification submitted",
    body: `Your Aadhaar ending ${last4} is waiting for city office review. You can submit complaints once it is verified.`,
    type: "system",
  });

  await notifications.createForUsers(await users.listAdminIds(), {
    title: "New Aadhaar verification request",
    body: `${updated.name} submitted Aadhaar ending ${last4} for verification.`,
    type: "admin",
  });

  await audit.record({
    actorId: updated.id,
    action: "aadhaar.submitted",
    entity: "user",
    entityId: updated.id,
    ip: context.ip,
    userAgent: context.userAgent,
    metadata: { last4, source: "profile", status: "Pending" },
  });

  return {
    user: publicUser(updated),
    message: "Aadhaar submitted. The city office will review it shortly.",
  };
};

export const login = async (
  payload = {},
  { admin = false, officer = false, context = {} } = {}
) => {
  // The resident form sends `identifier`; the staff forms send `email`.
  const identifier = loginIdentifier(payload.identifier ?? payload.email ?? "");
  const password = String(payload.password ?? "");

  if (!password) {
    throw new AppError(ERROR_CODES.VALIDATION, "Password is required.");
  }

  const user =
    identifier.type === "email"
      ? await users.findByEmail(identifier.value)
      : await users.findByPhone(identifier.value);

  const matches = user ? await verifyPassword(password, user.password_hash) : false;

  if (!user || !matches) {
    await audit.record({
      action: "auth.login.failed",
      entity: "user",
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: { identifierType: identifier.type, admin, officer },
    });
    throw new AppError(ERROR_CODES.INVALID_CREDENTIALS, "Email/mobile or password is incorrect.");
  }

  if (user.status === USER_STATUS.BLOCKED) {
    throw new AppError(ERROR_CODES.BLOCKED, "This account is blocked. Contact the city office.");
  }

  if (admin && user.role !== ROLES.ADMIN) {
    throw new AppError(
      ERROR_CODES.FORBIDDEN,
      "This account does not have administrator access."
    );
  }

  if (officer && user.role !== ROLES.OFFICER) {
    throw new AppError(
      ERROR_CODES.FORBIDDEN,
      "This account does not have sanitation officer access."
    );
  }

  if (!admin && !officer && user.role !== ROLES.USER) {
    throw new AppError(
      ERROR_CODES.FORBIDDEN,
      user.role === ROLES.OFFICER
        ? "Officer accounts must use the officer sign-in page."
        : "Administrators must use the admin sign-in page."
    );
  }

  await users.touchLogin(user.id);

  const action = admin
    ? "auth.admin_login"
    : officer
      ? "auth.officer_login"
      : "auth.login";

  await audit.record({
    actorId: user.id,
    action,
    entity: "user",
    entityId: user.id,
    ip: context.ip,
    userAgent: context.userAgent,
  });

  return { token: await tokenFor(user), user: publicUser(user) };
};

export const officerLogin = (payload = {}, options = {}) =>
  login(payload, { ...options, officer: true });

export const adminLogin = (payload = {}, options = {}) =>
  login(payload, { ...options, admin: true });

/** Public configuration the browser needs to render Google Identity Services. */
export const googleConfig = () => google.googleConfig();

const requireCitizenForGoogle = (user) => {
  if (!user) {
    throw new AppError(ERROR_CODES.NOT_FOUND, "That account could not be found. Please try again.");
  }

  if (user.status === USER_STATUS.BLOCKED) {
    throw new AppError(ERROR_CODES.BLOCKED, "This account is blocked. Contact the city office.");
  }

  if (user.role !== ROLES.USER) {
    throw new AppError(
      ERROR_CODES.FORBIDDEN,
      user.role === ROLES.OFFICER
        ? "Officer accounts must use the officer sign-in page."
        : "Administrators must use the admin sign-in page."
    );
  }

  return user;
};

const googleDisplayName = (profile) => {
  const fallback = String(profile.email || "")
    .split("@")[0]
    .replace(/[._-]+/g, " ")
    .trim();
  const candidate = String(profile.name || "").trim().slice(0, 60) || fallback || "Resident";
  return candidate.length >= 2 ? candidate : `${candidate} user`;
};

/**
 * Sign in (or create a resident account) with a Google ID token.
 *
 * The token was already verified by `google.service.js`. Existing email
 * accounts are linked to the Google subject instead of creating a duplicate;
 * staff accounts are never allowed through this door.
 */
export const googleLogin = async (payload = {}, context = {}) => {
  const credential = payload.credential ?? payload.idToken ?? payload.token ?? "";
  const profile = await google.verifyGoogleIdToken(credential);
  const email = emailAddress(profile.email);

  let user = await users.findByGoogleId(profile.sub);
  let action = "auth.google_login";
  let linked = false;
  let isNew = false;

  if (user) {
    requireCitizenForGoogle(user);

    // Keep the latest Google picture without overwriting a custom photo the
    // resident may have set elsewhere.
    if (!user.profile_photo && profile.picture) {
      user =
        (await users.linkGoogleAccount(user.id, {
          googleId: profile.sub,
          profilePhoto: profile.picture,
        })) || user;
    }
  } else {
    const existing = await users.findByEmail(email);

    if (existing) {
      requireCitizenForGoogle(existing);

      if (existing.google_id && existing.google_id !== profile.sub) {
        throw new AppError(
          ERROR_CODES.CONFLICT,
          "This email address is already linked to a different Google account. Sign in with email and password instead."
        );
      }

      linked = !existing.google_id;
      user = await users.linkGoogleAccount(existing.id, {
        googleId: profile.sub,
        profilePhoto: profile.picture,
      });

      if (!user) {
        throw new AppError(ERROR_CODES.NOT_FOUND, "That account could not be found. Please try again.");
      }
    } else {
      const config = await settings.get();

      if (!config.allowRegistration) {
        throw new AppError(
          ERROR_CODES.FORBIDDEN,
          "New registrations are closed right now. Contact the city office for help."
        );
      }

      // Google-created accounts never receive a usable password. A password
      // reset can still add one later if the resident wants email sign-in too.
      const passwordHash = await hashPassword(crypto.randomBytes(48).toString("hex"));

      let created = false;

      try {
        user = await users.create({
          name: googleDisplayName(profile),
          email,
          phone: "",
          wardId: "",
          role: ROLES.USER,
          status: USER_STATUS.ACTIVE,
          passwordHash,
          aadhaarNumber: null,
          aadhaarLast4: "",
          aadhaarHash: null,
          aadhaarVerified: false,
          aadhaarVerifiedAt: null,
          verificationStatus: "Pending",
          verificationRemarks: "",
          aadhaarSubmittedAt: null,
          googleId: profile.sub,
          authProvider: "Google",
          profilePhoto: profile.picture || "",
        });
        created = true;
      } catch (error) {
        // Two simultaneous first-time sign-ins can race past the lookups. The
        // database's unique email/Google indexes still guarantee one account,
        // so the loser links to that row instead of failing with a 500.
        if (error?.code !== "23505") throw error;

        const raced = await users.findByEmail(email);

        if (!raced) {
          throw new AppError(
            ERROR_CODES.CONFLICT,
            "This Google account could not be linked. Please try again."
          );
        }

        requireCitizenForGoogle(raced);

        if (raced.google_id && raced.google_id !== profile.sub) {
          throw new AppError(
            ERROR_CODES.CONFLICT,
            "This email address is already linked to a different Google account. Sign in with email and password instead."
          );
        }

        linked = !raced.google_id;
        user = await users.linkGoogleAccount(raced.id, {
          googleId: profile.sub,
          profilePhoto: profile.picture,
        });

        if (!user) {
          throw new AppError(
            ERROR_CODES.NOT_FOUND,
            "That account could not be found. Please try again."
          );
        }
      }

      if (created) {
        action = "auth.google_register";
        isNew = true;

        await notifications.create({
          userId: user.id,
          title: "Welcome to Nagarik Bhopal",
          body: "Track your reports, upvote issues around you and follow the fix.",
          type: "system",
        });

        await notifications.create({
          userId: user.id,
          title: "Complete your Aadhaar verification",
          body: "Add your Aadhaar number in Settings so you can submit complaints.",
          type: "system",
        });
      }
    }
  }

  await users.touchLogin(user.id);

  await audit.record({
    actorId: user.id,
    action,
    entity: "user",
    entityId: user.id,
    ip: context.ip,
    userAgent: context.userAgent,
    metadata: { provider: "Google", linked, newAccount: isNew },
  });

  return {
    token: await tokenFor(user),
    user: publicUser(user),
    isNew,
  };
};

export const me = async (actor) => ({ user: publicUser(actor) });

export const updateProfile = async (actor, payload = {}) => {
  const name = requiredText(payload.name, { field: "Full name", min: 2, max: 60 });
  const phone = phoneNumber(payload.phone);
  const wardId = await requireWard(payload.wardId ? String(payload.wardId) : "");

  if (phone && (await users.phoneTaken(phoneDigits(phone), actor.id))) {
    throw new AppError(ERROR_CODES.CONFLICT, "That mobile number belongs to another account.");
  }

  const changed = phoneDigits(phone) !== phoneDigits(actor.phone);
  let phoneVerified = null;
  let phoneVerifiedAt = actor.phone_verified_at || null;

  if (changed) {
    if (phone) {
      // A new number needs a fresh code; a registration token cannot be reused.
      await phones.assertVerified(payload.phoneVerificationToken, phone, "profile");
      phoneVerified = true;
      phoneVerifiedAt = new Date().toISOString();
    } else {
      phoneVerified = false;
      phoneVerifiedAt = null;
    }
  }

  const updated = await users.updateProfile(actor.id, {
    name,
    phone,
    wardId,
    phoneVerified,
    phoneVerifiedAt,
  });

  return { user: publicUser(updated), message: "Profile updated." };
};

/** Send a WhatsApp OTP for registration or a profile phone change. */
export const requestPhoneOtp = (payload = {}, context = {}) =>
  phones.request(payload, context);

/** Verify a WhatsApp OTP and return a short-lived verification token. */
export const verifyPhoneOtp = (payload = {}, context = {}) =>
  phones.verify(payload, context);

export const changePassword = async (actor, payload = {}, context = {}) => {
  const currentPassword = String(payload.currentPassword ?? "");
  const newPassword = passwordRule(payload.newPassword, { field: "New password" });

  if (!currentPassword) {
    throw new AppError(ERROR_CODES.VALIDATION, "Current password is required.");
  }

  const stored = await users.findById(actor.id);
  const matches = await verifyPassword(currentPassword, stored.password_hash);

  if (!matches) {
    throw new AppError(ERROR_CODES.INVALID_CREDENTIALS, "Your current password is incorrect.");
  }

  if (await verifyPassword(newPassword, stored.password_hash)) {
    throw new AppError(ERROR_CODES.CONFLICT, "Choose a password you have not used before.");
  }

  const passwordHash = await hashPassword(newPassword);
  await users.updatePassword(actor.id, passwordHash);

  await audit.record({
    actorId: actor.id,
    action: "auth.password_changed",
    entity: "user",
    entityId: actor.id,
    ip: context.ip,
    userAgent: context.userAgent,
  });

  return { message: "Password updated. Other devices stay signed in until their session expires." };
};

export const forgotPassword = async (payload = {}, context = {}) => {
  const message =
    "If that account exists, a password reset link has been created. Contact care@nagarik.bhopal if you need help.";

  let identifier;
  try {
    identifier = loginIdentifier(payload.identifier);
  } catch {
    return { message };
  }

  const user =
    identifier.type === "email"
      ? await users.findByEmail(identifier.value)
      : await users.findByPhone(identifier.value);

  if (!user || user.status === USER_STATUS.BLOCKED) return { message };

  const token = crypto.randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + env.resetTokenTtlMinutes * 60_000);

  await resets.deleteForUser(user.id);
  await resets.create({ userId: user.id, tokenHash: hashResetToken(token), expiresAt });
  await resets.pruneExpired();

  await audit.record({
    actorId: user.id,
    action: "auth.password_reset_requested",
    entity: "user",
    entityId: user.id,
    ip: context.ip,
    userAgent: context.userAgent,
  });

  return {
    message,
    ...(env.exposeResetToken
      ? { resetToken: token, expiresAt: expiresAt.toISOString(), note: "Returned only outside production." }
      : {}),
  };
};

export const resetPassword = async (payload = {}, context = {}) => {
  const token = String(payload.token ?? "").trim();
  const newPassword = passwordRule(payload.password, { field: "New password" });

  if (!token) {
    throw new AppError(ERROR_CODES.VALIDATION, "The reset token is required.");
  }

  const record = await resets.findValid(hashResetToken(token));

  if (!record) {
    throw new AppError(
      ERROR_CODES.VALIDATION,
      "This reset link is invalid or has expired. Request a new one."
    );
  }

  const passwordHash = await hashPassword(newPassword);

  await withTransaction(async (client) => {
    // The password change, token consumption and notification commit together,
    // so a failure cannot leave a used reset token pointing at a spent password.
    await users.updatePassword(record.user_id, passwordHash, {
      revokeSessions: true,
      db: client,
    });
    await resets.markUsed(record.id, client);
    await resets.deleteForUser(record.user_id, client);
    await notifications.create(
      {
        userId: record.user_id,
        title: "Password reset",
        body: "Your password was reset. If this was not you, contact the city office immediately.",
        type: "system",
      },
      client
    );
  });

  await audit.record({
    actorId: record.user_id,
    action: "auth.password_reset",
    entity: "user",
    entityId: record.user_id,
    ip: context.ip,
    userAgent: context.userAgent,
  });

  return { message: "Password reset. You can sign in with your new password." };
};

export default {
  authenticateToken,
  register,
  submitAadhaar,
  login,
  adminLogin,
  officerLogin,
  googleConfig,
  googleLogin,
  me,
  updateProfile,
  requestPhoneOtp,
  verifyPhoneOtp,
  changePassword,
  forgotPassword,
  resetPassword,
};
