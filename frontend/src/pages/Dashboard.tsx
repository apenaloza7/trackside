import { useState } from "react";
import { ChevronRight, X } from "lucide-react";
import type {
  Activity,
  DailyVolume,
  DashboardData,
  HealthBaselines,
} from "../api/client";
import { ActivityDetailDrawer } from "../components/ActivityDetailDrawer";
import {
  formatDuration,
  formatMiles,
  formatPace,
  formatShortDate,
  formatSignedDelta,
  formatSignedMinutes,
  formatSleepHours,
  formatWeekday,
} from "../utils/format";

interface DashboardProps {
  data: DashboardData | null;
  loading: boolean;
  syncing: boolean;
  syncBanner: { tone: "ok" | "danger"; text: string } | null;
  onDismissSyncBanner: () => void;
  onSync: () => void;
}

function windowTag(sampleDays: number | null | undefined): string {
  if (!sampleDays || sampleDays <= 0) return "";
  return sampleDays >= 10 ? "14d" : `${sampleDays}d`;
}

function readinessHeadline(score: number | null): {
  title: string;
  subtitle: string;
  tone: "ok" | "warn" | "low" | "neutral";
  fallbackPill: string;
} {
  if (score == null) {
    return {
      title: "No health data yet",
      subtitle: "Sync Garmin to pull readiness, sleep, and HRV.",
      tone: "neutral",
      fallbackPill: "Waiting for sync",
    };
  }
  if (score >= 75) {
    return {
      title: "Ready for quality work",
      subtitle: "Recovery supports threshold or interval sessions.",
      tone: "ok",
      fallbackPill: "Optimal",
    };
  }
  if (score >= 50) {
    return {
      title: "Steady aerobic day",
      subtitle: "Keep effort controlled and watch heart rate drift.",
      tone: "warn",
      fallbackPill: "Steady",
    };
  }
  return {
    title: "Prioritize recovery",
    subtitle: "Keep mileage light or take an easy mobility day.",
    tone: "low",
    fallbackPill: "Recovery focus",
  };
}

