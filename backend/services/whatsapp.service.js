import { AppError, ERROR_CODES } from "../../shared/errors.js";
import {
  WHATSAPP_TEMPLATES,
  complaintCategoryLabel,
} from "../../shared/constants.js";
import { env } from "../config/env.js";
import * as whatsappRepo from "../repositories/whatsapp.repository.js";
import * as settingsRepo from "../repositories/settings.repository.js";
import * as users from "../repositories/user.repository.js";
import * as wards from "../repositories/ward.repository.js";
import * as audit from "../repositories/audit.repository.js";
import { logger } from "../utils/logger.js";
import { seal, open as openSecret } from "../utils/secretBox.js";
import { requireAdmin } from "../utils/authz.js";
import * as tracking from "./tracking.service.js";

/**
 * WhatsApp Business API integration.
 *
 * Every message is written to `whatsapp_outbox` first and delivered by a worker,
 * so a provider outage never blocks a complaint transition. Messages are
 * deduplicated per workflow event, retried with exponential backoff and every
 * failure is stored for the admin console. Only the protection of `fetch` is
 * injected in tests; the rest of the module is plain and deterministic.
 */

const PLACEHOLDER = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;
const MAX_ATTEMPTS = 5;
const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000, 6 * 60 * 60_000];
const OTP_TTL_MINUTES = 10;

let fetchImpl = (...args) => fetch(...args);
let processing = false;

/** Test hook: replace the global fetch with a deterministic stub. */
export const setFetchForTests = (fn) => {
  fetchImpl = fn || ((...args) => fetch(...args));
};

export const render = (template, vars = {}) =>
  String(template || "").replace(PLACEHOLDER, (_match, key) =>
    vars[key] === undefined || vars[key] === null ? "" : String(vars[key])
  );

/** Placeholder keys in the order they appear, used for Meta template params. */
export const placeholderKeys = (template) => {
  const keys = [];
  String(template || "").replace(PLACEHOLDER, (_match, key) => {
    if (!keys.includes(key)) keys.push(key);
    return _match;
  });
  return keys;
};

/**
 * Normalise an Indian or international mobile number to E.164.
 * Returns `{ valid, e164, digits, reason }` and never throws.
 */
export const normalizePhone = (value) => {
  let digits = String(value ?? "").replace(/\D/g, "");

  if (digits.startsWith("00")) digits = digits.slice(2);
  if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1);

  // Indian numbers: 10 digits starting 6-9, optionally prefixed with 91.
  if (digits.length === 10) {
    if (!/^[6-9]/.test(digits)) {
      return { valid: false, e164: "", digits, reason: "Indian mobile numbers start with 6-9." };
    }
    return { valid: true, e164: `+91${digits}`, digits, reason: "" };
  }

  if (digits.length === 12 && digits.startsWith("91")) {
    const local = digits.slice(2);
    if (!/^[6-9]/.test(local)) {
      return { valid: false, e164: "", digits, reason: "Indian mobile numbers start with 6-9." };
    }
    return { valid: true, e164: `+${digits}`, digits: local, reason: "" };
  }

  // Other countries: accept a plausible E.164 number.
  if (digits.length >= 8 && digits.length <= 15) {
    return { valid: true, e164: `+${digits}`, digits, reason: "" };
  }

  return { valid: false, e164: "", digits, reason: "Enter a valid mobile number with country code." };
};

export const maskPhone = (value) => {
  const { digits } = normalizePhone(value);
  if (digits.length < 4) return "—";
  return `••••••${digits.slice(-4)}`;
};

export const retryDelayMs = (attempts) =>
  RETRY_DELAYS_MS[Math.min(Math.max(Number(attempts) || 1, 1), RETRY_DELAYS_MS.length) - 1];

export const resolveTemplate = (key, overrides = {}) => {
  const base = WHATSAPP_TEMPLATES[key] || null;
  const custom = overrides?.[key] || {};
  if (!base && !custom.body) return null;

  return {
    label: custom.label || base?.label || key,
    name: custom.name || base?.name || "",
    body: custom.body || base?.body || "",
  };
};

