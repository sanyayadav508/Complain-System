const COLORS = [
  "#214b3e",
  "#b98a2e",
  "#2563eb",
  "#dc2626",
  "#7c3aed",
  "#0d9488",
  "#f59e0b",
  "#64748b",
];

/** Dependency-free donut/pie chart used by the dashboards. */
export default function PieChart({ data = [], emptyLabel = "No data yet", size = 180 }) {
  const rows = data.filter((row) => Number(row.value) > 0);
  const total = rows.reduce((sum, row) => sum + Number(row.value || 0), 0);

  if (!total) return <p className="empty-state">{emptyLabel}</p>;

  const radius = 40;
  const circumference = 2 * Math.PI * radius;
  let offset = 0;

  return (
    <div className="pie-chart">
      <svg viewBox="0 0 100 100" width={size} height={size} role="img" aria-label="Distribution">
        <circle cx="50" cy="50" r={radius} fill="none" stroke="#e2e8e4" strokeWidth="16" />
        {rows.map((row, index) => {
          const share = Number(row.value) / total;
          const length = share * circumference;
          const segment = (
            <circle
              key={row.label}
              cx="50"
              cy="50"
              r={radius}
              fill="none"
              stroke={COLORS[index % COLORS.length]}
              strokeWidth="16"
              strokeDasharray={`${length} ${circumference - length}`}
              strokeDashoffset={-offset}
              transform="rotate(-90 50 50)"
            />
          );
          offset += length;
          return segment;
        })}
        <text x="50" y="48" textAnchor="middle" className="pie-total">{total}</text>
        <text x="50" y="58" textAnchor="middle" className="pie-sub">total</text>
      </svg>

      <ul className="pie-legend">
        {rows.map((row, index) => (
          <li key={row.label}>
            <i style={{ background: COLORS[index % COLORS.length] }} aria-hidden="true" />
            <span>{row.label}</span>
            <b>{row.value}</b>
          </li>
        ))}
      </ul>
    </div>
  );
}
