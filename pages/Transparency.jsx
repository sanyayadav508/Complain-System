import { useCallback } from "react";
import { Link } from "react-router-dom";
import AreaChart from "../components/AreaChart";
import BarChart from "../components/BarChart";
import PieChart from "../components/PieChart";
import { useService } from "../hooks/useService";
import { call } from "../utils/api";
import { formatDateTime } from "../utils/format";
import "./admin/admin.css";

/**
 * Public civic transparency dashboard. It is readable without an account and
 * renders aggregated numbers only — no reporter, contact or address data.
 */
export default function Transparency() {
  const load = useCallback(() => call("publicStats"), []);
  const { data, loading, error, reload } = useService(load, { live: false });

  const totals = data?.totals;
  // Wards without complaints are omitted from the public view so the page stays
  // readable; the full master stays available to administrators.
  const activeWards = (data?.byWard || []).filter((ward) => ward.total > 0);
  const activeZones = data?.byZone || [];

  return (
    <div className="admin-shell console-shell transparency-shell">
      <header className="console-header">
        <div className="console-header-inner">
          <Link className="console-brand" to="/" aria-label="Nagarik Bhopal">
            <span className="brand-mark">N</span>
            <span>
              NAGARIK
              <small>PUBLIC TRANSPARENCY</small>
            </span>
          </Link>

          <div className="console-actions">
            <Link className="console-public" to="/">Home</Link>
            <Link className="console-public" to="/login">Sign in</Link>
          </div>
        </div>
      </header>

      <div className="admin-main">
        <div className="console-page-head">
          <h1>City transparency dashboard</h1>
          <small>
            Aggregated civic performance for Bhopal · no personal data is published
          </small>
        </div>

        <main className="admin-content">
          {error && <p className="form-message" role="alert">{error}</p>}

          <section className="admin-card">
            <h2>
              City at a glance
              <small>
                {loading
                  ? "Loading…"
                  : data?.generatedAt
                    ? `Updated ${formatDateTime(data.generatedAt)}`
                    : ""}
              </small>
            </h2>

            <div className="admin-stats">
              <div className="metric">
                <span>Total complaints</span>
                <b>{totals?.complaints ?? "—"}</b>
              </div>
              <div className="metric">
                <span>Pending complaints</span>
                <b>{totals?.pending ?? "—"}</b>
              </div>
              <div className="metric">
                <span>Resolved</span>
                <b>{totals?.resolved ?? "—"}</b>
              </div>
              <div className="metric">
                <span>Resolution percentage</span>
                <b>{totals ? `${totals.resolutionRate}%` : "—"}</b>
              </div>
              <div className="metric">
                <span>Average resolution time</span>
                <b>{totals ? `${totals.averageResolutionDays} days` : "—"}</b>
              </div>
              <div className="metric">
                <span>Open right now</span>
                <b>{totals?.open ?? "—"}</b>
              </div>
              <div className="metric">
                <span>Past SLA deadline</span>
                <b>{totals?.overdue ?? "—"}</b>
              </div>
              <div className="metric">
                <span>Average citizen rating</span>
                <b>{totals?.averageRating || "—"}{totals?.ratingCount ? ` / 5` : ""}</b>
              </div>
            </div>

            <button type="button" className="small-button" onClick={reload} disabled={loading}>
              {loading ? "Refreshing…" : "Refresh figures"}
            </button>
          </section>

          <div className="admin-grid-2">
            <section className="admin-card">
              <h2>Monthly complaint trend <small>Last 12 months</small></h2>
              <AreaChart
                data={data?.byMonth || []}
                secondary={(data?.byMonth || []).map((row) => ({
                  label: row.label,
                  value: row.resolved,
                }))}
              />
            </section>

            <section className="admin-card">
              <h2>Complaints by category</h2>
              <BarChart data={data?.byCategory || []} accent emptyLabel="No complaints yet" />
            </section>
          </div>

          <div className="admin-grid-2">
            <section className="admin-card">
              <h2>Resolution speed</h2>
              <PieChart
                data={data?.resolutionBuckets || []}
                emptyLabel="No resolved complaints yet"
              />
            </section>

            <section className="admin-card">
              <h2>Ward-wise distribution <small>Top 10 by volume</small></h2>
              <BarChart
                data={activeWards.slice(0, 10).map((ward) => ({
                  label: ward.wardNumber ? `Ward ${ward.wardNumber}` : ward.wardName,
                  value: ward.total,
                }))}
                emptyLabel="No complaints recorded yet"
              />
            </section>
          </div>

          <section className="admin-card">
            <h2>
              Zone-wise statistics
              <small>Total · resolved · overdue · wards with complaints only</small>
            </h2>

            {activeZones.length === 0 ? (
              <p className="admin-empty">
                {loading ? "Loading zones…" : "No complaints recorded yet."}
              </p>
            ) : (
              <div className="admin-table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Zone</th>
                      <th>Wards</th>
                      <th>Total</th>
                      <th>Resolved</th>
                      <th>Overdue</th>
                    </tr>
                  </thead>
                  <tbody>
                    {activeZones.map((zone) => (
                      <tr key={zone.zoneNumber ?? zone.zone}>
                        <td>
                          {zone.zoneNumber ? `Zone ${zone.zoneNumber}` : zone.zone || "Unassigned"}
                        </td>
                        <td>{zone.wards}</td>
                        <td>{zone.total}</td>
                        <td>{zone.resolved}</td>
                        <td>{zone.overdue}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="admin-card">
            <h2>
              Ward-wise statistics
              <small>Total · resolved · overdue · average days · wards with complaints only</small>
            </h2>

            {activeWards.length === 0 ? (
              <p className="admin-empty">
                {loading ? "Loading wards…" : "No complaints recorded yet."}
              </p>
            ) : (
              <div className="admin-table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Ward</th>
                      <th>Area</th>
                      <th>Zone</th>
                      <th>Total</th>
                      <th>Resolved</th>
                      <th>Overdue</th>
                      <th>Avg. days</th>
                    </tr>
                  </thead>
                  <tbody>
                    {activeWards.map((ward) => (
                      <tr key={ward.id}>
                        <td>{ward.wardNumber ? `Ward ${ward.wardNumber}` : ward.wardName}</td>
                        <td>{ward.area || "—"}</td>
                        <td>{ward.zoneNumber ? `Zone ${ward.zoneNumber}` : "—"}</td>
                        <td>{ward.total}</td>
                        <td>{ward.resolved}</td>
                        <td>{ward.overdue}</td>
                        <td>{ward.averageResolutionDays}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="admin-card privacy-card">
            <h2>Privacy</h2>
            <p className="admin-note">
              This dashboard publishes counts and averages only. Citizen names, phone
              numbers, email addresses, exact home addresses and the text or photos of
              individual complaints are never shown here.
            </p>
          </section>
        </main>
      </div>
    </div>
  );
}