/** Merge stored template overrides over the shipped defaults. */
export const allTemplates = (overrides = {}) =>
  Object.fromEntries(
    Object.keys(WHATSAPP_TEMPLATES).map((key) => [key, resolveTemplate(key, overrides)])
  );

/* --------------------------- credentials ------------------------------ */

const envCredentials = () => ({
  accessToken: env.whatsapp.accessToken,
  phoneNumberId: env.whatsapp.phoneNumberId,
  apiUrl: env.whatsapp.apiUrl,
  verifyToken: env.whatsapp.verifyToken,
});

/** Effective credentials: environment first, encrypted database row second. */
export const credentials = async () => {
  const envValues = envCredentials();
  let row = null;

  try {
    row = await whatsappRepo.getCredentials();
  } catch {
    row = null;
  }

  return {
    accessToken: envValues.accessToken || openSecret(row?.access_token || ""),
    phoneNumberId: envValues.phoneNumberId || row?.phone_number_id || "",
    apiUrl: envValues.apiUrl || row?.api_url || "",
    verifyToken: envValues.verifyToken || openSecret(row?.verify_token || ""),
  };
};

export const isConfigured = (creds) =>
  Boolean(creds?.accessToken && (creds?.phoneNumberId || creds?.apiUrl));

const providerName = () => (env.whatsapp.provider === "custom" ? "custom" : "meta");

const providerUrl = (creds) =>
  creds.apiUrl ||
  `https://graph.facebook.com/${env.whatsapp.apiVersion}/${creds.phoneNumberId}/messages`;

const buildPayload = ({ record, creds, config }) => {
  const variables = record.variables || {};
  const template = resolveTemplate(record.template_key, config.whatsappTemplates);
  const useTemplate = config.whatsappMode === "template" && Boolean(template?.name);

  if (providerName() === "custom") {
    return {
      to: record.to_phone,
      type: useTemplate ? "template" : "text",
      ...(useTemplate
        ? {
            template: {
              name: template.name,
              language: { code: config.whatsappLanguage || "en" },
              parameters: placeholderKeys(template.body).map((key) => String(variables[key] ?? "")),
            },
          }
        : { text: { body: record.body } }),
    };
  }

  // Meta WhatsApp Cloud API.
  if (useTemplate) {
    const params = placeholderKeys(template.body).map((key) => ({
      type: "text",
      text: String(variables[key] ?? ""),
    }));

    return {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: record.to_phone,
      type: "template",
      template: {
        name: template.name,
        language: { code: config.whatsappLanguage || "en" },
        ...(params.length
          ? { components: [{ type: "body", parameters: params }] }
          : {}),
      },
    };
  }

  return {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: record.to_phone,
    type: "text",
    text: { preview_url: true, body: record.body },
  };
};

const parseProviderMessageId = (payload) =>
  payload?.messages?.[0]?.id || payload?.message_id || payload?.id || payload?.sid || "";

const isRetryable = (statusCode) =>
  statusCode === 0 || statusCode === 408 || statusCode === 429 || statusCode >= 500;

/* ----------------------------- delivery -------------------------------- */

