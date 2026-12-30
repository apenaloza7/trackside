import { useState } from "react";
import { ChevronRight } from "lucide-react";
import type { Activity, DailyVolume, DashboardData } from "../api/client";
import { ActivityDetailDrawer } from "../components/ActivityDetailDrawer";
import {
  formatDuration,
  formatMiles,
  formatPace,
  formatShortDate,
  formatSleepHours,
  formatWeekday,
} from "../utils/format";

interface DashboardProps {
  data: DashboardData | null;
  loading: boolean;
  syncing: boolean;
  syncMessage: string | null;
  onSync: () => void;
}

function ReadinessDial({ score }: { score: number | null }) {
  const radius = 50;
  const circumference = 2 * Math.PI * radius;
  const pct = score != null ? Math.max(0, Math.min(100, score)) : 0;
  const strokeDashoffset = circumference * (1 - pct / 100);
  const strokeColor =
    score == null
      ? "var(--line-strong)"
      : score >= 70
        ? "var(--pine)"
        : score >= 45
          ? "var(--warn)"
          : "var(--signal)";

  return (
    <div className="dial-wrap" aria-label={`Training readiness ${score ?? "unavailable"}`}>
      <svg width="124" height="124" viewBox="0 0 124 124">
        <circle
          cx="62"
          cy="62"
          r={radius}
          fill="none"
          stroke="var(--dial-track)"
          strokeWidth="10"
        />
        <circle
          cx="62"
          cy="62"
          r={radius}
          fill="none"
          stroke={strokeColor}
          strokeWidth="10"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={strokeDashoffset}
          transform="rotate(-90 62 62)"
        />
      </svg>
      <div className="dial-center">
        <span className="dial-score">{score ?? "—"}</span>
        <span className="dial-unit">Readiness</span>
      </div>
    </div>
  );
}

function readinessHeadline(score: number | null): { title: string; subtitle: string } {
  if (score == null) {
    return {
      title: "No health data yet",
      subtitle: "Run a sync to pull readiness, sleep, and HRV from Garmin.",
    };
  }
  if (score >= 75) {
    return {
      title: "Ready for quality work",
      subtitle: "Recovery markers support threshold or interval training.",
    };
  }
  if (score >= 50) {
    return {
      title: "Steady aerobic day",
      subtitle: "Keep effort controlled and watch heart rate drift.",
    };
  }
  return {
    title: "Prioritize recovery",
    subtitle: "Keep mileage light or take an easy mobility day.",
  };
}

function HybridLoadChart({ days }: { days: DailyVolume[] }) {
  const width = 350;
  const chartTop = 24;
  const chartBottom = 114;
  const chartHeight = chartBottom - chartTop;
  const colWidth = width / Math.max(1, days.length);

  const maxMiles = Math.max(
    1,
    ...days.map((d) => d.distance_m / 1609.344)
  );

  const points = days
    .map((day, idx) => {
      const score = day.readiness_score;
      if (score == null) return null;
      const x = idx * colWidth + colWidth / 2;
      const clamped = Math.max(0, Math.min(100, score));
      const y = chartBottom - (clamped / 100) * chartHeight;
      return { x, y, score, date: day.date };
    })
    .filter((p): p is { x: number; y: number; score: number; date: string } => p !== null);

  const polylinePoints = points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");

  return (
    <div className="trend-panel">
      <div className="hybrid-legend">
        <span className="legend-item">
          <span className="legend-bar-swatch" />
          Miles
        </span>
        <span className="legend-item">
          <span className="legend-line-swatch" />
          Readiness
        </span>
      </div>

      <svg
        viewBox={`0 0 ${width} 156`}
        width="100%"
        role="img"
        aria-label="Last 7 days miles ran compared with daily training readiness"
      >
        {/* Subtle reference rules for readiness 50 and 100 */}
        <line
          x1="8"
          y1={chartTop}
          x2={width - 8}
          y2={chartTop}
          stroke="var(--chart-grid)"
          strokeWidth="1"
          strokeDasharray="3 3"
        />
        <line
          x1="8"
          y1={chartTop + chartHeight / 2}
          x2={width - 8}
          y2={chartTop + chartHeight / 2}
          stroke="var(--chart-grid)"
          strokeWidth="1"
          strokeDasharray="3 3"
        />
        <line
          x1="8"
          y1={chartBottom}
          x2={width - 8}
          y2={chartBottom}
          stroke="var(--line)"
          strokeWidth="1"
        />

        {/* Daily distance bars */}
        {days.map((day, idx) => {
          const cx = idx * colWidth + colWidth / 2;
          const miles = day.distance_m / 1609.344;
          const hasActivity = day.activity_count > 0 && miles > 0;
          const barW = 24;
          const barH = hasActivity
            ? Math.max(8, (miles / maxMiles) * (chartHeight - 6))
            : 3;
          const barY = chartBottom - barH;

          return (
            <g key={day.date}>
              <rect
                x={cx - barW / 2}
                y={barY}
                width={barW}
                height={barH}
                rx={hasActivity ? 4 : 1.5}
                fill={hasActivity ? "var(--pine-bar-fill)" : "var(--line)"}
                stroke={hasActivity ? "var(--pine)" : "none"}
                strokeWidth={hasActivity ? 1.25 : 0}
              >
                <title>
                  {day.date}: {hasActivity ? `${miles.toFixed(1)} mi` : "Rest day"}
                  {day.readiness_score != null ? ` | Readiness ${day.readiness_score}` : ""}
                </title>
              </rect>

              {/* Weekday label */}
              <text
                x={cx}
                y={131}
                textAnchor="middle"
                fill="var(--muted)"
                fontSize="10.5"
                fontFamily="Space Grotesk, sans-serif"
                fontWeight="500"
              >
                {formatWeekday(day.date)}
              </text>

              {/* Daily miles label cleanly below weekday */}
              <text
                x={cx}
                y={147}
                textAnchor="middle"
                fill={hasActivity ? "var(--pine)" : "var(--chart-muted)"}
                fontSize="10"
                fontFamily="IBM Plex Mono, monospace"
                fontWeight={hasActivity ? "600" : "400"}
              >
                {hasActivity ? miles.toFixed(1) : "—"}
              </text>
            </g>
          );
        })}

        {/* Readiness trend line */}
        {points.length >= 2 && (
          <polyline
            fill="none"
            stroke="var(--signal)"
            strokeWidth="2.25"
            strokeLinecap="round"
            strokeLinejoin="round"
            points={polylinePoints}
          />
        )}

        {/* Readiness markers + crisp numeric scores */}
        {points.map((p) => (
          <g key={`rd-${p.date}`}>
            <circle
              cx={p.x}
              cy={p.y}
              r="4"
              fill="var(--surface)"
              stroke="var(--signal)"
              strokeWidth="2.25"
            >
              <title>
                {p.date}: Readiness {p.score}
              </title>
            </circle>
            <text
              x={p.x}
              y={Math.max(12, p.y - 9)}
              textAnchor="middle"
              fill="var(--signal)"
              fontSize="10"
              fontFamily="IBM Plex Mono, monospace"
              fontWeight="600"
            >
              {p.score}
            </text>
          </g>
        ))}
      </svg>
    </div>
  );
}

