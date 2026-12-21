import { AppError, ERROR_CODES } from "../../shared/errors.js";
import {
  ESCALATION_LEVELS,
  MAX_ESCALATION_LEVEL,
  SLA_DEFAULT_HOURS,
  complaintCategoryLabel,
  findComplaintCategory,
} from "../../shared/constants.js";
import * as sla from "../repositories/sla.repository.js";
import * as complaints from "../repositories/complaint.repository.js";
import * as notifications from "../repositories/notification.repository.js";
import * as users from "../repositories/user.repository.js";
import * as officers from "../repositories/officer.repository.js";
import * as settings from "../repositories/settings.repository.js";
import * as audit from "../repositories/audit.repository.js";
import { requireAdmin } from "../utils/authz.js";
import { logger } from "../utils/logger.js";
import * as whatsapp from "./whatsapp.service.js";

const code = (id) => `#${String(id).slice(-6).toUpperCase()}`;

const roleForLevel = (level) =>
  ESCALATION_LEVELS.find((entry) => entry.level === level)?.role || "Municipal Commissioner";

/** Full policy list with the category label, for the settings screen. */
export const policies = async () => {
  const rows = await sla.listPolicies();
  const saved = new Map(rows.map((row) => [row.category_id, row]));
  const ids = [...new Set([...Object.keys(SLA_DEFAULT_HOURS), ...saved.keys()])];

  return {
    items: ids.map((categoryId) => {
      const row = saved.get(categoryId);
      return {
        categoryId,
        label: complaintCategoryLabel(categoryId),
        hours: row?.hours ?? SLA_DEFAULT_HOURS[categoryId] ?? 72,
        updatedAt: row?.updated_at ? new Date(row.updated_at).toISOString() : null,
      };
    }),
    updatedAt: new Date().toISOString(),
  };
};

export const hoursForCategory = async (categoryId) => {
  const rows = await sla.listPolicies();
  const found = rows.find((row) => row.category_id === categoryId);
  return found?.hours ?? SLA_DEFAULT_HOURS[categoryId] ?? SLA_DEFAULT_HOURS.other;
};

/** Persist one category policy from the admin settings screen. */
export const savePolicy = async (actor, payload = {}, context = {}) => {
  requireAdmin(actor);

  const category = findComplaintCategory(payload.categoryId);
  if (!category) {
    throw new AppError(ERROR_CODES.VALIDATION, "Choose a valid complaint category.");
  }

  const hours = Number(payload.hours);
  if (!Number.isInteger(hours) || hours < 1 || hours > 720) {
    throw new AppError(
      ERROR_CODES.VALIDATION,
      "Resolution time must be a whole number of hours between 1 and 720."
    );
  }

  const saved = await sla.upsertPolicy({
    categoryId: category.id,
    hours,
    actorId: actor.id,
  });

  await audit.record({
    actorId: actor.id,
    action: "admin.sla_policy_updated",
    entity: "sla_policy",
    entityId: category.id,
    ip: context.ip,
    userAgent: context.userAgent,
    metadata: { categoryId: category.id, hours },
  });

  return {
    policy: {
      categoryId: saved.category_id,
      label: category.label,
      hours: saved.hours,
      updatedAt: new Date(saved.updated_at).toISOString(),
    },
    message: `${category.label} must now be resolved within ${hours} hour${hours === 1 ? "" : "s"}.`,
  };
};

/** Deadline applied to a brand new complaint. */
export const deadlineFor = async (categoryId, createdAt = new Date()) => {
  const hours = await hoursForCategory(categoryId);
  const due = new Date(new Date(createdAt).getTime() + hours * 3_600_000);
  return { hours, dueAt: due.toISOString() };
};

const escalationRecipients = async (row) => {
  const ids = new Set(await users.listAdminIds());

  if (row.assigned_officer_id) {
    const officer = await officers.findById(row.assigned_officer_id).catch(() => null);
    if (officer?.user_id) ids.add(officer.user_id);
  }

  return [...ids];
};

/** Record one step of the escalation ladder and notify its recipients. */
const escalateLevel = async ({ row, level, reason, automatic, actor }) => {
  const role = roleForLevel(level);
  const previousRole = level === 1 ? "Officer" : roleForLevel(level - 1);

  await sla.setComplaintSla(row.id, {
    escalationLevel: level,
    escalatedAt: new Date().toISOString(),
  });

  await sla.recordEscalation({
    complaintId: row.id,
    level,
    fromRole: previousRole,
    toRole: role,
    reason,
    automatic,
    actorId: actor?.id || null,
    actorName: actor?.name || (automatic ? "System" : "Administrator"),
  });

  await complaints.addTimelineEntry(row.id, {
    status: row.status,
    note: automatic
      ? `SLA breached. Escalated to the ${role}.`
      : `Escalated to the ${role}${reason ? `: ${reason}` : "."}`,
    by: actor?.name || "System",
  });

  const recipients = await escalationRecipients(row);
  if (recipients.length) {
    await notifications.createForUsers(recipients, {
      title: `SLA escalation → ${role}: ${code(row.id)}`,
      body: `${row.address || "Complaint"} is past its resolution deadline. ${
        reason || "Action is required."
      }`,
      type: "escalation",
      complaintId: row.id,
    });
  }

  // WhatsApp alerts are best effort and can be switched off in Settings.
  try {
    const adminTemplate = automatic && level === 1 ? "adminSlaOverdue" : "adminEscalated";
    await whatsapp.notifyAdmins(adminTemplate, row, {
      dedupeKey: `complaint:${row.id}:${adminTemplate}:${level}`,
      extra: { escalationRole: role, reason: reason || "" },
    });

    if (row.assigned_officer_id) {
      const officer = await officers.findById(row.assigned_officer_id).catch(() => null);
      if (officer?.user_id) {
        await whatsapp.notifyOfficer(officer.user_id, "officerEscalated", row, {
          dedupeKey: `complaint:${row.id}:officer-escalated:${level}`,
          extra: { escalationRole: role, reason: reason || "" },
        });
      }
    }
  } catch (error) {
    logger.warn("WhatsApp escalation alert skipped", {
      complaintId: row.id,
      error: error.message,
    });
  }

  logger.info("Complaint escalated", {
    complaintId: row.id,
    level,
    role,
    automatic,
  });

  return { level, role };
};