/** Deliver one outbox row. Never throws; always updates delivery state. */
export const deliver = async (record) => {
  if (!record) return null;

  const config = await settingsRepo.get().catch(() => ({}));

  // Verification codes and the explicit admin test are allowed through even
  // when complaint notifications are switched off.
  const alwaysSend = ["phoneOtp", "integrationTest"].includes(record.template_key);
  if (!alwaysSend && (!env.whatsapp.enabled || config.whatsappNotifications === false)) {
    return whatsappRepo
      .markSkipped(record.id, "WhatsApp notifications are disabled.")
      .catch(() => null);
  }

  const creds = await credentials();

  if (!isConfigured(creds)) {
    return whatsappRepo
      .markSkipped(record.id, "WhatsApp is not configured (missing access token or phone number ID).")
      .catch(() => null);
  }

  const provider = providerName();
  const attempts = Number(record.attempts || 0) + 1;

  try {
    const response = await fetchImpl(providerUrl(creds), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${creds.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(buildPayload({ record, creds, config })),
      signal: typeof AbortSignal?.timeout === "function" ? AbortSignal.timeout(15_000) : undefined,
    });

    const payload = await response.json().catch(() => ({}));

    if (!response.ok) {
      const message =
        payload?.error?.message || payload?.message || `Provider returned HTTP ${response.status}`;

      if (isRetryable(response.status) && attempts < MAX_ATTEMPTS) {
        return whatsappRepo.markRetry(record.id, {
          attempts,
          error: message,
          provider,
          nextAttemptAt: new Date(Date.now() + retryDelayMs(attempts)).toISOString(),
        });
      }

      return whatsappRepo.markFailed(record.id, { attempts, error: message, provider });
    }

    return whatsappRepo.markSent(record.id, provider, parseProviderMessageId(payload));
  } catch (error) {
    const message = error?.message || "WhatsApp delivery failed";

    if (attempts >= MAX_ATTEMPTS) {
      return whatsappRepo.markFailed(record.id, { attempts, error: message, provider });
    }

    return whatsappRepo.markRetry(record.id, {
      attempts,
      error: message,
      provider,
      nextAttemptAt: new Date(Date.now() + retryDelayMs(attempts)).toISOString(),
    });
  }
};

/** Queue worker tick: claim due rows and deliver them sequentially. */
export const processQueue = async (limit = 20) => {
  if (processing) return { skipped: true, delivered: 0 };
  processing = true;

  try {
    const rows = await whatsappRepo.due(limit);
    for (const row of rows) {
      await deliver(row);
    }
    return { skipped: false, delivered: rows.length };
  } catch (error) {
    logger.warn("WhatsApp queue processing failed", { error: error.message });
    return { skipped: false, delivered: 0, error: error.message };
  } finally {
    processing = false;
  }
};

/* ------------------------------ queueing ------------------------------ */

const insertSkipped = async ({ record, reason, dedupeKey, userId, complaintId }) =>
  whatsappRepo
    .enqueue({
      to: record.to,
      templateKey: record.templateKey,
      body: record.body,
      variables: record.vars,
      status: "skipped",
      provider: "",
      error: reason,
      dedupeKey,
      complaintId,
      userId,
    })
    .catch(() => null);

/**
 * Compose and enqueue a WhatsApp message. Returns the outbox row or null when
 * the event is disabled, the template is missing or the dedupe key was used.
 */
export const queueMessage = async ({
  phone,
  templateKey,
  vars = {},
  userId = "",
  complaintId = "",
  dedupeKey = "",
  requireVerified = true,
  phoneVerified = false,
  force = false,
}) => {
  const config = await settingsRepo.get().catch(() => ({}));

  // Verification codes must still go out when optional complaint
  // notifications are switched off; `force` is used only for OTP delivery.
  if (!force && (config.whatsappNotifications === false || !env.whatsapp.enabled)) {
    return null;
  }

  const template = resolveTemplate(templateKey, config.whatsappTemplates);
  if (!template) return null;

  const normalised = normalizePhone(phone);
  const body = render(template.body, vars);
  const base = {
    to: normalised.e164 || String(phone || ""),
    templateKey,
    body,
    vars,
  };

  if (!normalised.valid) {
    return insertSkipped({
      record: base,
      reason: `Invalid phone number: ${normalised.reason}`,
      dedupeKey,
      userId,
      complaintId,
    });
  }

  if (requireVerified && config.whatsappRequireVerifiedPhone !== false && !phoneVerified) {
    return insertSkipped({
      record: base,
      reason: "Phone number is not verified.",
      dedupeKey,
      userId,
      complaintId,
    });
  }

  const record = await whatsappRepo.enqueue({
    to: normalised.e164,
    templateKey,
    body,
    variables: vars,
    dedupeKey,
    userId,
    complaintId,
  });

  // Fire and forget: the complaint request never waits for the provider.
  if (record) void deliver(record);

  return record;
};

