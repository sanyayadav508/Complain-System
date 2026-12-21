import { useCallback, useEffect, useMemo, useState } from "react";
import { MapContainer, TileLayer, Marker, Popup, Circle, CircleMarker } from "react-leaflet";
import "leaflet/dist/leaflet.css";
import L from "leaflet";
import markerIcon2x from "leaflet/dist/images/marker-icon-2x.png";
import markerIcon from "leaflet/dist/images/marker-icon.png";
import markerShadow from "leaflet/dist/images/marker-shadow.png";
import { Link } from "react-router-dom";
import LanguageSwitcher from "../components/LanguageSwitcher";
import SlaBadge from "../components/SlaBadge";
import StatusBadge from "../components/StatusBadge";
import { useLanguage } from "../context/LanguageContext";
import { useService } from "../hooks/useService";
import { COMPLAINT_CATEGORIES, STATUS_LIST } from "../shared/constants";
import { call } from "../utils/api";
import { complaintCategoryName, complaintTypeLabel } from "../utils/complaint";

delete L.Icon.Default.prototype._getIconUrl;

// Bundle the marker images with the app instead of fetching them from a CDN,
// so the map still works when the device is offline.
L.Icon.Default.mergeOptions({
  iconRetinaUrl: markerIcon2x,
  iconUrl: markerIcon,
  shadowUrl: markerShadow,
});

const BHOPAL_CENTER = [23.2599, 77.4126];
const HEAT_REFRESH_MS = 30_000;

const HEAT_LEVELS = [
  { id: "low", color: "#16a34a", label: "Low" },
  { id: "medium", color: "#f59e0b", label: "Medium" },
  { id: "high", color: "#dc2626", label: "High" },
];

const OFFICER_COLORS = ["#2563eb", "#7c3aed", "#0d9488", "#b98a2e", "#dc2626", "#475569"];

/**
 * Green / yellow / red ward levels. Thresholds scale with the busiest ward so
 * the map stays readable as the complaint volume grows, and a ward with no
 * complaints is always green.
 */
const levelFor = (total, max) => {
  if (!total) return HEAT_LEVELS[0];
  const ratio = max > 0 ? total / max : 0;
  if (ratio > 0.66) return HEAT_LEVELS[2];
  if (ratio > 0.33) return HEAT_LEVELS[1];
  return HEAT_LEVELS[0];
};

const wardRadius = (total) => 380 + Math.min(Number(total) || 0, 25) * 28;