/**
 * Automatic sweep: refreshes the stored SLA flag, then escalates each overdue
 * complaint one stage at a time. The configured stage gap (hours) prevents the
 * ladder from jumping from officer to commissioner within minutes.
 */
let sweeping = false;

export const runEscalationSweep = async () => {
  // Guard against the startup pass and the interval overlapping in one process.
  if (sweeping) return { checked: 0, escalated: 0, skipped: true };
  sweeping = true;

  try {
    return await escalateSweep();
  } finally {
    sweeping = false;
  }
};

const escalateSweep = async () => {
  const config = await settings.get();
  const stageHours = Math.max(1, Number(config.escalationStageHours) || 12);

  await sla.refreshSlaFlags(config.slaNearThresholdPercent);

  const rows = await sla.overdueComplaints();
  let escalated = 0;

  for (const row of rows) {
    const overdueHours = (Date.now() - new Date(row.sla_due_at).getTime()) / 3_600_000;
    const nextLevel = Number(row.escalation_level || 0) + 1;

    if (nextLevel > MAX_ESCALATION_LEVEL) continue;

    // One rung per sweep: level 1 at the deadline, then each following stage
    // waits `escalationStageHours` before the next role is notified.
    const eligibleAt =
      new Date(row.sla_due_at).getTime() + (nextLevel - 1) * stageHours * 3_600_000;
    if (Date.now() < eligibleAt) continue;

    await escalateLevel({
      row,
      level: nextLevel,
      reason: `SLA deadline passed ${Math.max(0, Math.round(overdueHours))} hour(s) ago.`,
      automatic: true,
    });
    escalated += 1;
  }

  return { checked: rows.length, escalated };
};

/** Administrator-driven escalation from the complaint console. */
export const manualEscalate = async (actor, id, payload = {}, context = {}) => {
  requireAdmin(actor);

  const row = await complaints.findRowById(id);
  if (!row) throw new AppError(ERROR_CODES.NOT_FOUND, "That complaint could not be found.");

  if (["Closed", "Rejected"].includes(row.status)) {
    throw new AppError(ERROR_CODES.CONFLICT, "A closed complaint cannot be escalated.");
  }

  const requested = Number(payload.level);
  const current = Number(row.escalation_level || 0);
  const level = Number.isInteger(requested) ? requested : Math.min(current + 1, MAX_ESCALATION_LEVEL);

  if (level < 1 || level > MAX_ESCALATION_LEVEL) {
    throw new AppError(ERROR_CODES.VALIDATION, "Choose an escalation level from 1 to 3.");
  }
  if (level <= current) {
    throw new AppError(
      ERROR_CODES.CONFLICT,
      `This complaint is already at escalation level ${current}.`
    );
  }

  const reason =
    String(payload.reason || "").trim().slice(0, 300) || "Escalated by the city administrator.";

  let last = null;
  for (let step = current + 1; step <= level; step += 1) {
    last = await escalateLevel({ row, level: step, reason, automatic: false, actor });
  }

  await audit.record({
    actorId: actor.id,
    action: "admin.complaint_escalated",
    entity: "complaint",
    entityId: id,
    ip: context.ip,
    userAgent: context.userAgent,
    metadata: { fromLevel: current, toLevel: level, reason },
  });

  return {
    escalation: { level: last?.level || level, role: last?.role || roleForLevel(level) },
    message: `Complaint escalated to the ${last?.role || roleForLevel(level)}.`,
  };
};

/** Re-stamp the clock when a complaint is reopened after a failed fix. */
export const resetAfterReopen = async (row) => {
  const { hours, dueAt } = await deadlineFor(row.complaint_category, new Date());
  await sla.setComplaintSla(row.id, {
    hours,
    dueAt,
    status: "within",
    escalationLevel: 0,
    escalatedAt: null,
  });
  return { hours, dueAt };
};

export const totals = () => sla.slaTotals();
export const ratingSummary = () => sla.ratingSummary();
export const escalationCounts = () => sla.escalationByLevel();
export const history = (id) => sla.listEscalations(id);

export default {
  policies,
  hoursForCategory,
  savePolicy,
  deadlineFor,
  runEscalationSweep,
  manualEscalate,
  resetAfterReopen,
  totals,
  ratingSummary,
  escalationCounts,
  history,
};