/** Admin "send test message" action. Delivers synchronously so the result is visible. */
export const test = async (actor, payload = {}) => {
  requireAdmin(actor);

  const normalised = normalizePhone(payload.phone);
  if (!normalised.valid) {
    throw new AppError(ERROR_CODES.VALIDATION, normalised.reason || "Enter a valid mobile number.");
  }

  const creds = await credentials();
  if (!isConfigured(creds)) {
    throw new AppError(
      ERROR_CODES.SERVICE_UNAVAILABLE,
      "WhatsApp is not configured. Set WHATSAPP_ACCESS_TOKEN and WHATSAPP_PHONE_NUMBER_ID, or save them in this panel."
    );
  }

  const config = await settingsRepo.get();
  const record = await whatsappRepo.enqueue({
    to: normalised.e164,
    templateKey: "integrationTest",
    body: render(resolveTemplate("integrationTest", config.whatsappTemplates).body, {
      sentAt: new Date().toLocaleString("en-IN"),
    }),
    variables: { sentAt: new Date().toLocaleString("en-IN") },
    dedupeKey: `whatsapp:test:${actor.id}:${Date.now()}`,
    userId: actor.id,
  });

  const delivered = record ? await deliver(record) : null;

  await audit.record({
    actorId: actor.id,
    action: "admin.whatsapp_test",
    entity: "whatsapp",
    entityId: String(delivered?.id || ""),
    metadata: { to: maskPhone(normalised.e164), status: delivered?.status || "unknown" },
  });

  return {
    message:
      delivered?.status === "sent"
        ? `Test message sent to ${maskPhone(normalised.e164)}.`
        : `Test message queued, but delivery failed: ${delivered?.error || "unknown error"}`,
    delivery: serialiseOutbox(delivered),
  };
};

/* ----------------------------- settings ------------------------------- */

export const serialiseOutbox = (row) =>
  row
    ? {
        id: Number(row.id),
        to: row.to_phone,
        templateKey: row.template_key,
        body: row.body,
        status: row.status,
        provider: row.provider || "",
        providerMessageId: row.provider_message_id || "",
        error: row.error || "",
        attempts: Number(row.attempts || 0),
        complaintId: row.complaint_id || "",
        citizenName: row.citizen_name || "",
        createdAt: row.created_at,
        sentAt: row.sent_at,
        deliveredAt: row.delivered_at,
      }
    : null;

/** Admin configuration with credentials masked to booleans. */
export const settings = async () => {
  const [config, creds, stats] = await Promise.all([
    settingsRepo.get(),
    credentials(),
    whatsappRepo.stats().catch(() => ({})),
  ]);

  return {
    enabled: env.whatsapp.enabled && config.whatsappNotifications !== false,
    provider: providerName(),
    configured: isConfigured(creds),
    accessTokenSet: Boolean(creds.accessToken),
    phoneNumberId: creds.phoneNumberId,
    apiUrl: creds.apiUrl,
    verifyTokenSet: Boolean(creds.verifyToken),
    apiVersion: env.whatsapp.apiVersion,
    mode: config.whatsappMode || "text",
    language: config.whatsappLanguage || "en",
    requireVerifiedPhone: config.whatsappRequireVerifiedPhone !== false,
    adminAlerts: config.whatsappAdminAlerts !== false,
    officerAlerts: config.whatsappOfficerAlerts !== false,
    trackingBaseUrl: config.whatsappTrackingBaseUrl || env.whatsapp.trackingBaseUrl || "",
    templates: allTemplates(config.whatsappTemplates),
    stats,
  };
};

