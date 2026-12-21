import { query } from "../config/database.js";

const LIMIT = (value, fallback = 100) =>
  Math.min(Math.max(Number(value) || fallback, 1), 500);

export const enqueue = async ({
  to,
  templateKey,
  body,
  variables = {},
  status = "queued",
  provider = "",
  error = "",
  dedupeKey = "",
  complaintId = "",
  userId = "",
  nextAttemptAt = null,
}) => {
  const { rows } = await query(
    `INSERT INTO whatsapp_outbox
       (to_phone, template_key, body, variables, status, provider, error,
        dedupe_key, complaint_id, user_id, next_attempt_at)
     VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9, $10, COALESCE($11, now()))
     ON CONFLICT (dedupe_key) DO NOTHING
     RETURNING *`,
    [
      to,
      templateKey,
      body,
      JSON.stringify(variables || {}),
      status,
      provider,
      error,
      dedupeKey || null,
      complaintId || null,
      userId || null,
      nextAttemptAt,
    ]
  );
  return rows[0] || null;
};

export const findById = async (id) => {
  const { rows } = await query("SELECT * FROM whatsapp_outbox WHERE id = $1", [id]);
  return rows[0] || null;
};

/** Claim due messages. A short lease keeps two workers from sending the same row. */
export const due = async (limit = 20) => {
  const { rows } = await query(
    `UPDATE whatsapp_outbox
     SET status = 'sending'
     WHERE id IN (
       SELECT id FROM whatsapp_outbox
       WHERE status = 'queued' AND next_attempt_at <= now()
       ORDER BY created_at
       LIMIT $1
       FOR UPDATE SKIP LOCKED
     )
     RETURNING *`,
    [LIMIT(limit, 20)]
  );
  return rows;
};

export const markSent = async (id, provider, providerMessageId) => {
  const { rows } = await query(
    `UPDATE whatsapp_outbox
     SET status = 'sent', provider = $2, provider_message_id = $3,
         sent_at = now(), error = ''
     WHERE id = $1
     RETURNING *`,
    [id, provider || "", providerMessageId || ""]
  );
  return rows[0] || null;
};

export const markRetry = async (id, { attempts, error, nextAttemptAt, provider = "" }) => {
  const { rows } = await query(
    `UPDATE whatsapp_outbox
     SET status = 'queued', attempts = $2, error = $3, provider = $4,
         next_attempt_at = $5
     WHERE id = $1
     RETURNING *`,
    [id, attempts, String(error || "").slice(0, 500), provider, nextAttemptAt]
  );
  return rows[0] || null;
};

export const markFailed = async (id, { attempts, error, provider = "" }) => {
  const { rows } = await query(
    `UPDATE whatsapp_outbox
     SET status = 'failed', attempts = $2, error = $3, provider = $4
     WHERE id = $1
     RETURNING *`,
    [id, attempts, String(error || "").slice(0, 500), provider]
  );
  return rows[0] || null;
};

export const markSkipped = async (id, reason = "") => {
  const { rows } = await query(
    `UPDATE whatsapp_outbox
     SET status = 'skipped', error = $2
     WHERE id = $1
     RETURNING *`,
    [id, String(reason || "").slice(0, 500)]
  );
  return rows[0] || null;
};

export const markDeliveredByProviderId = async (providerMessageId) => {
  if (!providerMessageId) return null;
  const { rows } = await query(
    `UPDATE whatsapp_outbox
     SET status = 'delivered', delivered_at = now()
     WHERE provider_message_id = $1
     RETURNING *`,
    [providerMessageId]
  );
  return rows[0] || null;
};

export const markFailedByProviderId = async (providerMessageId, reason = "") => {
  if (!providerMessageId) return null;
  const { rows } = await query(
    `UPDATE whatsapp_outbox
     SET status = 'failed', error = $2
     WHERE provider_message_id = $1
     RETURNING *`,
    [providerMessageId, String(reason || "").slice(0, 500)]
  );
  return rows[0] || null;
};

export const markDelivered = async (id, providerMessageId = "") => {
  const { rows } = await query(
    `UPDATE whatsapp_outbox
     SET status = 'delivered', delivered_at = now(),
         provider_message_id = COALESCE(NULLIF($2, ''), provider_message_id)
     WHERE id = $1
     RETURNING *`,
    [id, providerMessageId || ""]
  );
  return rows[0] || null;
};

export const list = async (limit = 100) => {
  const { rows } = await query(
    `SELECT w.*, u.name AS citizen_name, c.status AS complaint_status
     FROM whatsapp_outbox w
     LEFT JOIN users u ON u.id = w.user_id
     LEFT JOIN complaints c ON c.id = w.complaint_id
     ORDER BY w.created_at DESC, w.id DESC
     LIMIT $1`,
    [LIMIT(limit)]
  );
  return rows;
};

export const stats = async () => {
  const { rows } = await query(
    `SELECT
       count(*)::int AS total,
       count(*) FILTER (WHERE status IN ('sent', 'delivered'))::int AS sent,
       count(*) FILTER (WHERE status = 'failed')::int AS failed,
       count(*) FILTER (WHERE status = 'skipped')::int AS skipped,
       count(*) FILTER (WHERE status = 'queued')::int AS queued
     FROM whatsapp_outbox`
  );
  return rows[0];
};

/* ------------------------- provider credentials ------------------------ */

export const getCredentials = async () => {
  const { rows } = await query("SELECT * FROM whatsapp_credentials WHERE id = 1");
  return rows[0] || null;
};

export const saveCredentials = async ({
  accessToken,
  phoneNumberId,
  apiUrl,
  verifyToken,
}) => {
  const { rows } = await query(
    `INSERT INTO whatsapp_credentials
       (id, access_token, phone_number_id, api_url, verify_token, updated_at)
     VALUES (1, $1, $2, $3, $4, now())
     ON CONFLICT (id) DO UPDATE
       SET access_token = EXCLUDED.access_token,
           phone_number_id = EXCLUDED.phone_number_id,
           api_url = EXCLUDED.api_url,
           verify_token = EXCLUDED.verify_token,
           updated_at = now()
     RETURNING *`,
    [accessToken || "", phoneNumberId || "", apiUrl || "", verifyToken || ""]
  );
  return rows[0] || null;
};

export const clearCredentials = async () => {
  const { rows } = await query(
    `UPDATE whatsapp_credentials
     SET access_token = '', phone_number_id = '', api_url = '', verify_token = '',
         updated_at = now()
     WHERE id = 1
     RETURNING *`
  );
  return rows[0] || null;
};