function ReadinessHero({
  score,
  sleepSeconds,
  hrv,
  hrvStatus,
  bodyBattery,
  baselines,
}: {
  score: number | null;
  sleepSeconds: number | null | undefined;
  hrv: number | null | undefined;
  hrvStatus: string | null | undefined;
  bodyBattery: number | null | undefined;
  baselines: HealthBaselines | null | undefined;
}) {
  const hero = readinessHeadline(score);
  const pct = score != null ? Math.max(0, Math.min(100, score)) : 0;

  const rdBase = baselines?.readiness ?? null;
  const baselineWin =
    windowTag(rdBase?.sample_days) ||
    windowTag(baselines?.sleep_seconds?.sample_days) ||
    windowTag(baselines?.hrv?.sample_days);

  let pillText = hero.fallbackPill;
  let pillClass =
    hero.tone === "low" ? "danger" : hero.tone === "neutral" ? "" : hero.tone;

  if (rdBase) {
    if (Math.abs(rdBase.delta_pct) <= 2) {
      pillText = `On ${baselineWin} baseline`;
    } else {
      const sign = rdBase.delta_pct > 0 ? "+" : "−";
      pillText = `${sign}${Math.abs(rdBase.delta_pct)}% vs ${baselineWin}`;
      pillClass =
        rdBase.delta_pct >= 0
          ? "ok"
          : score != null && score < 50
            ? "danger"
            : "warn";
    }
  }

  const sleepBase = baselines?.sleep_seconds ?? null;
  const sleepDeltaStr = sleepBase ? formatSignedMinutes(sleepBase.delta_minutes) : null;

  const hrvBase = baselines?.hrv ?? null;
  const hrvDeltaStr = hrvBase ? formatSignedDelta(hrvBase.delta, "ms") : null;

  const batBase = baselines?.body_battery ?? null;
  const batDeltaStr = batBase ? formatSignedDelta(batBase.delta) : null;

  const rangeLow = rdBase ? Math.max(0, Math.min(98, rdBase.range_low)) : null;
  const rangeHigh = rdBase ? Math.max(0, Math.min(100, rdBase.range_high)) : null;
  const hasRangeBand = rangeLow != null && rangeHigh != null && rangeHigh > rangeLow;

  return (
    <section
      className="hero-instrument"
      aria-label={`Training readiness ${score ?? "unavailable"}`}
    >
      <div className="hero-top-row">
        <div className="hero-copy">
          <span className={`pill num ${pillClass}`.trim()}>{pillText}</span>
          <h1>{hero.title}</h1>
          <p className="hero-sub">{hero.subtitle}</p>
        </div>
        <div className="hero-score-col">
          <span className="hero-score-val num">{score ?? "—"}</span>
          <span className="hero-score-unit">Readiness</span>
        </div>
      </div>

      <div className="readiness-rail-block">
        <div
          className="readiness-rail-track"
          role="progressbar"
          aria-valuenow={score ?? 0}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label="Training readiness score"
        >
          {hasRangeBand && (
            <div
              className="readiness-rail-baseline"
              style={{
                left: `${rangeLow}%`,
                width: `${Math.max(4, rangeHigh - rangeLow)}%`,
              }}
              title={`${baselineWin} range: ${rangeLow}–${rangeHigh}`}
            />
          )}
          <div
            className={`readiness-rail-fill ${hero.tone}`}
            style={{ width: `${pct}%` }}
          />
        </div>

        {(hasRangeBand || baselineWin) && (
          <div className="readiness-rail-caption num">
            <span>
              {hasRangeBand ? `${baselineWin} range ${rangeLow}–${rangeHigh}` : ""}
            </span>
            <span>{baselineWin ? `Deltas vs ${baselineWin} avg` : ""}</span>
          </div>
        )}
      </div>

      <div className="metric-strip">
        <div className="metric-cell">
          <span className="metric-label">Sleep</span>
          <span className="metric-value num">{formatSleepHours(sleepSeconds)}</span>
          {sleepDeltaStr && (
            <span
              className={`metric-delta num ${
                sleepBase && sleepBase.delta_minutes <= -15
                  ? "down"
                  : sleepBase && sleepBase.delta_minutes < 3
                    ? "neutral"
                    : ""
              }`}
            >
              {sleepDeltaStr === "On baseline" ? "On avg" : sleepDeltaStr}
            </span>
          )}
        </div>

        <div className="metric-cell">
          <span className="metric-label">HRV</span>
          <span className="metric-value num">
            {hrv != null ? `${Math.round(hrv)} ms` : "—"}
          </span>
          {hrvDeltaStr ? (
            <span
              className={`metric-delta num ${
                hrvBase && hrvBase.delta <= -3
                  ? "down"
                  : hrvBase && hrvBase.delta <= 0
                    ? "neutral"
                    : ""
              }`}
            >
              {hrvDeltaStr === "On baseline" ? "On avg" : hrvDeltaStr}
            </span>
          ) : (
            hrvStatus && <span className="metric-delta neutral">{hrvStatus}</span>
          )}
        </div>

        <div className="metric-cell">
          <span className="metric-label">Battery</span>
          <span className="metric-value num">
            {bodyBattery != null ? `${bodyBattery}` : "—"}
          </span>
          {batDeltaStr && (
            <span
              className={`metric-delta num ${
                batBase && batBase.delta <= -6
                  ? "down"
                  : batBase && batBase.delta <= 0
                    ? "neutral"
                    : ""
              }`}
            >
              {batDeltaStr === "On baseline" ? "On avg" : batDeltaStr}
            </span>
          )}
        </div>
      </div>
    </section>
  );
}