export const saveSettings = async (actor, payload = {}, context = {}) => {
  requireAdmin(actor);

  const current = await settingsRepo.get();
  const patch = {};

  if (payload.enabled !== undefined) patch.whatsappNotifications = Boolean(payload.enabled);
  if (payload.adminAlerts !== undefined) patch.whatsappAdminAlerts = Boolean(payload.adminAlerts);
  if (payload.officerAlerts !== undefined) {
    patch.whatsappOfficerAlerts = Boolean(payload.officerAlerts);
  }
  if (payload.requireVerifiedPhone !== undefined) {
    patch.whatsappRequireVerifiedPhone = Boolean(payload.requireVerifiedPhone);
  }

  if (payload.mode !== undefined) {
    patch.whatsappMode = payload.mode === "template" ? "template" : "text";
  }
  if (payload.language !== undefined) {
    patch.whatsappLanguage = String(payload.language || "en").slice(0, 10);
  }
  if (payload.trackingBaseUrl !== undefined) {
    patch.whatsappTrackingBaseUrl = String(payload.trackingBaseUrl || "").trim().slice(0, 300);
  }

  if (payload.templates && typeof payload.templates === "object") {
    const templates = { ...(current.whatsappTemplates || {}) };

    for (const key of Object.keys(WHATSAPP_TEMPLATES)) {
      const entry = payload.templates[key];
      if (!entry) continue;
      templates[key] = {
        label: entry.label || WHATSAPP_TEMPLATES[key].label,
        name: String(entry.name ?? "").trim().slice(0, 80),
        body: String(entry.body ?? "").trim().slice(0, 4000),
      };
    }

    patch.whatsappTemplates = templates;
  }

  if (Object.keys(patch).length) {
    await settingsRepo.save(patch);
  }

  // Credentials are separate from public settings and stored encrypted.
  if (payload.clearCredentials) {
    await whatsappRepo.clearCredentials();
  } else if (
    payload.accessToken !== undefined ||
    payload.phoneNumberId !== undefined ||
    payload.apiUrl !== undefined ||
    payload.verifyToken !== undefined
  ) {
    const existing = await whatsappRepo.getCredentials();
    const token =
      payload.accessToken === undefined
        ? existing?.access_token || ""
        : payload.accessToken
          ? seal(String(payload.accessToken))
          : "";

    await whatsappRepo.saveCredentials({
      accessToken: token,
      phoneNumberId:
        payload.phoneNumberId === undefined
          ? existing?.phone_number_id || ""
          : String(payload.phoneNumberId).trim().slice(0, 80),
      apiUrl:
        payload.apiUrl === undefined
          ? existing?.api_url || ""
          : String(payload.apiUrl).trim().slice(0, 300),
      verifyToken:
        payload.verifyToken === undefined
          ? existing?.verify_token || ""
          : payload.verifyToken
            ? seal(String(payload.verifyToken))
            : "",
    });
  }

  await audit.record({
    actorId: actor.id,
    action: "admin.whatsapp_settings_updated",
    entity: "settings",
    entityId: "whatsapp",
    ip: context.ip,
    userAgent: context.userAgent,
    metadata: {
      enabled: patch.whatsappNotifications,
      mode: patch.whatsappMode,
      credentialsChanged:
        payload.accessToken !== undefined ||
        payload.phoneNumberId !== undefined ||
        payload.phoneNumberId !== undefined ||
        Boolean(payload.clearCredentials),
    },
  });

  return { settings: await settings(), message: "WhatsApp settings saved." };
};

export const list = async (limit = 100) => {
  const [rows, stats] = await Promise.all([whatsappRepo.list(limit), whatsappRepo.stats()]);
  return { items: rows.map(serialiseOutbox), stats };
};

/** Meta webhook verification (GET). */
export const verifyWebhook = async (query = {}) => {
  const creds = await credentials();
  const expected = creds.verifyToken || env.whatsapp.verifyToken;

  if (!expected) {
    throw new AppError(ERROR_CODES.SERVICE_UNAVAILABLE, "WhatsApp webhook is not configured.");
  }

  if (query["hub.mode"] !== "subscribe" || query["hub.verify_token"] !== expected) {
    throw new AppError(ERROR_CODES.FORBIDDEN, "Webhook verification failed.");
  }

  return String(query["hub.challenge"] || "");
};

