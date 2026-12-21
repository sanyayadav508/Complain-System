import { query } from "../config/database.js";

/** Configurable resolution window per civic category. */
export const listPolicies = async () => {
  const { rows } = await query(
    "SELECT category_id, hours, updated_at FROM sla_policies ORDER BY category_id ASC"
  );
  return rows;
};

export const upsertPolicy = async ({ categoryId, hours, actorId }) => {
  const { rows } = await query(
    `INSERT INTO sla_policies (category_id, hours, updated_by, updated_at)
     VALUES ($1, $2, $3, now())
     ON CONFLICT (category_id) DO UPDATE
       SET hours = EXCLUDED.hours,
           updated_by = EXCLUDED.updated_by,
           updated_at = now()
     RETURNING category_id, hours, updated_at`,
    [categoryId, hours, actorId || null]
  );
  return rows[0];
};

export const setComplaintSla = async (
  id,
  { hours, dueAt, status, escalationLevel, escalatedAt },
  db = null
) => {
  const exec = db ? (sql, params) => db.query(sql, params) : query;
  const params = [id];
  const sets = [];

  if (hours !== undefined) {
    params.push(hours);
    sets.push(`sla_hours = $${params.length}`);
  }
  if (dueAt !== undefined) {
    params.push(dueAt);
    sets.push(`sla_due_at = $${params.length}`);
  }
  if (status !== undefined) {
    params.push(status);
    sets.push(`sla_status = $${params.length}`);
  }
  if (escalationLevel !== undefined) {
    params.push(escalationLevel);
    sets.push(`escalation_level = $${params.length}`);
  }
  if (escalatedAt !== undefined) {
    params.push(escalatedAt);
    sets.push(`escalated_at = $${params.length}`);
  }

  if (!sets.length) return null;

  const { rows } = await exec(
    `UPDATE complaints SET ${sets.join(", ")} WHERE id = $1 RETURNING *`,
    params
  );
  return rows[0] || null;
};

export const recordEscalation = async ({
  complaintId,
  level,
  fromRole,
  toRole,
  reason = "",
  automatic = false,
  actorId = null,
  actorName = "System",
}) => {
  await query(
    `INSERT INTO escalation_history
       (complaint_id, level, from_role, to_role, reason, automatic, actor_id, actor_name)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [complaintId, level, fromRole || "Officer", toRole, reason, automatic, actorId, actorName]
  );
};

export const listEscalations = async (complaintId) => {
  const { rows } = await query(
    `SELECT * FROM escalation_history
     WHERE complaint_id = $1
     ORDER BY created_at ASC, id ASC`,
    [complaintId]
  );
  return rows;
};

/** Open complaints whose SLA deadline has passed, with the live officer. */
export const overdueComplaints = async (limit = 200) => {
  const { rows } = await query(
    `SELECT c.*, w.zone AS ward_zone, w.zone_number AS ward_zone_number
     FROM complaints c
     LEFT JOIN wards w ON w.id = c.ward_id
     WHERE c.sla_due_at IS NOT NULL
       AND c.sla_due_at <= now()
       AND c.status NOT IN ('Resolved', 'Citizen Verification', 'Closed', 'Rejected')
       AND c.escalation_level < 3
     ORDER BY c.sla_due_at ASC
     LIMIT $1`,
    [limit]
  );
  return rows;
};

/** Refresh the stored flag so indexed lists and reports stay meaningful. */
export const refreshSlaFlags = async (nearThresholdPercent = 20) => {
  const percent = Math.min(50, Math.max(5, Number(nearThresholdPercent) || 20));
  await query(
    `UPDATE complaints
     SET sla_status = CASE
       WHEN sla_due_at <= now() THEN 'overdue'
       WHEN sla_due_at <= now() + make_interval(
         mins => GREATEST(1, round(sla_hours * 60 * $1 / 100.0))::int
       ) THEN 'near'
       ELSE 'within'
     END
     WHERE sla_due_at IS NOT NULL
       AND status NOT IN ('Rejected')`,
    [percent]
  );
};

export const slaTotals = async () => {
  const { rows } = await query(
    `SELECT
       count(*) FILTER (
         WHERE sla_due_at IS NOT NULL
           AND sla_due_at <= now()
           AND status NOT IN ('Resolved', 'Citizen Verification', 'Closed', 'Rejected')
       )::int AS overdue,
       count(*) FILTER (
         WHERE sla_due_at > now()
           AND sla_due_at <= now() + interval '6 hours'
           AND status NOT IN ('Resolved', 'Citizen Verification', 'Closed', 'Rejected')
       )::int AS near_deadline,
       count(*) FILTER (
         WHERE escalation_level > 0
           AND status NOT IN ('Closed', 'Rejected')
       )::int AS escalated
     FROM complaints`
  );
  return rows[0] || { overdue: 0, near_deadline: 0, escalated: 0 };
};

export const ratingSummary = async () => {
  const { rows } = await query(
    `SELECT COALESCE(round(avg(rating)::numeric, 1), 0)::float AS average,
            count(rating)::int AS total,
            count(*) FILTER (WHERE rating = 5)::int AS five,
            count(*) FILTER (WHERE rating = 4)::int AS four,
            count(*) FILTER (WHERE rating = 3)::int AS three,
            count(*) FILTER (WHERE rating = 2)::int AS two,
            count(*) FILTER (WHERE rating = 1)::int AS one
     FROM complaints
     WHERE rating IS NOT NULL`
  );
  return (
    rows[0] || { average: 0, total: 0, five: 0, four: 0, three: 0, two: 0, one: 0 }
  );
};

export const escalationByLevel = async () => {
  const { rows } = await query(
    `SELECT level, count(*)::int AS total
     FROM escalation_history
     GROUP BY level
     ORDER BY level ASC`
  );
  return rows;
};

export default {
  listPolicies,
  upsertPolicy,
  setComplaintSla,
  recordEscalation,
  listEscalations,
  overdueComplaints,
  refreshSlaFlags,
  slaTotals,
  ratingSummary,
  escalationByLevel,
};
