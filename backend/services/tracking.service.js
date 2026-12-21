import { AppError, ERROR_CODES } from "../../shared/errors.js";
import { signJwt, verifyJwt } from "../../shared/jwt.js";
import { complaintCategoryLabel } from "../../shared/constants.js";
import { env } from "../config/env.js";
import * as complaints from "../repositories/complaint.repository.js";
import * as settingsRepo from "../repositories/settings.repository.js";
import { logger } from "../utils/logger.js";

/**
 * Public complaint tracking.
 *
 * The WhatsApp message contains a signed link, not a database id, so a citizen
 * can follow their complaint without signing in while nobody can enumerate
 * other reports. The token carries only the complaint id. The rendered page
 * intentionally omits the reporter's name, phone, email and street address.
 */

const TOKEN_TTL_SECONDS = 90 * 24 * 60 * 60;
const TYPE = "complaint-track";

export const tokenFor = async (complaintId) =>
  signJwt({ typ: TYPE, cid: String(complaintId) }, env.jwtSecret, TOKEN_TTL_SECONDS);

const baseUrl = async () => {
  const config = await settingsRepo.get().catch(() => ({}));
  return (
    String(config.whatsappTrackingBaseUrl || env.whatsapp.trackingBaseUrl || "").trim() ||
    "http://localhost:5173"
  );
};

/** Build the absolute SPA link used inside WhatsApp messages. */
export const linkFor = async (complaintId) => {
  const [token, base] = await Promise.all([tokenFor(complaintId), baseUrl()]);
  const clean = base.replace(/\/+$/, "");

  if (clean.endsWith("#")) return `${clean}/track/${encodeURIComponent(token)}`;
  if (clean.includes("#/")) return `${clean.replace(/#\/?.*$/, "").replace(/\/+$/, "")}/#/track/${encodeURIComponent(token)}`;
  return `${clean}/#/track/${encodeURIComponent(token)}`;
};

const decode = async (token) => {
  try {
    const claims = await verifyJwt(token, env.jwtSecret);
    if (claims?.typ !== TYPE || !claims?.cid) throw new Error("wrong token type");
    return claims;
  } catch {
    throw new AppError(
      ERROR_CODES.NOT_FOUND,
      "This tracking link is invalid or has expired. Ask the city office for help."
    );
  }
};

/** Safe, citizen-facing view of one complaint. */
export const resolve = async (token) => {
  const { cid } = await decode(token);
  const row = await complaints.findView(cid, "").catch((error) => {
    logger.warn("Tracking lookup failed", { error: error.message });
    return null;
  });

  if (!row) {
    throw new AppError(ERROR_CODES.NOT_FOUND, "That complaint could not be found.");
  }

  const history = await complaints.listStatusHistory(cid).catch(() => []);

  return {
    complaint: {
      id: row.id,
      code: `#${String(row.id).slice(-6).toUpperCase()}`,
      category: complaintCategoryLabel(row.complaint_category) || "Civic issue",
      issue: row.complaint_type || row.waste_type || "",
      status: row.status,
      priority: row.priority,
      ward: row.ward_name || "",
      officerName: row.officer_name || "",
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      slaDueAt: row.sla_due_at || null,
      resolvedAt: row.resolved_at || null,
      closedAt: row.closed_at || null,
      reopenedAt: row.reopened_at || null,
      rating: row.rating ?? null,
      timeline: history.map((entry) => ({
        status: entry.to_status,
        at: entry.created_at,
      })),
    },
  };
};

export default { tokenFor, linkFor, resolve };