/** Meta delivery receipts: keep the outbox in sync with provider status. */
export const handleWebhook = async (body = {}) => {
  const statuses = [];
  for (const entry of body.entry || []) {
    for (const change of entry.changes || []) {
      const value = change.value || {};
      for (const item of value.statuses || []) {
        statuses.push({ id: item.id, status: item.status });
      }
    }
  }

  for (const item of statuses) {
    if (!item.id) continue;
    if (item.status === "delivered" || item.status === "read") {
      await whatsappRepo.markDeliveredByProviderId(item.id).catch(() => null);
    } else if (item.status === "failed") {
      await whatsappRepo
        .markFailedByProviderId(item.id, "Provider reported a failed delivery.")
        .catch(() => null);
    }
  }

  return { received: statuses.length };
};

/** Shared variables for complaint messages. */
export const complaintVariables = (row, extra = {}) => {
  const code = `#${String(row.id || "").slice(-6).toUpperCase()}`;
  const category = complaintCategoryLabel(row.complaint_category) || "Civic issue";
  const dueAt = row.sla_due_at
    ? new Date(row.sla_due_at).toLocaleString("en-IN", {
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      })
    : row.sla_hours
      ? `within ${row.sla_hours} hours`
      : "";

  return {
    code,
    category,
    status: row.status || "",
    ward: row.ward_name || "",
    officerName: extra.officerName || row.officer_name || "the ward team",
    expectedResolution: dueAt,
    ...extra,
  };
};

export const newDedupeKey = (complaintId, event) =>
  `complaint:${complaintId}:${event}:${minuteBucket()}`;

/* -------------------- complaint workflow helpers ---------------------- */

const minuteBucket = () => Math.floor(Date.now() / 60_000);

const variablesFor = async (row, extra = {}) => {
  const ward = row.ward_id
    ? await wards.findRowById(row.ward_id).catch(() => null)
    : null;

  const values = complaintVariables(
    { ...row, ward_name: ward?.name || row.ward_name || "" },
    extra
  );

  return {
    ...values,
    trackingLink: await tracking.linkFor(row.id).catch(() => ""),
    ...extra,
  };
};

/** Queue a message to one user, with optional dedupe and verification rules. */
export const notifyUser = async (userId, templateKey, row, options = {}) => {
  if (!userId) return null;

  const user = await users.findById(userId).catch(() => null);
  if (!user?.phone) return null;

  const extra = options.extra || {};
  const base =
    options.dedupeKey || `complaint:${row.id}:${templateKey}:${minuteBucket()}`;
  // Scope dedupe per recipient so one broadcast (e.g. every admin) still
  // reaches each person while repeat events stay suppressed.
  const key = `${base}:user:${userId}`;

  const vars = await variablesFor(row, extra);
  // The citizen's own name is only used in messages addressed to them; admin
  // and officer alerts stay free of personal data.
  if (String(userId) === String(row.user_id)) {
    vars.citizenName = user.name || "Resident";
  }

  return queueMessage({
    phone: user.phone,
    phoneVerified: Boolean(user.phone_verified),
    userId: user.id,
    complaintId: row.id,
    templateKey,
    vars,
    dedupeKey: key,
  });
};

export const notifyCitizen = (row, templateKey, options = {}) =>
  notifyUser(row?.user_id, templateKey, row, options);

export const notifyAdmins = async (templateKey, row, options = {}) => {
  const config = await settingsRepo.get().catch(() => ({}));
  if (config.whatsappAdminAlerts === false) return [];

  const ids = await users.listAdminIds().catch(() => []);
  return Promise.all(ids.map((id) => notifyUser(id, templateKey, row, options)));
};

export const notifyOfficer = async (userId, templateKey, row, options = {}) => {
  const config = await settingsRepo.get().catch(() => ({}));
  if (config.whatsappOfficerAlerts === false) return null;
  return notifyUser(userId, templateKey, row, options);
};

export const otpExpiryMinutes = OTP_TTL_MINUTES;

export default {
  render,
  normalizePhone,
  maskPhone,
  retryDelayMs,
  resolveTemplate,
  allTemplates,
  credentials,
  isConfigured,
  deliver,
  processQueue,
  queueMessage,
  test,
  settings,
  saveSettings,
  list,
  verifyWebhook,
  handleWebhook,
  complaintVariables,
  notifyUser,
  notifyCitizen,
  notifyAdmins,
  notifyOfficer,
};
