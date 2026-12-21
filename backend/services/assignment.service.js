import { AppError, ERROR_CODES } from "../../shared/errors.js";
import { CATEGORY_DEPARTMENT, ESCALATION_LEVELS, findComplaintCategory } from "../../shared/constants.js";
import * as officers from "../repositories/officer.repository.js";
import * as wards from "../repositories/ward.repository.js";
import * as complaints from "../repositories/complaint.repository.js";
import { requireAdmin } from "../utils/authz.js";

/**
 * Score every active officer for a complaint. Ward/zone proximity, department
 * fit, availability and current workload decide the ranking; the administrator
 * always makes the final call.
 */
const scoreOfficer = ({ officer, ward, department }) => {
  let score = 0;
  const reasons = [];

  const wardZone = ward?.zone ? String(ward.zone) : "";
  const officerZone = officer.zone ? String(officer.zone) : "";

  if (wardZone && officerZone && wardZone.toLowerCase() === officerZone.toLowerCase()) {
    score += 40;
    reasons.push(`${officerZone} zone matches the ward`);
  } else if (wardZone && officerZone) {
    score -= 5;
  }

  if (officer.department && officer.department === department) {
    score += 30;
    reasons.push(`${department} department`);
  } else if (officer.department === "General") {
    score += 8;
    reasons.push("general department covers the category");
  }

  if (officer.availability === "available") {
    score += 20;
    reasons.push("available now");
  } else if (officer.availability === "busy") {
    score += 5;
    reasons.push("busy but active");
  } else if (officer.availability === "on-leave") {
    score -= 100;
    reasons.push("on leave");
  }

  const open = Number(officer.active_count) || 0;
  if (open <= 3) {
    score += 15;
  } else if (open <= 6) {
    score += 5;
  } else if (open <= 10) {
    score -= 10;
  } else {
    score -= 25;
    reasons.push(`high workload (${open} open)`);
  }
  reasons.push(`${open} open complaint${open === 1 ? "" : "s"}`);

  if (ward?.assigned_officer_id && ward.assigned_officer_id === officer.id) {
    score += 25;
    reasons.push("officer assigned to this ward");
  }

  const rating = Number(officer.rating) || 0;
  if (rating > 0) score += Math.round(rating * 2);

  return { score, reasons };
};

const candidateShape = (officer, extra = {}) => ({
  id: officer.id,
  name: officer.name || officer.officer_name || "Officer",
  employeeCode: officer.employee_code || "",
  designation: officer.designation || "Sanitation Officer",
  zone: officer.zone || "",
  department: officer.department || "Sanitation",
  availability: officer.availability || "available",
  activeCount: Number(officer.active_count) || 0,
  resolvedCount: Number(officer.resolved_count) || 0,
  averageDays: Number(officer.average_days) || 0,
  rating: Number(officer.rating) || 0,
  ...extra,
});

const departmentFor = (categoryId) => CATEGORY_DEPARTMENT[categoryId || ""] || "General";

/** Rank active officers for a ward/category pair. */
export const rankOfficers = async ({ wardId = "", categoryId = "", excludeOfficerId = "" }) => {
  const ward = wardId ? await wards.findRowById(wardId) : null;
  const department = departmentFor(categoryId);
  const rows = await officers.listWithWorkload();

  const ranked = rows
    .filter((officer) => officer.id !== excludeOfficerId)
    .filter((officer) => officer.availability !== "on-leave")
    .map((officer) => {
      const { score, reasons } = scoreOfficer({ officer, ward, department });
      return candidateShape(officer, { score, reasons });
    })
    .sort((left, right) => right.score - left.score || left.activeCount - right.activeCount);

  return { ward, department, candidates: ranked };
};

/** Suggested officer for a saved complaint (admin review step). */
export const suggestForComplaint = async (actor, id) => {
  requireAdmin(actor);

  const row = await complaints.findRowById(id);
  if (!row) throw new AppError(ERROR_CODES.NOT_FOUND, "That complaint could not be found.");

  const { ward, department, candidates } = await rankOfficers({
    wardId: row.ward_id || "",
    categoryId: row.complaint_category || "",
  });

  return {
    complaintId: row.id,
    ward: ward ? { id: ward.id, name: ward.name, zone: ward.zone } : null,
    department,
    suggested: candidates[0] || null,
    candidates: candidates.slice(0, 5),
    currentOfficerId: row.assigned_officer_id || "",
  };
};

/** Internal suggestion used when a complaint is first created. */
export const suggestForNewComplaint = async ({ wardId, categoryId }) => {
  const { department, candidates } = await rankOfficers({ wardId, categoryId });

  return { department, suggested: candidates[0] || null, candidates: candidates.slice(0, 5) };
};

export const escalationLadder = () =>
  ESCALATION_LEVELS.map((entry) => ({ ...entry }));

export default {
  rankOfficers,
  suggestForComplaint,
  suggestForNewComplaint,
  escalationLadder,
};
