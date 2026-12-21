import { PENDING_STATUSES, ACTIVE_WORK_STATUSES, RESOLVED_STATUSES } from "../../shared/constants.js";
import { query } from "../config/database.js";

const OFFICER_SELECT = `
  SELECT o.*, u.name, u.email, u.status AS user_status,
         (SELECT count(*) FROM complaints c WHERE c.assigned_officer_id = o.id)::int AS complaint_count,
         (SELECT count(*) FROM complaints c
           WHERE c.assigned_officer_id = o.id AND c.status = ANY($1::text[]))::int AS resolved_count
  FROM officers o
  JOIN users u ON u.id = o.user_id
`;

export const findByUserId = async (userId, db = null) => {
  const exec = db ? (sql, params) => db.query(sql, params) : query;
  const { rows } = await exec("SELECT * FROM officers WHERE user_id = $1", [userId]);
  return rows[0] || null;
};

export const findById = async (id) => {
  const { rows } = await query(`${OFFICER_SELECT} WHERE o.id = $2`, [RESOLVED_STATUSES, id]);
  return rows[0] || null;
};

export const findByEmployeeCode = async (code) => {
  const { rows } = await query(`${OFFICER_SELECT} WHERE lower(o.employee_code) = lower($2)`, [
    RESOLVED_STATUSES,
    code,
  ]);
  return rows[0] || null;
};

/**
 * Active officers with live workload, completion speed and citizen rating. Used
 * by the automatic assignment scorer and the admin officer directory.
 */
export const listWithWorkload = async () => {
  const { rows } = await query(
    `SELECT o.*, u.name, u.email, u.status AS user_status,
            count(c.id) FILTER (WHERE c.status = ANY($1::text[]))::int AS active_count,
            count(c.id) FILTER (WHERE c.status = ANY($2::text[]))::int AS resolved_count,
            COALESCE(avg(c.rating) FILTER (WHERE c.rating IS NOT NULL), 0)::float AS rating,
            COALESCE(
              avg(EXTRACT(EPOCH FROM (c.resolved_at - c.created_at)) / 86400)
                FILTER (WHERE c.resolved_at IS NOT NULL),
              0
            )::float AS average_days
     FROM officers o
     JOIN users u ON u.id = o.user_id
     LEFT JOIN complaints c ON c.assigned_officer_id = o.id
     WHERE o.is_active = true AND u.status = 'active'
     GROUP BY o.id, u.name, u.email, u.status
     ORDER BY active_count ASC, u.name ASC`,
    [PENDING_STATUSES.concat(ACTIVE_WORK_STATUSES), RESOLVED_STATUSES]
  );
  return rows;
};

export const listActive = async () => {
  const { rows } = await query(
    `${OFFICER_SELECT}
     WHERE o.is_active = true AND u.status = 'active'
     ORDER BY u.name ASC`,
    [RESOLVED_STATUSES]
  );
  return rows;
};

export const create = async (officer, db = null) => {
  const exec = db ? (sql, params) => db.query(sql, params) : query;
  const { rows } = await exec(
    `INSERT INTO officers (user_id, employee_code, designation, zone, phone)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING *`,
    [
      officer.userId,
      officer.employeeCode || "",
      officer.designation || "Sanitation Officer",
      officer.zone || "Central",
      officer.phone || "",
    ]
  );
  return rows[0];
};

/** Counters shown on the officer dashboard. */
export const dashboardStats = async (officerId) => {
  const { rows } = await query(
    `SELECT count(*)::int AS total,
            count(*) FILTER (WHERE status = ANY($2::text[]))::int AS pending,
            count(*) FILTER (WHERE status = ANY($3::text[]))::int AS in_progress,
            count(*) FILTER (WHERE status = ANY($4::text[]))::int AS resolved,
            count(*) FILTER (
              WHERE sla_due_at IS NOT NULL AND sla_due_at <= now()
                AND status NOT IN ('Resolved', 'Citizen Verification', 'Closed', 'Rejected')
            )::int AS overdue,
            COALESCE(
              avg(EXTRACT(EPOCH FROM (resolved_at - created_at)) / 86400)
                FILTER (WHERE resolved_at IS NOT NULL),
              0
            )::float AS average_days,
            COALESCE(avg(rating) FILTER (WHERE rating IS NOT NULL), 0)::float AS rating,
            count(rating)::int AS rating_count
     FROM complaints
     WHERE assigned_officer_id = $1`,
    [officerId, PENDING_STATUSES, ACTIVE_WORK_STATUSES, RESOLVED_STATUSES]
  );

  const today = await query(
    `SELECT count(DISTINCT complaint_id)::int AS total
     FROM complaint_assignments
     WHERE officer_id = $1 AND assigned_at::date = CURRENT_DATE`,
    [officerId]
  );

  return { ...rows[0], assigned_today: today.rows[0].total };
};

/** Last six months of assigned/resolved work for the officer dashboard. */
export const monthlyPerformance = async (officerId, months = 6) => {
  const { rows } = await query(
    `SELECT to_char(date_trunc('month', created_at), 'YYYY-MM') AS month,
            count(*)::int AS assigned,
            count(*) FILTER (
              WHERE status IN ('Resolved', 'Citizen Verification', 'Closed')
            )::int AS resolved,
            COALESCE(avg(rating) FILTER (WHERE rating IS NOT NULL), 0)::float AS rating
     FROM complaints
     WHERE assigned_officer_id = $1
       AND created_at >= date_trunc('month', now()) - make_interval(months => $2::int - 1)
     GROUP BY 1
     ORDER BY 1 ASC`,
    [officerId, months]
  );
  return rows;
};

export const countByStatus = async (officerId) => {
  const { rows } = await query(
    `SELECT status, count(*)::int AS count
     FROM complaints WHERE assigned_officer_id = $1 GROUP BY status`,
    [officerId]
  );
  return rows;
};

export default {
  findByUserId,
  findById,
  findByEmployeeCode,
  listActive,
  listWithWorkload,
  create,
  dashboardStats,
  monthlyPerformance,
  countByStatus,
};
