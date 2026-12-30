import { useState } from "react";
import { ChevronRight } from "lucide-react";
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
  syncMessage: string | null;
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
      subtitle: "Run a sync to pull readiness, sleep, and HRV from Garmin.",
      tone: "neutral",
      fallbackPill: "Waiting for sync",
    };
  }
  if (score >= 75) {
    return {
      title: "Ready for quality work",
      subtitle: "Recovery markers support threshold or interval training.",
      tone: "ok",
      fallbackPill: "Optimal readiness",
    };
  }
  if (score >= 50) {
    return {
      title: "Steady aerobic day",
      subtitle: "Keep effort controlled and watch heart rate drift.",
      tone: "warn",
      fallbackPill: "Steady readiness",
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
  const rdWin = windowTag(rdBase?.sample_days);
  let pillText = hero.fallbackPill;
  let pillTone: "ok" | "warn" | "low" | "neutral" = hero.tone;

  if (rdBase) {
    if (Math.abs(rdBase.delta_pct) <= 2) {
      pillText = `On ${rdWin} baseline`;
      pillTone = hero.tone;
    } else {
      const sign = rdBase.delta_pct > 0 ? "+" : "−";
      pillText = `${sign}${Math.abs(rdBase.delta_pct)}% vs ${rdWin} baseline`;
      pillTone = rdBase.delta_pct >= 0 ? "ok" : score != null && score < 50 ? "low" : "warn";
    }
  }

  const sleepBase = baselines?.sleep_seconds ?? null;
  const sleepDeltaStr = sleepBase ? formatSignedMinutes(sleepBase.delta_minutes) : null;
  const sleepWin = windowTag(sleepBase?.sample_days);

  const hrvBase = baselines?.hrv ?? null;
  const hrvDeltaStr = hrvBase ? formatSignedDelta(hrvBase.delta, "ms") : null;
  const hrvWin = windowTag(hrvBase?.sample_days);

  const batBase = baselines?.body_battery ?? null;
  const batDeltaStr = batBase ? formatSignedDelta(batBase.delta) : null;
  const batWin = windowTag(batBase?.sample_days);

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
          <span className={`hero-delta-pill num ${pillTone}`}>{pillText}</span>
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
              title={`Your ${rdWin} range: ${rangeLow}–${rangeHigh}`}
            />
          )}
          <div
            className={`readiness-rail-fill ${hero.tone}`}
            style={{ width: `${pct}%` }}
          />
        </div>
        <div className="readiness-rail-ticks num">
          <span>0</span>
          <span>
            {hasRangeBand
              ? `Your ${rdWin} range: ${rangeLow}–${rangeHigh}`
              : "50"}
          </span>
          <span>100</span>
        </div>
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
              {sleepDeltaStr === "On baseline"
                ? `On ${sleepWin} avg`
                : `${sleepDeltaStr} vs ${sleepWin}`}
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
              {hrvDeltaStr === "On baseline"
                ? `On ${hrvWin} avg`
                : `${hrvDeltaStr} vs ${hrvWin}`}
            </span>
          ) : (
            hrvStatus && (
              <span className="metric-delta neutral">{hrvStatus}</span>
            )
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
              {batDeltaStr === "On baseline"
                ? `On ${batWin} avg`
                : `${batDeltaStr} vs ${batWin}`}
            </span>
          )}
        </div>
      </div>
    </section>
  );
}

function HybridLoadChart({ days }: { days: DailyVolume[] }) {
  const width = 350;
  const chartTop = 24;
  const chartBottom = 114;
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
        viewBox={`0 0 ${width} 156`}
        width="100%"
        role="img"
        aria-label="Last 7 days miles ran compared with daily training readiness"
      >
        <defs>
          <linearGradient id="liquidBarGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--chart-bar-top)" stopOpacity="0.78" />
            <stop offset="100%" stopColor="var(--chart-bar-bottom)" stopOpacity="0.22" />
          </linearGradient>
        </defs>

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

        {/* Daily distance capsule bars */}
        {days.map((day, idx) => {
          const cx = idx * colWidth + colWidth / 2;
          const miles = day.distance_m / 1609.344;
          const hasActivity = day.activity_count > 0 && miles > 0;
          const isToday = idx === days.length - 1;
          const barW = 24;
          const barH = hasActivity
            ? Math.max(10, (miles / maxMiles) * (chartHeight - 6))
            : 3;
          const barY = chartBottom - barH;

          return (
            <g key={day.date}>
              <rect
                x={cx - barW / 2}
                y={barY}
                width={barW}
                height={barH}
                rx={hasActivity ? 7 : 1.5}
                fill={hasActivity ? "url(#liquidBarGrad)" : "var(--line)"}
              >
                <title>
                  {day.date}: {hasActivity ? `${miles.toFixed(1)} mi` : "Rest day"}
                  {day.readiness_score != null
                    ? ` | Readiness ${day.readiness_score}`
                    : ""}
                </title>
              </rect>

              {/* Weekday label */}
              <text
                x={cx}
                y={131}
                textAnchor="middle"
                fill={isToday ? "var(--ink)" : "var(--muted)"}
                fontSize="10.5"
                fontFamily="var(--font-sans)"
                fontWeight={isToday ? "700" : "500"}
              >
                {formatWeekday(day.date)}
              </text>

              {/* Daily miles label */}
              <text
                x={cx}
                y={147}
                textAnchor="middle"
                fill={hasActivity ? "var(--ink)" : "var(--chart-muted)"}
                fontSize="10"
                fontFamily="var(--font-sans)"
                fontWeight={hasActivity ? "600" : "400"}
                opacity={hasActivity ? "0.85" : "0.75"}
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
            strokeWidth="2.3"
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
              r={p.isLast ? "4.3" : "3.8"}
              fill={p.isLast ? "var(--signal)" : "var(--surface-solid)"}
              stroke={p.isLast ? "var(--surface-solid)" : "var(--signal)"}
              strokeWidth="2.2"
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
              stroke="var(--surface-solid)"
              strokeWidth="3.2"
              strokeLinejoin="round"
              paintOrder="stroke"
              fontSize="10"
              fontFamily="var(--font-sans)"
              fontWeight="700"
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
  const baselines = data?.health_baselines ?? null;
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

      {/* Hero Centerpiece: Option D+ Apple Liquid Glass Spatial Readiness */}
      <ReadinessHero
        score={health?.readiness_score ?? null}
        sleepSeconds={health?.sleep_seconds}
        hrv={health?.hrv}
        hrvStatus={health?.hrv_status}
        bodyBattery={health?.body_battery}
        baselines={baselines}
      />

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
          <span className="section-meta">Tap for splits</span>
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
                    <div className="activity-date num">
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
