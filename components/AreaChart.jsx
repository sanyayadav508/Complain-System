/**
 * Filled area chart with an optional secondary series. Used for monthly
 * volume on the analytics and public transparency dashboards.
 */
export default function AreaChart({
  data = [],
  secondary = null,
  emptyLabel = "No data yet",
  accent = "#214b3e",
  secondaryColor = "#b98a2e",
}) {
  if (!data.length) return <p className="empty-state">{emptyLabel}</p>;

  const width = 100;
  const height = 42;
  const values = data.map((row) => Number(row.value) || 0);
  const secondaryValues = secondary ? secondary.map((row) => Number(row.value) || 0) : [];
  const maximum = Math.max(1, ...values, ...secondaryValues);

  const point = (value, index) => {
    const x = data.length === 1 ? width / 2 : (index / (data.length - 1)) * width;
    const y = height - (value / maximum) * (height - 4) - 2;
    return [Number(x.toFixed(2)), Number(y.toFixed(2))];
  };

  const line = (rows) =>
    rows.map((row, index) => point(Number(row.value) || 0, index).join(",")).join(" ");

  const primaryArea = `${line(data)} ${width},${height} 0,${height}`;
  const secondaryArea = secondary ? `${line(secondary)} ${width},${height} 0,${height}` : "";

  return (
    <div className="area-chart">
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Monthly trend">
        <line x1="0" y1={height} x2={width} y2={height} className="trend-axis" />
        <polygon points={primaryArea} fill={accent} opacity="0.22" />
        <polyline
          points={line(data)}
          fill="none"
          stroke={accent}
          strokeWidth="1.1"
          strokeLinejoin="round"
        />
        {secondary && (
          <>
            <polygon points={secondaryArea} fill={secondaryColor} opacity="0.12" />
            <polyline
              points={line(secondary)}
              fill="none"
              stroke={secondaryColor}
              strokeWidth="0.9"
              strokeDasharray="2 1.5"
              strokeLinejoin="round"
            />
          </>
        )}
      </svg>

      <div className="trend-labels">
        {data.map((row, index) => (
          <span key={`${row.label}-${index}`}>{row.label}</span>
        ))}
      </div>

      <div className="trend-legend">
        <span><i style={{ background: accent }} /> Received</span>
        {secondary && <span><i style={{ background: secondaryColor }} /> Resolved</span>}
        <small>Peak: {maximum}</small>
      </div>
    </div>
  );
}