export default function MapPage() {
  const [mode, setMode] = useState("heat");
  const [filters, setFilters] = useState({
    search: "",
    status: "",
    wardId: "",
    zoneNumber: "",
    complaintCategory: "",
    from: "",
    to: "",
  });
  const [showOfficerAreas, setShowOfficerAreas] = useState(true);
  const { t } = useLanguage();

  const loadHeat = useCallback(() => call("wardHeatmap"), []);
  const { data: heatData, loading: heatLoading, error: heatError, refresh: refreshHeat } =
    useService(loadHeat, { live: false });

  const loadWards = useCallback(() => call("listWards"), []);
  const { data: wardsData } = useService(loadWards, { live: false });
  const wards = wardsData?.items || [];

  const load = useCallback(
    () =>
      call("listComplaints", {
        limit: 200,
        search: filters.search,
        status: filters.status,
        wardId: filters.wardId,
        zoneNumber: filters.zoneNumber,
        complaintCategory: filters.complaintCategory,
        from: filters.from,
        to: filters.to,
      }),
    [filters]
  );
  const { data, loading, error } = useService(load, { live: false });

  const complaints = useMemo(
    () =>
      (data?.items || []).filter(
        (complaint) => Array.isArray(complaint.position) && complaint.position.length === 2
      ),
    [data]
  );

  const wardRows = useMemo(
    () =>
      (heatData?.items || []).filter(
        (ward) =>
          Array.isArray(ward.center) &&
          ward.center.length === 2 &&
          Number.isFinite(Number(ward.center[0])) &&
          Number.isFinite(Number(ward.center[1])) &&
          (!filters.zoneNumber || Number(ward.zoneNumber) === Number(filters.zoneNumber))
      ),
    [heatData, filters.zoneNumber]
  );

  const zones = useMemo(
    () =>
      [...new Set(wards.map((ward) => ward.zoneNumber).filter((zone) => zone !== null))].sort(
        (left, right) => left - right
      ),
    [wards]
  );

  const maxTotal = useMemo(
    () => wardRows.reduce((highest, ward) => Math.max(highest, Number(ward.total) || 0), 0),
    [wardRows]
  );

  const totalComplaints = useMemo(
    () => wardRows.reduce((sum, ward) => sum + (Number(ward.total) || 0), 0),
    [wardRows]
  );

  // Zone boundaries are approximated from the centres of the zone's wards. The
  // dataset has no polygon geometry, so a dashed circle marks the service area.
  const zoneBoundaries = useMemo(() => {
    const groups = new Map();

    for (const ward of wards) {
      const [lat, lng] = ward.center || [];
      if (!Number.isFinite(Number(lat)) || !Number.isFinite(Number(lng))) continue;
      const key = ward.zoneNumber ?? ward.zone ?? "Unzoned";
      if (!groups.has(key)) groups.set(key, { key, label: ward.zone || `Zone ${key}`, points: [] });
      groups.get(key).points.push([Number(lat), Number(lng)]);
    }

    return [...groups.values()].map((group) => {
      const center = [
        group.points.reduce((sum, point) => sum + point[0], 0) / group.points.length,
        group.points.reduce((sum, point) => sum + point[1], 0) / group.points.length,
      ];
      const spread = group.points.reduce(
        (largest, point) =>
          Math.max(
            largest,
            Math.hypot(point[0] - center[0], point[1] - center[1]) * 111_000
          ),
        0
      );
      return { ...group, center, radius: spread + 2_200 };
    });
  }, [wards]);

  // Group nearby complaints into simple grid clusters (no extra dependency).
  const clusters = useMemo(() => {
    const groups = new Map();

    for (const complaint of complaints) {
      const key = `${complaint.position[0].toFixed(2)}:${complaint.position[1].toFixed(2)}`;
      if (!groups.has(key)) groups.set(key, { key, items: [] });
      groups.get(key).items.push(complaint);
    }

    return [...groups.values()].map((group) => ({
      ...group,
      center: [
        group.items.reduce((sum, item) => sum + item.position[0], 0) / group.items.length,
        group.items.reduce((sum, item) => sum + item.position[1], 0) / group.items.length,
      ],
    }));
  }, [complaints]);

  const officerColor = useMemo(() => {
    const map = new Map();
    wards.forEach((ward) => {
      if (!ward.assignedOfficerId) return;
      if (!map.has(ward.assignedOfficerId)) {
        map.set(ward.assignedOfficerId, OFFICER_COLORS[map.size % OFFICER_COLORS.length]);
      }
    });
    return map;
  }, [wards]);

  // Keep the ward heat levels fresh even when another tab or a background
  // process records a complaint.
  useEffect(() => {
    const timer = window.setInterval(() => refreshHeat(), HEAT_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [refreshHeat]);

  const update = (field, value) => setFilters((current) => ({ ...current, [field]: value }));

  const resetFilters = () =>
    setFilters({
      search: "",
      status: "",
      wardId: "",
      zoneNumber: "",
      complaintCategory: "",
      from: "",
      to: "",
    });

  const activeError = heatError || error;
  const activeLoading = heatLoading || loading;

  return (
    <div className="map-page">
      <div className="page-head">
        <div>
          <h1>{t("map.title")}</h1>
          <p className="page-intro">
            {activeLoading
              ? t("common.loading")
              : `${wardRows.length} wards · ${totalComplaints} complaints · ${complaints.length} mapped`}
          </p>
        </div>

        <div className="map-controls">
          <LanguageSwitcher compact />

          <div className="map-mode" role="group" aria-label={t("map.heatmap")}>
            <button
              type="button"
              className={mode === "heat" ? "map-mode-active" : ""}
              onClick={() => setMode("heat")}
            >
              {t("map.heatmap")}
            </button>
            <button
              type="button"
              className={mode === "markers" ? "map-mode-active" : ""}
              onClick={() => setMode("markers")}
            >
              {t("map.markers")}
            </button>
          </div>
        </div>
      </div>

      <div className="map-toolbar admin-toolbar">
        <input
          type="search"
          placeholder="Search id, address, ward…"
          value={filters.search}
          onChange={(event) => update("search", event.target.value)}
          aria-label="Search mapped complaints"
        />

        <select
          value={filters.wardId}
          onChange={(event) => update("wardId", event.target.value)}
          aria-label="Ward"
        >
          <option value="">All wards</option>
          {wards.map((ward) => (
            <option key={ward.id} value={ward.id}>
              {ward.wardNumber ? `Ward ${ward.wardNumber} · ` : ""}
              {ward.name}
            </option>
          ))}
        </select>

        <select
          value={filters.zoneNumber}
          onChange={(event) => update("zoneNumber", event.target.value)}
          aria-label="Zone"
        >
          <option value="">All zones</option>
          {zones.map((zone) => (
            <option key={zone} value={zone}>Zone {zone}</option>
          ))}
        </select>

        <select
          value={filters.complaintCategory}
          onChange={(event) => update("complaintCategory", event.target.value)}
          aria-label="Category"
        >
          <option value="">All categories</option>
          {COMPLAINT_CATEGORIES.map((category) => (
            <option key={category.id} value={category.id}>{category.label}</option>
          ))}
        </select>

        <select
          value={filters.status}
          onChange={(event) => update("status", event.target.value)}
          aria-label={t("common.status")}
        >
          <option value="">{t("common.allStatuses")}</option>
          {STATUS_LIST.map((option) => (
            <option key={option} value={option}>{option}</option>
          ))}
        </select>

        <label className="admin-field">
          From
          <input
            type="date"
            value={filters.from}
            max={filters.to || undefined}
            onChange={(event) => update("from", event.target.value)}
          />
        </label>

        <label className="admin-field">
          To
          <input
            type="date"
            value={filters.to}
            min={filters.from || undefined}
            onChange={(event) => update("to", event.target.value)}
          />
        </label>

        <label className="admin-toggle">
          <input
            type="checkbox"
            checked={showOfficerAreas}
            onChange={(event) => setShowOfficerAreas(event.target.checked)}
          />
          Officer areas
        </label>

        <button type="button" className="small-button" onClick={resetFilters}>
          Reset
        </button>
      </div>

      {activeError && <p className="form-message" role="alert">{activeError}</p>}

      <div className="heat-legend" aria-label={t("map.legend")}>
        <b>{t("map.legend")}:</b>
        {HEAT_LEVELS.map((level) => (
          <span key={level.id}>
            <i style={{ background: level.color }} aria-hidden="true" />
            {level.label}
          </span>
        ))}
        <small>
          {wardRows.length} wards · {totalComplaints} complaints · dashed rings show zone areas
          {heatData?.updatedAt
            ? ` · updated ${new Date(heatData.updatedAt).toLocaleTimeString()}`
            : ""}
        </small>
      </div>

      <MapContainer
        center={BHOPAL_CENTER}
        zoom={12}
        style={{ height: "600px", width: "100%", borderRadius: "12px" }}
      >
        <TileLayer
          attribution="&copy; OpenStreetMap contributors"
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        />

        {/* Zone service areas (approximate polygons as dashed rings). */}
        {zoneBoundaries.map((zone) => (
          <Circle
            key={`zone-${zone.key}`}
            center={zone.center}
            radius={zone.radius}
            pathOptions={{
              color: "#64748b",
              dashArray: "6 8",
              fill: false,
              weight: 1,
            }}
          >
            <Popup>
              <h3>{zone.label}</h3>
              <p>{zone.points.length} wards in this zone</p>
            </Popup>
          </Circle>
        ))}

        {mode === "heat" &&
          wardRows.map((ward) => {
            const level = levelFor(Number(ward.total) || 0, maxTotal);

            return (
              <Circle
                key={ward.id}
                center={[Number(ward.center[0]), Number(ward.center[1])]}
                radius={wardRadius(ward.total)}
                pathOptions={{
                  color: level.color,
                  fillColor: level.color,
                  fillOpacity: 0.34,
                  weight: 1,
                }}
              >
                <Popup>
                  <h3>
                    {ward.wardNumber ? `Ward ${ward.wardNumber}` : ward.wardName}
                    {ward.wardNumber ? ` · ${ward.wardName}` : ""}
                  </h3>
                  <p>{ward.area || "—"}{ward.zoneNumber ? ` · Zone ${ward.zoneNumber}` : ""}</p>
                  <p>
                    <b>{ward.total}</b> complaint(s) · {ward.pending} pending · {ward.resolved} resolved
                  </p>
                  <p>{level.label} complaint level</p>
                </Popup>
              </Circle>
            );
          })}

        {mode === "markers" &&
          clusters.map((cluster) => {
            if (cluster.items.length === 1) {
              const item = cluster.items[0];
              return (
                <Marker key={cluster.key} position={item.position}>
                  <Popup>
                    <h3>{complaintTypeLabel(item)}</h3>
                    <p>{complaintCategoryName(item)}</p>
                    <p>{item.address}</p>
                    <p>{t("common.status")}: <StatusBadge status={item.status} /></p>
                    <p>{item.assignedOfficer ? `Officer: ${item.assignedOfficer}` : "Officer: not assigned"}</p>
                    <p><SlaBadge complaint={item} /></p>
                    <p>👍 {item.upvotes} · 💬 {item.commentCount}</p>
                    <p><Link to={`/complaint/${item.id}`}>{t("map.viewDetails")}</Link></p>
                  </Popup>
                </Marker>
              );
            }

            return (
              <CircleMarker
                key={cluster.key}
                center={cluster.center}
                radius={Math.min(26, 10 + cluster.items.length * 2)}
                pathOptions={{ color: "#214b3e", fillColor: "#214b3e", fillOpacity: 0.35 }}
              >
                <Popup>
                  <h3>{cluster.items.length} complaints here</h3>
                  <ul className="map-cluster-list">
                    {cluster.items.slice(0, 6).map((item) => (
                      <li key={item.id}>
                        <Link to={`/complaint/${item.id}`}>
                          #{String(item.id).slice(-6)} · {complaintTypeLabel(item)}
                        </Link>
                      </li>
                    ))}
                  </ul>
                  {cluster.items.length > 6 && (
                    <p>+{cluster.items.length - 6} more in this area</p>
                  )}
                </Popup>
              </CircleMarker>
            );
          })}

        {/* Assigned officer service areas by ward. */}
        {showOfficerAreas &&
          wards
            .filter(
              (ward) =>
                Array.isArray(ward.center) &&
                ward.center.length === 2 &&
                (!filters.zoneNumber || Number(ward.zoneNumber) === Number(filters.zoneNumber))
            )
            .map((ward) => (
              <Circle
                key={`officer-${ward.id}`}
                center={[Number(ward.center[0]), Number(ward.center[1])]}
                radius={760}
                pathOptions={{
                  color: ward.assignedOfficerId
                    ? officerColor.get(ward.assignedOfficerId)
                    : "#94a3b8",
                  fillOpacity: 0.04,
                  dashArray: "4 6",
                  weight: 1.5,
                }}
              >
                <Popup>
                  <h3>{ward.wardNumber ? `Ward ${ward.wardNumber}` : ward.name}</h3>
                  <p>{ward.area || "—"}{ward.zone ? ` · ${ward.zone}` : ""}</p>
                  <p>
                    <b>Officer:</b>{" "}
                    {ward.assignedOfficer
                      ? `${ward.assignedOfficer}${ward.assignedOfficerCode ? ` (${ward.assignedOfficerCode})` : ""}`
                      : "Not assigned"}
                  </p>
                  <p><b>Load:</b> {ward.complaints} complaints · {ward.pending} pending</p>
                </Popup>
              </Circle>
            ))}
      </MapContainer>
    </div>
  );
}
