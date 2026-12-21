import { AppError, ERROR_CODES } from "../../shared/errors.js";
import { EMAIL_TEMPLATES } from "../../shared/constants.js";
import { emailAddress, requiredText } from "../../shared/validation.js";
import * as settings from "../repositories/settings.repository.js";
import * as audit from "../repositories/audit.repository.js";
import { requireAdmin } from "../utils/authz.js";

const boolean = (value, field) => {
  if (typeof value !== "boolean") {
    throw new AppError(ERROR_CODES.VALIDATION, `${field} must be true or false.`);
  }
  return value;
};

export const get = async () => ({ settings: await settings.get() });

/** Accept a full form submission or a partial patch of known keys. */
export const save = async (actor, payload = {}, context = {}) => {
  requireAdmin(actor);

  const current = await settings.get();
  const next = { ...current, ...payload };

  const slaDays = Number(next.slaDays);

  if (!Number.isInteger(slaDays) || slaDays < 1 || slaDays > 30) {
    throw new AppError(ERROR_CODES.VALIDATION, "SLA days must be a whole number from 1 to 30.");
  }

  const wholeNumber = (value, field, min, max) => {
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
      throw new AppError(
        ERROR_CODES.VALIDATION,
        `${field} must be a whole number between ${min} and ${max}.`
      );
    }
    return parsed;
  };

  const duplicateWindowDays = wholeNumber(
    next.duplicateWindowDays ?? current.duplicateWindowDays,
    "Duplicate detection window",
    1,
    180
  );
  const escalationStageHours = wholeNumber(
    next.escalationStageHours ?? current.escalationStageHours,
    "Escalation stage gap",
    1,
    168
  );
  const slaNearThresholdPercent = wholeNumber(
    next.slaNearThresholdPercent ?? current.slaNearThresholdPercent,
    "Near-deadline threshold",
    5,
    50
  );

  // Merge over the stored templates so a partial patch that updates one
  // template never discards the customised subjects/bodies of the others.
  const emailTemplates = { ...(current.emailTemplates || {}) };

  for (const key of Object.keys(EMAIL_TEMPLATES)) {
    const entry = next.emailTemplates?.[key];
    if (!entry) continue;

    emailTemplates[key] = {
      subject: String(entry.subject ?? "").trim().slice(0, 200),
      body: String(entry.body ?? "").trim().slice(0, 4000),
    };
  }

  const patch = {
    cityName: requiredText(next.cityName, { field: "City name", min: 2, max: 60 }),
    department: requiredText(next.department, { field: "Department", min: 2, max: 80 }),
    supportEmail: emailAddress(next.supportEmail),
    slaDays,
    duplicateWindowDays,
    escalationStageHours,
    slaNearThresholdPercent,
    autoAssignWard: boolean(next.autoAssignWard, "Auto-assign ward"),
    autoAssignOfficer: boolean(
      next.autoAssignOfficer === undefined ? current.autoAssignOfficer : next.autoAssignOfficer,
      "Auto-assign officer"
    ),
    requireWorkPhotos: boolean(
      next.requireWorkPhotos === undefined ? current.requireWorkPhotos : next.requireWorkPhotos,
      "Require resolution photos"
    ),
    allowRegistration: boolean(next.allowRegistration, "Allow registration"),
    requirePhoneVerification: boolean(
      next.requirePhoneVerification === undefined
        ? current.requirePhoneVerification !== false
        : next.requirePhoneVerification,
      "Require mobile verification"
    ),
    notifyOnNewComplaint: boolean(next.notifyOnNewComplaint, "Notify on new complaint"),
    emailNotifications: boolean(
      next.emailNotifications === undefined ? true : next.emailNotifications,
      "Email notifications"
    ),
    emailTemplates,
  };

  const updated = await settings.save(patch);

  await audit.record({
    actorId: actor.id,
    action: "admin.settings_updated",
    entity: "settings",
    entityId: "1",
    ip: context.ip,
    userAgent: context.userAgent,
    metadata: patch,
  });

  return { settings: updated, message: "Settings saved." };
};
