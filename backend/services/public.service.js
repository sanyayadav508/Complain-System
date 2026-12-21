import { COMPLAINT_CATEGORIES, complaintCategoryLabel } from "../../shared/constants.js";
import * as complaints from "../repositories/complaint.repository.js";
import * as wards from "../repositories/ward.repository.js";
import * as sla from "../repositories/sla.repository.js";

const round = (value) => Math.round(Number(value || 0) * 10) / 10;

/**
 * Aggregated public transparency figures. Only counts leave this service: no
 * citizen name, contact, address or complaint text is ever included.
 */
export const stats = async () => {
  const [totals, categoryRows, wardRows, monthlyRows, buckets, rating, zoneRows] =
    await Promise.all([
      complaints.analyticsTotals(),
      complaints.countByCategory(),
      wards.wardStats(),
      complaints.monthlyCounts(12),
      complaints.resolutionBuckets(),
      sla.ratingSummary(),
      wards.zoneStats(),
    ]);

  const categoryCounts = Object.fromEntries(
    categoryRows.map((row) => [row.complaint_category, row.count])
  );

  const monthMap = new Map(monthlyRows.map((row) => [row.month, row]));
  const byMonth = Array.from({ length: 12 }, (_, index) => {
    const date = new Date();
    date.setDate(1);
    date.setMonth(date.getMonth() - (11 - index));
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
    const row = monthMap.get(key);
    return {
      label: date.toLocaleDateString("en-IN", { month: "short", year: "2-digit" }),
      key,
      value: row?.total || 0,
      resolved: row?.resolved || 0,
    };
  });

  const completed = totals.resolved + totals.citizen_verification + totals.closed;
  const open =
    totals.pending +
    totals.accepted +
    totals.assigned +
    totals.in_progress +
    totals.reopened;

  return {
    generatedAt: new Date().toISOString(),
    totals: {
      complaints: totals.complaints,
      resolved: completed,
      pending: totals.pending || 0,
      open,
      resolutionRate: totals.complaints
        ? Math.round((completed / totals.complaints) * 100)
        : 0,
      averageResolutionDays: round(totals.average_resolution_days),
      overdue: totals.overdue || 0,
      reopened: totals.reopened || 0,
      averageRating: round(rating.average),
      ratingCount: rating.total,
    },
    byCategory: COMPLAINT_CATEGORIES.map((category) => ({
      id: category.id,
      label: category.label,
      value: categoryCounts[category.id] || 0,
    })),
    byWard: wardRows
      .map((row) => ({
        id: row.id,
        wardNumber: row.ward_number,
        wardName: row.name,
        area: row.area,
        zoneNumber: row.zone_number,
        total: Number(row.total) || 0,
        pending: Number(row.pending) || 0,
        resolved: Number(row.resolved) || 0,
        overdue: Number(row.overdue) || 0,
        averageResolutionDays: Number(row.average_days) || 0,
      }))
      .sort((left, right) => right.total - left.total),
    byZone: zoneRows
      .map((row) => ({
        zoneNumber: row.zone_number,
        zone: row.zone,
        wards: Number(row.wards) || 0,
        total: Number(row.total) || 0,
        resolved: Number(row.resolved) || 0,
        overdue: Number(row.overdue) || 0,
      }))
      .filter((zone) => zone.total > 0)
      .sort((left, right) => right.total - left.total),
    byMonth,
    resolutionBuckets: [
      { label: "Within 1 day", value: buckets.within_1 || 0 },
      { label: "1–3 days", value: buckets.within_3 || 0 },
      { label: "3–7 days", value: buckets.within_7 || 0 },
      { label: "Over 7 days", value: buckets.over_7 || 0 },
    ],
    topCategory: COMPLAINT_CATEGORIES.map((category) => ({
      label: category.label,
      value: categoryCounts[category.id] || 0,
    })).sort((left, right) => right.value - left.value)[0],
  };
};

export const categories = () =>
  COMPLAINT_CATEGORIES.map((category) => ({
    id: category.id,
    label: complaintCategoryLabel(category.id),
  }));

export default { stats, categories };
