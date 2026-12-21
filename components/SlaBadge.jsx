import { useEffect, useState } from "react";
import { formatDateTime } from "../utils/format";

const STATUS_LABELS = {
  within: "Within time",
  near: "Near deadline",
  overdue: "Overdue",
};

const formatRemaining = (ms) => {
  if (ms === null || ms === undefined || !Number.isFinite(Number(ms))) return "—";

  const value = Number(ms);
  const past = value < 0;
  const minutes = Math.max(0, Math.round(Math.abs(value) / 60_000));
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const rest = minutes % 60;

  const text = days
    ? `${days}d ${hours}h`
    : hours
      ? `${hours}h ${rest}m`
      : `${rest}m`;

  return past ? `${text} overdue` : `${text} left`;
};

/**
 * SLA status pill with an optional live countdown. The server sends the
 * deadline, so the remaining time keeps ticking between refreshes.
 */
export default function SlaBadge({ complaint, showRemaining = true, countdown = false }) {
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    if (!countdown) return undefined;
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [countdown]);

  const sla = complaint?.sla || null;
  if (!sla?.dueAt) return <span className="sla-pill sla-none">No SLA</span>;

  const finishedAt = complaint?.closedAt || complaint?.resolvedAt;
  const anchor = sla.finished && finishedAt ? new Date(finishedAt).getTime() : now;
  const remaining = new Date(sla.dueAt).getTime() - anchor;
  const status =
    remaining <= 0 ? "overdue" : sla.status === "near" ? "near" : "within";
  const percent = Number.isFinite(Number(sla.percentUsed)) ? sla.percentUsed : 0;

  return (
    <span className={`sla-wrap sla-${status}`} title={`SLA due ${formatDateTime(sla.dueAt)}`}>
      <span className={`sla-pill sla-${status}`}>{STATUS_LABELS[status]}</span>
      {showRemaining && (
        <span className="sla-remaining">
          {sla.finished ? "Closed" : formatRemaining(remaining)}
        </span>
      )}
      <span className="sla-meter" aria-hidden="true">
        <span style={{ width: `${Math.min(100, Math.max(0, percent))}%` }} />
      </span>
    </span>
  );
}