function HybridLoadChart({ days }: { days: DailyVolume[] }) {
  if (days.length === 0) {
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
        <p className="trend-empty-copy">
          Sync Garmin to chart 7-day mileage and readiness trends.
        </p>
      </div>
    );
  }

  const width = 360;
  const chartTop = 28;
  const chartBottom = 116;
  const chartHeight = chartBottom - chartTop;
  const colWidth = width / Math.max(1, days.length);

  const maxMiles = Math.max(1, ...days.map((d) => d.distance_m / 1609.344));

  const points = days
    .map((day, idx) => {
      const score = day.readiness_score;
      if (score == null) return null;
      const x = idx * colWidth + colWidth / 2;
      const clamped = Math.max(0, Math.min(100, score));
      const y = chartBottom - (clamped / 100) * chartHeight;
      return { x, y, score, date: day.date, isLast: idx === days.length - 1 };
    })
    .filter(
      (p): p is { x: number; y: number; score: number; date: string; isLast: boolean } =>
        p !== null
    );

  const polylinePoints = points
    .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
    .join(" ");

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
        viewBox={`0 0 ${width} 160`}
        width="100%"
        role="img"
        aria-label="Last 7 days miles ran compared with daily training readiness"
      >
        <line
          x1="8"
          y1={chartTop}
          x2={width - 8}
          y2={chartTop}
          stroke="var(--chart-grid)"
          strokeWidth="1"
          strokeDasharray="4 4"
        />
        <line
          x1="8"
          y1={chartTop + chartHeight / 2}
          x2={width - 8}
          y2={chartTop + chartHeight / 2}
          stroke="var(--chart-grid)"
          strokeWidth="1"
          strokeDasharray="4 4"
        />
        <line
          x1="8"
          y1={chartBottom}
          x2={width - 8}
          y2={chartBottom}
          stroke="var(--border-subtle)"
          strokeWidth="1"
        />

        {days.map((day, idx) => {
          const cx = idx * colWidth + colWidth / 2;
          const miles = day.distance_m / 1609.344;
          const hasActivity = day.activity_count > 0 && miles > 0;
          const isToday = idx === days.length - 1;
          const barW = 24;
          const barH = hasActivity
            ? Math.max(8, (miles / maxMiles) * (chartHeight - 8))
            : 2;
          const barY = chartBottom - barH;

          return (
            <g key={day.date}>
              <rect
                x={cx - barW / 2}
                y={barY}
                width={barW}
                height={barH}
                rx={hasActivity ? 4 : 1}
                fill={
                  !hasActivity
                    ? "var(--border-subtle)"
                    : isToday
                      ? "var(--chart-bar-today)"
                      : "var(--chart-bar)"
                }
              >
                <title>
                  {day.date}: {hasActivity ? `${miles.toFixed(1)} mi` : "Rest day"}
                  {day.readiness_score != null
                    ? ` | Readiness ${day.readiness_score}`
                    : ""}
                </title>
              </rect>

              <text
                x={cx}
                y={134}
                textAnchor="middle"
                fill={isToday ? "var(--ink-primary)" : "var(--ink-secondary)"}
                fontSize="12"
                fontFamily="var(--font-sans)"
                fontWeight={isToday ? "700" : "500"}
              >
                {formatWeekday(day.date)}
              </text>

              <text
                x={cx}
                y={150}
                textAnchor="middle"
                fill={hasActivity ? "var(--ink-secondary)" : "var(--ink-tertiary)"}
                fontSize="11"
                fontFamily="var(--font-sans)"
                fontWeight={hasActivity ? "600" : "400"}
                style={{ fontVariantNumeric: "tabular-nums" }}
              >
                {hasActivity ? miles.toFixed(1) : "—"}
              </text>
            </g>
          );
        })}

        {points.length >= 2 && (
          <polyline
            fill="none"
            stroke="var(--telemetry)"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            points={polylinePoints}
          />
        )}

        {points.map((p) => (
          <g key={`rd-${p.date}`}>
            <circle
              cx={p.x}
              cy={p.y}
              r={p.isLast ? "4.5" : "3.5"}
              fill={p.isLast ? "var(--telemetry)" : "var(--bg-surface)"}
              stroke={p.isLast ? "var(--bg-surface)" : "var(--telemetry)"}
              strokeWidth="2"
            >
              <title>
                {p.date}: Readiness {p.score}
              </title>
            </circle>
            <text
              x={p.x}
              y={Math.max(14, p.y - 10)}
              textAnchor="middle"
              fill="var(--telemetry)"
              fontSize="11"
              fontFamily="var(--font-sans)"
              fontWeight="700"
              style={{ fontVariantNumeric: "tabular-nums" }}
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
  syncBanner,
  onDismissSyncBanner,
  onSync,
}: DashboardProps) {
  const [selectedActivity, setSelectedActivity] = useState<Activity | null>(null);

  if (loading && !data) {
    return (
      <div className="empty-state">
        <h3>Loading telemetry</h3>
        <p>Reading local SQLite cache.</p>
      </div>
    );
  }

  const health = data?.latest_health ?? null;
  const baselines = data?.health_baselines ?? null;
  const dailyVolume = data?.daily_volume ?? [];
  const activities = data?.activities ?? [];

  return (
    <div>
      {syncBanner && (
        <div className={`notice-banner ${syncBanner.tone}`} role="status">
          <span>{syncBanner.text}</span>
          <button
            type="button"
            className="btn-icon btn-icon-ghost"
            onClick={onDismissSyncBanner}
            aria-label="Dismiss notification"
          >
            <X size={14} strokeWidth={1.75} />
          </button>
        </div>
      )}

      {data && !data.has_garmin_tokens && (
        <div className="notice-banner danger">
          <span>
            Garmin tokens were not found in <code>~/.garminconnect</code>. Run{" "}
            <code>garmin-mcp-auth</code> once to link your account.
          </span>
        </div>
      )}

      <ReadinessHero
        score={health?.readiness_score ?? null}
        sleepSeconds={health?.sleep_seconds}
        hrv={health?.hrv}
        hrvStatus={health?.hrv_status}
        bodyBattery={health?.body_battery}
        baselines={baselines}
      />

      <section className="section-block">
        <div className="section-header">
          <h2>Last 7 days</h2>
          <span className="section-meta num">
            {formatMiles(data?.weekly_summary.distance_m)} across{" "}
            {data?.weekly_summary.activity_count ?? 0}{" "}
            {(data?.weekly_summary.activity_count ?? 0) === 1 ? "session" : "sessions"}
          </span>
        </div>

        <HybridLoadChart days={dailyVolume} />
      </section>

      <section className="section-block">
        <div className="section-header">
          <h2>Recent sessions</h2>
          {activities.length > 0 && (
            <span className="section-meta num">{activities.length}</span>
          )}
        </div>

        {activities.length === 0 ? (
          <div className="empty-state">
            <h3>No synced sessions yet</h3>
            <p>
              Sync Garmin to fetch your last 14 days of activities and 7 days of
              recovery metrics.
            </p>
            <button
              type="button"
              className="btn btn-primary"
              disabled={syncing}
              onClick={onSync}
            >
              {syncing ? "Syncing..." : "Sync Garmin"}
            </button>
          </div>
        ) : (
          <div className="activity-list">
            {activities.map((act) => {
              const pace = formatPace(act.distance_m, act.duration_s);
              return (
                <button
                  type="button"
                  className="activity-row-btn"
                  key={act.activity_id}
                  onClick={() => setSelectedActivity(act)}
                  aria-haspopup="dialog"
                >
                  <div className="activity-main">
                    <div className="activity-name">{act.name}</div>
                    <div className="activity-meta num">
                      <span>{formatShortDate(act.date)}</span>
                      {act.avg_hr != null && <span>{act.avg_hr} bpm</span>}
                    </div>
                  </div>
                  <div className="activity-stats">
                    <div className="activity-stat-stack">
                      <div className="activity-primary num">
                        {act.distance_m > 0
                          ? formatMiles(act.distance_m)
                          : formatDuration(act.duration_s)}
                      </div>
                      <div className="activity-secondary num">
                        {pace ?? formatDuration(act.duration_s)}
                      </div>
                    </div>
                    <ChevronRight
                      size={16}
                      strokeWidth={1.75}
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
