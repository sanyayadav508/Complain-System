-- 007 Civic operations: per-category SLA, escalation, evidence, feedback,
-- suggested assignment and officer availability. Additive only.

/* --------------------------- SLA policies ----------------------------- */

CREATE TABLE IF NOT EXISTS sla_policies (
  category_id text PRIMARY KEY,
  hours integer NOT NULL,
  updated_by text REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sla_policies_hours_check CHECK (hours BETWEEN 1 AND 720)
);

INSERT INTO sla_policies (category_id, hours) VALUES
  ('road', 168),
  ('water-supply', 48),
  ('electricity', 48),
  ('street-light', 72),
  ('garbage-collection', 24),
  ('drainage', 48),
  ('public-property-damage', 120),
  ('other', 72)
ON CONFLICT (category_id) DO NOTHING;

/* ------------------------------ officers ------------------------------ */

ALTER TABLE officers
  ADD COLUMN IF NOT EXISTS department text NOT NULL DEFAULT 'Sanitation',
  ADD COLUMN IF NOT EXISTS availability text NOT NULL DEFAULT 'available';

ALTER TABLE officers DROP CONSTRAINT IF EXISTS officers_availability_check;
ALTER TABLE officers
  ADD CONSTRAINT officers_availability_check
  CHECK (availability IN ('available', 'busy', 'on-leave'));

CREATE INDEX IF NOT EXISTS officers_department_idx ON officers (department);
CREATE INDEX IF NOT EXISTS officers_availability_idx ON officers (availability);

/* ----------------------------- complaints ----------------------------- */

ALTER TABLE complaints
  ADD COLUMN IF NOT EXISTS sla_hours integer,
  ADD COLUMN IF NOT EXISTS sla_due_at timestamptz,
  ADD COLUMN IF NOT EXISTS sla_status text NOT NULL DEFAULT 'within',
  ADD COLUMN IF NOT EXISTS during_photo text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS evidence_verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS evidence_verified_by text REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS escalation_level integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS escalated_at timestamptz,
  ADD COLUMN IF NOT EXISTS suggested_officer_id text REFERENCES officers(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS rating integer,
  ADD COLUMN IF NOT EXISTS feedback text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS feedback_photo text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS rated_at timestamptz;

ALTER TABLE complaints DROP CONSTRAINT IF EXISTS complaints_sla_status_check;
ALTER TABLE complaints
  ADD CONSTRAINT complaints_sla_status_check
  CHECK (sla_status IN ('within', 'near', 'overdue'));

ALTER TABLE complaints DROP CONSTRAINT IF EXISTS complaints_rating_check;
ALTER TABLE complaints
  ADD CONSTRAINT complaints_rating_check
  CHECK (rating IS NULL OR (rating BETWEEN 1 AND 5));

ALTER TABLE complaints DROP CONSTRAINT IF EXISTS complaints_escalation_level_check;
ALTER TABLE complaints
  ADD CONSTRAINT complaints_escalation_level_check
  CHECK (escalation_level BETWEEN 0 AND 3);

CREATE INDEX IF NOT EXISTS complaints_sla_due_idx
  ON complaints (sla_due_at)
  WHERE sla_due_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS complaints_sla_status_idx ON complaints (sla_status);
CREATE INDEX IF NOT EXISTS complaints_rating_idx
  ON complaints (rating)
  WHERE rating IS NOT NULL;
CREATE INDEX IF NOT EXISTS complaints_suggested_officer_idx
  ON complaints (suggested_officer_id)
  WHERE suggested_officer_id IS NOT NULL;

-- Backfill the deadline for existing rows from the category policy. The
-- created_at anchor keeps historical SLA reporting meaningful.
UPDATE complaints c
SET sla_hours = p.hours,
    sla_due_at = c.created_at + make_interval(hours => p.hours),
    sla_status = CASE
      WHEN c.status IN ('Resolved', 'Citizen Verification', 'Closed', 'Rejected') THEN 'within'
      WHEN c.created_at + make_interval(hours => p.hours) <= now() THEN 'overdue'
      ELSE 'within'
    END
FROM sla_policies p
WHERE c.sla_due_at IS NULL
  AND COALESCE(c.complaint_category, 'garbage-collection') = p.category_id;

/* -------------------------- escalation history ------------------------ */

CREATE TABLE IF NOT EXISTS escalation_history (
  id bigserial PRIMARY KEY,
  complaint_id text NOT NULL REFERENCES complaints(id) ON DELETE CASCADE,
  level integer NOT NULL,
  from_role text NOT NULL DEFAULT 'Officer',
  to_role text NOT NULL,
  reason text NOT NULL DEFAULT '',
  automatic boolean NOT NULL DEFAULT false,
  actor_id text REFERENCES users(id) ON DELETE SET NULL,
  actor_name text NOT NULL DEFAULT 'System',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT escalation_history_level_check CHECK (level BETWEEN 1 AND 3)
);

CREATE INDEX IF NOT EXISTS escalation_history_complaint_idx
  ON escalation_history (complaint_id, created_at);
CREATE INDEX IF NOT EXISTS escalation_history_created_idx
  ON escalation_history (created_at DESC);
