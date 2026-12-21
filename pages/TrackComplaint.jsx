import { useCallback } from "react";
import { Link, useParams } from "react-router-dom";
import StatusBadge from "../components/StatusBadge";
import { useService } from "../hooks/useService";
import { formatDateTime } from "../utils/format";
import { call } from "../utils/api";

/**
 * Public, signed complaint tracker linked from every WhatsApp message.
 * The page intentionally shows no citizen identity or street address.
 */
export default function TrackComplaint() {
  const { token } = useParams();
  const load = useCallback(() => call("trackComplaint", { token }), [token]);
  const { data, loading, error } = useService(load);
  const complaint = data?.complaint;

  return (
    <div className="details track-page">
      <div className="info">
        <p className="eyebrow eyebrow-dark">BHOPAL NAGRIK · TRACKING</p>
        <h1>Complaint status</h1>
        <p className="page-intro">
          This private link follows one complaint. Do not forward it publicly.
        </p>

        {loading && <p className="empty-state">Checking the latest status…</p>}

        {!loading && error && (
          <div className="form-message" role="alert">
            {error}
            <p className="label-hint" style={{ marginTop: "0.6rem" }}>
              Ask the city office for a new link, or sign in to your account to see all
              your complaints.
            </p>
          </div>
        )}

        {complaint && (
          <>
            <div className="details-head">
              <div>
                <h2>{complaint.code}</h2>
                <p className="complaint-meta">
                  {complaint.category}
                  {complaint.issue ? ` · ${complaint.issue}` : ""}
                  {complaint.ward ? ` · ${complaint.ward}` : ""}
                </p>
              </div>
              <StatusBadge status={complaint.status} />
            </div>

            <dl className="detail-grid">
              <div>
                <dt>Priority</dt>
                <dd>{complaint.priority || "Medium"}</dd>
              </div>
              <div>
                <dt>Assigned officer</dt>
                <dd>{complaint.officerName || "Ward team"}</dd>
              </div>
              <div>
                <dt>Reported</dt>
                <dd>{formatDateTime(complaint.createdAt)}</dd>
              </div>
              <div>
                <dt>Expected resolution</dt>
                <dd>
                  {complaint.slaDueAt ? formatDateTime(complaint.slaDueAt) : "As per ward SLA"}
                </dd>
              </div>
            </dl>

            <h2 className="section-title">Progress</h2>
            {(complaint.timeline || []).length === 0 ? (
              <p className="empty-state">No status update has been recorded yet.</p>
            ) : (
              <ul className="timeline">
                {complaint.timeline.map((entry, index) => (
                  <li key={`${entry.status}-${entry.at}-${index}`}>
                    <b>{entry.status}</b>
                    <p>{formatDateTime(entry.at)}</p>
                  </li>
                ))}
              </ul>
            )}

            {complaint.rating !== null && complaint.rating !== undefined && (
              <p className="details-note">Citizen rating: {complaint.rating}/5</p>
            )}
          </>
        )}

        <p className="details-note">
          <Link to="/login">Sign in</Link> to file a new complaint or manage your account.
        </p>
      </div>
    </div>
  );
}
