import { query } from "../config/database.js";

/**
 * One-time phone verification codes. Only a keyed hash is stored; the plain
 * code exists in memory for the duration of the request that sends it.
 */

export const latestActive = async (phoneDigits, purpose = "registration") => {
  const { rows } = await query(
    `SELECT * FROM phone_otps
     WHERE phone_digits = $1 AND purpose = $2
       AND consumed_at IS NULL AND expires_at > now()
     ORDER BY created_at DESC
     LIMIT 1`,
    [phoneDigits, purpose]
  );
  return rows[0] || null;
};

export const lastSentAt = async (phoneDigits, purpose = "registration") => {
  const { rows } = await query(
    `SELECT created_at FROM phone_otps
     WHERE phone_digits = $1 AND purpose = $2
     ORDER BY created_at DESC
     LIMIT 1`,
    [phoneDigits, purpose]
  );
  return rows[0]?.created_at || null;
};

export const create = async ({ phoneDigits, codeHash, purpose, expiresAt }) => {
  const { rows } = await query(
    `INSERT INTO phone_otps (phone_digits, code_hash, purpose, expires_at)
     VALUES ($1, $2, $3, $4)
     RETURNING *`,
    [phoneDigits, codeHash, purpose, expiresAt]
  );
  return rows[0];
};

export const incrementAttempts = async (id) => {
  const { rows } = await query(
    `UPDATE phone_otps SET attempts = attempts + 1
     WHERE id = $1
     RETURNING *`,
    [id]
  );
  return rows[0] || null;
};

export const consume = async (id) => {
  const { rows } = await query(
    `UPDATE phone_otps SET consumed_at = now()
     WHERE id = $1 AND consumed_at IS NULL
     RETURNING *`,
    [id]
  );
  return rows[0] || null;
};

/** Housekeeping: drop codes that expired more than a day ago. */
export const prune = async () => {
  await query("DELETE FROM phone_otps WHERE expires_at < now() - interval '1 day'");
};