export function Dashboard({
  data,
  loading,
  syncing,
  syncMessage,
  onSync,
}: DashboardProps) {
  const [selectedActivity, setSelectedActivity] = useState<Activity | null>(null);

  if (loading && !data) {
    return (
      <div className="empty-state">
        <h3>Loading telemetry</h3>
        <p>Reading local SQLite cache from the Raspberry Pi.</p>
      </div>
    );
  }

  const health = data?.latest_health ?? null;
  const hero = readinessHeadline(health?.readiness_score ?? null);
  const dailyVolume = data?.daily_volume ?? [];
  const activities = data?.activities ?? [];

  return (
    <div>
      {syncMessage && <div className="notice-banner pine">{syncMessage}</div>}

      {data && !data.has_garmin_tokens && (
        <div className="notice-banner signal">
          Garmin tokens were not found in <code>~/.garminconnect</code>. Run{" "}
          <code>garmin-mcp-auth</code> once to link your account.
        </div>
      )}

      {/* Hero Centerpiece: Precision Readiness Instrument */}
      <section className="hero-instrument">
        <ReadinessDial score={health?.readiness_score ?? null} />
        <div className="hero-copy">
          <h1>{hero.title}</h1>
          <p className="hero-sub">{hero.subtitle}</p>
          <div className="metric-strip">
            <div className="metric-cell">
              <span className="metric-label">Sleep</span>
              <span className="metric-value">
                {formatSleepHours(health?.sleep_seconds)}
              </span>
            </div>
            <div className="metric-cell">
              <span className="metric-label">HRV</span>
              <span className="metric-value">
                {health?.hrv != null ? `${Math.round(health.hrv)} ms` : "—"}
              </span>
            </div>
            <div className="metric-cell">
              <span className="metric-label">Battery</span>
              <span className="metric-value">
                {health?.body_battery != null ? `${health.body_battery}` : "—"}
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* 7-day Hybrid Readiness vs Miles Chart */}
      <section className="section-block">
        <div className="section-header">
          <h2>Last 7 days</h2>
          <span className="section-meta num">
            {formatMiles(data?.weekly_summary.distance_m)} across{" "}
            {data?.weekly_summary.activity_count ?? 0} sessions
          </span>
        </div>

        <HybridLoadChart days={dailyVolume} />
      </section>

      {/* Recent Activities List */}
      <section className="section-block">
        <div className="section-header">
          <h2>Recent sessions</h2>
          <span className="section-meta">
            Auto-sync 2 PM and 10 PM
          </span>
        </div>

        {activities.length === 0 ? (
          <div className="empty-state">
            <h3>No synced sessions yet</h3>
            <p>
              Tap Sync now to fetch your last 14 days of activities and 7 days of
              recovery metrics into SQLite.
            </p>
            <button
              type="button"
              className="btn-primary"
              disabled={syncing}
              onClick={onSync}
            >
              {syncing ? "Syncing Garmin data" : "Sync now"}
            </button>
          </div>
        ) : (
          <div className="activity-list">
            {activities.map((act) => {
              const pace = formatPace(act.distance_m, act.duration_s);
              return (
                <button
                  type="button"
                  className="activity-row activity-row-btn"
                  key={act.activity_id}
                  onClick={() => setSelectedActivity(act)}
                  aria-haspopup="dialog"
                >
                  <div className="activity-main">
                    <div className="activity-name">{act.name}</div>
                    <div className="activity-date">
                      {formatShortDate(act.date)}
                      {act.avg_hr ? `  ${act.avg_hr} bpm` : ""}
                    </div>
                  </div>
                  <div className="activity-stats">
                    <div>
                      <div className="activity-primary">
                        {act.distance_m > 0
                          ? formatMiles(act.distance_m)
                          : formatDuration(act.duration_s)}
                      </div>
                      <div className="activity-secondary">
                        {pace ?? formatDuration(act.duration_s)}
                      </div>
                    </div>
                    <ChevronRight
                      size={16}
                      className="activity-chevron"
                      aria-hidden="true"
                    />
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>

      <ActivityDetailDrawer
        activity={selectedActivity}
        onClose={() => setSelectedActivity(null)}
      />
    </div>
  );
}
