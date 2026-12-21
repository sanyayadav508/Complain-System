-- 008 Notification types used by the SLA escalation and citizen feedback flows.
-- Additive: the existing allowed values are preserved and two are added.

ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE notifications
  ADD CONSTRAINT notifications_type_check CHECK (
    type IN (
      'system', 'complaint', 'status', 'upvote', 'comment',
      'admin', 'broadcast', 'escalation', 'feedback'
    )
  );
