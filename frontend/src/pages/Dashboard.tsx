import { useEffect, useMemo, useRef, useState } from "react";
import { Calendar, ChevronDown, ChevronRight, Watch, X } from "lucide-react";
import {
  fetchActivities,
  type Activity,
  type DailyHealth,
  type DailyVolume,
  type DashboardData,
  type FitnessSummary,
  type HealthBaselines,
  type WorkoutItem,
} from "../api/client";
import { ActivityDetailDrawer } from "../components/ActivityDetailDrawer";
import { WorkoutStepEditor } from "../components/WorkoutStepEditor";
import {
  formatDuration,
  formatLongDate,
  formatMiles,
  formatPace,
  formatShortDate,
  formatSignedDelta,
  formatSignedMinutes,
  formatSleepHours,
  formatSportLabel,
  formatWeekday,
} from "../utils/format";
import { formatSummaryTotals, parseWorkoutPayload } from "../utils/workoutSteps";

interface DashboardProps {
  data: DashboardData | null;
  loading: boolean;
  syncing: boolean;
  syncBanner: { tone: "ok" | "danger"; text: string } | null;
  onDismissSyncBanner: () => void;
  onSync: () => void;
}

type ChartMode = "load" | "hrv" | "sleep";
type ActivitySportFilter = "runs" | "all";

const NOOP_CHANGE_PAYLOAD = () => {};
const RACE_DISTANCES: ReadonlyArray<{
  key: "5K" | "10K" | "HM" | "M";
  label: string;
}> = [
  { key: "5K", label: "5K" },
  { key: "10K", label: "10K" },
  { key: "HM", label: "Half" },
  { key: "M", label: "Marathon" },
];

function isRunningSportClient(sportType: string | null | undefined): boolean {
  const low = (sportType ?? "").trim().toLowerCase().replace(/[-\s]+/g, "_");
  if (!low) return false;
  return (
    low === "run" ||
    low.includes("running") ||
    low.startsWith("run_") ||
    low.endsWith("_run")
  );
}

function localTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function localOffsetIso(daysAhead: number): string {
  const dt = new Date();
  dt.setDate(dt.getDate() + daysAhead);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, "0");
  const d = String(dt.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function formatScheduledBadge(dateStr: string | null | undefined): {
  label: string;
  isSoon: boolean;
} {
  if (!dateStr) return { label: "Scheduled", isSoon: false };
  const iso = dateStr.slice(0, 10);
  const today = localTodayIso();
  const tomorrow = localOffsetIso(1);
  if (iso === today) return { label: "Today", isSoon: true };
  if (iso === tomorrow) return { label: "Tomorrow", isSoon: true };
  return { label: formatLongDate(iso), isSoon: false };
}

function formatStatusPhrase(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw
    .trim()
    .toLowerCase()
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function trainingStatusTone(
  raw: string | null | undefined
): "ok" | "telemetry" | "warn" | "danger" | "" {
  if (!raw) return "";
  const low = raw.toLowerCase();
  if (low.includes("productive") && !low.includes("unproductive")) return "ok";
  if (low.includes("peaking") || low.includes("maintaining")) return "telemetry";
  if (low.includes("recovery") || low.includes("detraining") || low.includes("unproductive")) {
    return "warn";
  }
  if (low.includes("strained") || low.includes("overreaching")) return "danger";
  return "";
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

function UpcomingWorkoutsStrip({
  workouts,
  placement,
}: {
  workouts: WorkoutItem[];
  placement: "top" | "below-hero";
}) {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);

  if (workouts.length === 0) return null;

  const visibleWorkouts = showAll ? workouts : workouts.slice(0, 1);
  const extraCount = workouts.length - 1;

  return (
    <section
      className={`up-next-stack ${placement === "top" ? "is-top" : "is-below-hero"}`}
      aria-label="Scheduled watch workouts"
    >
      {visibleWorkouts.map((workout, idx) => {
        const isExpanded = expandedId === workout.id;
        const badge = formatScheduledBadge(workout.scheduled_date);
        const parsed = parseWorkoutPayload(workout.tool_name, workout.payload);
        const totalChips = formatSummaryTotals(parsed.summary);

        return (
          <div
            key={workout.id}
            className={`up-next-card ${isExpanded ? "is-expanded" : ""}`}
          >
            <button
              type="button"
              className="up-next-trigger"
              aria-expanded={isExpanded}
              onClick={() =>
                setExpandedId((prev) => (prev === workout.id ? null : workout.id))
              }
            >
              <div className="up-next-main">
                <div className="up-next-eyebrow">
                  <span className={`pill ${badge.isSoon ? "ok" : "telemetry"}`}>
                    <Watch size={11} strokeWidth={2} aria-hidden="true" />
                    <span>Up next · {badge.label}</span>
                  </span>
                  {idx === 0 && !showAll && extraCount > 0 && (
                    <span className="up-next-more-tag num">
                      +{extraCount} later
                    </span>
                  )}
                </div>
                <div className="up-next-title">{workout.name}</div>
                {(totalChips.length > 0 || parsed.summary.totalSteps > 0) && (
                  <div className="up-next-meta num">
                    {totalChips.map((chip, chipIdx) => (
                      <span key={chipIdx}>{chip}</span>
                    ))}
                    {parsed.summary.totalSteps > 0 && (
                      <span className="muted">
                        {parsed.summary.totalSteps}{" "}
                        {parsed.summary.totalSteps === 1 ? "step" : "steps"}
                      </span>
                    )}
                  </div>
                )}
              </div>
              <ChevronDown
                size={16}
                strokeWidth={2}
                className="up-next-chevron"
                aria-hidden="true"
              />
            </button>

            {isExpanded && (
              <div className="up-next-body">
                {workout.description && (
                  <p className="up-next-desc">{workout.description}</p>
                )}
                {workout.scheduled_date && (
                  <div className="up-next-date-line num">
                    <Calendar size={12} strokeWidth={1.85} aria-hidden="true" />
                    <span>Scheduled for {formatLongDate(workout.scheduled_date)}</span>
                  </div>
                )}
                <WorkoutStepEditor
                  toolName={workout.tool_name}
                  payload={workout.payload}
                  editing={false}
                  hideSummaryBar
                  onChangePayload={NOOP_CHANGE_PAYLOAD}
                />
              </div>
            )}
          </div>
        );
      })}

      {extraCount > 0 && (
        <button
          type="button"
          className="up-next-toggle-more"
          onClick={() => setShowAll((v) => !v)}
        >
          {showAll
            ? "Show next workout only"
            : `Show ${extraCount} more scheduled this week`}
        </button>
      )}
    </section>
  );
}

function ReadinessHero({
  score,
  sleepSeconds,
  hrv,
  hrvStatus,
  bodyBattery,
  restingHr,
  baselines,
}: {
  score: number | null;
  sleepSeconds: number | null | undefined;
  hrv: number | null | undefined;
  hrvStatus: string | null | undefined;
  bodyBattery: number | null | undefined;
  restingHr: number | null | undefined;
  baselines: HealthBaselines | null | undefined;
}) {
  const hero = readinessHeadline(score);
  const pct = score != null ? Math.max(0, Math.min(100, score)) : 0;

  const rdBase = baselines?.readiness ?? null;
  const baselineWin =
    windowTag(rdBase?.sample_days) ||
    windowTag(baselines?.sleep_seconds?.sample_days) ||
    windowTag(baselines?.hrv?.sample_days) ||
    windowTag(baselines?.resting_hr?.sample_days);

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

  const rhrBase = baselines?.resting_hr ?? null;
  const rhrDeltaStr = rhrBase ? formatSignedDelta(rhrBase.delta, "bpm") : null;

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

      <div className="metric-strip metric-strip-4">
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

        <div className="metric-cell">
          <span className="metric-label">RHR</span>
          <span className="metric-value num">
            {restingHr != null ? `${Math.round(restingHr)} bpm` : "—"}
          </span>
          {rhrDeltaStr && (
            <span
              className={`metric-delta num ${
                rhrBase && rhrBase.delta >= 3
                  ? "down"
                  : rhrBase && rhrBase.delta <= -2
                    ? ""
                    : "neutral"
              }`}
            >
              {rhrDeltaStr === "On baseline" ? "On avg" : rhrDeltaStr}
            </span>
          )}
        </div>
      </div>
    </section>
  );
}

function HybridLoadChart({
  days,
  healthTrend,
  latestHealth,
  activities,
  onSelectActivity,
}: {
  days: DailyVolume[];
  healthTrend: DailyHealth[];
  latestHealth: DailyHealth | null;
  activities: Activity[];
  onSelectActivity: (activity: Activity) => void;
}) {
  const [mode, setMode] = useState<ChartMode>("load");
  const [selectedDate, setSelectedDate] = useState<string | null>(null);

  const healthByDate = useMemo(() => {
    const map = new Map<string, DailyHealth>();
    for (const h of healthTrend) {
      map.set(h.date.slice(0, 10), h);
    }
    if (latestHealth) {
      const k = latestHealth.date.slice(0, 10);
      if (!map.has(k)) map.set(k, latestHealth);
    }
    return map;
  }, [healthTrend, latestHealth]);

  const runsByDate = useMemo(() => {
    const map = new Map<string, Activity[]>();
    for (const act of activities) {
      const k = act.date.slice(0, 10);
      const list = map.get(k);
      if (list) list.push(act);
      else map.set(k, [act]);
    }
    return map;
  }, [activities]);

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

  const readinessPoints = days
    .map((day, idx) => {
      const h = healthByDate.get(day.date);
      const score = day.readiness_score ?? h?.readiness_score ?? null;
      if (score == null) return null;
      const x = idx * colWidth + colWidth / 2;
      const clamped = Math.max(0, Math.min(100, score));
      const y = chartBottom - (clamped / 100) * chartHeight;
      return { x, y, value: score, date: day.date, isLast: idx === days.length - 1 };
    })
    .filter(
      (p): p is { x: number; y: number; value: number; date: string; isLast: boolean } =>
        p !== null
    );

  const hrvValues = days
    .map((d) => healthByDate.get(d.date)?.hrv)
    .filter((v): v is number => v != null && Number.isFinite(v));
  const hrvMin = hrvValues.length > 0 ? Math.min(...hrvValues) : 30;
  const hrvMax = hrvValues.length > 0 ? Math.max(...hrvValues) : 80;
  const hrvPad = Math.max(6, (hrvMax - hrvMin) * 0.2);
  const hrvLo = Math.max(0, hrvMin - hrvPad);
  const hrvHi = Math.max(hrvLo + 10, hrvMax + hrvPad);

  const hrvPoints = days
    .map((day, idx) => {
      const val = healthByDate.get(day.date)?.hrv ?? null;
      if (val == null || !Number.isFinite(val)) return null;
      const x = idx * colWidth + colWidth / 2;
      const ratio = (val - hrvLo) / (hrvHi - hrvLo);
      const y = chartBottom - Math.max(0.06, Math.min(0.95, ratio)) * chartHeight;
      return {
        x,
        y,
        value: Math.round(val),
        date: day.date,
        isLast: idx === days.length - 1,
      };
    })
    .filter(
      (p): p is { x: number; y: number; value: number; date: string; isLast: boolean } =>
        p !== null
    );

  const sleepHoursList = days.map((d) => {
    const sec = healthByDate.get(d.date)?.sleep_seconds ?? null;
    return sec != null && sec > 0 ? sec / 3600 : 0;
  });
  const maxSleepHours = Math.max(8.5, ...sleepHoursList);

  const sleepScorePoints = days
    .map((day, idx) => {
      const h = healthByDate.get(day.date);
      const score = h?.sleep_score ?? day.sleep_score ?? null;
      if (score == null) return null;
      const x = idx * colWidth + colWidth / 2;
      const clamped = Math.max(0, Math.min(100, score));
      const y = chartBottom - (clamped / 100) * chartHeight;
      return { x, y, value: score, date: day.date, isLast: idx === days.length - 1 };
    })
    .filter(
      (p): p is { x: number; y: number; value: number; date: string; isLast: boolean } =>
        p !== null
    );

  const activeLinePoints =
    mode === "load"
      ? readinessPoints
      : mode === "hrv"
        ? hrvPoints
        : sleepScorePoints;

  const polylineStr = activeLinePoints
    .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
    .join(" ");

  const selectedDay = selectedDate
    ? days.find((d) => d.date === selectedDate) ?? null
    : null;
  const selectedHealth = selectedDay
    ? healthByDate.get(selectedDay.date) ?? null
    : null;
  const selectedRuns = selectedDay
    ? runsByDate.get(selectedDay.date) ?? []
    : [];

  function toggleDay(date: string) {
    setSelectedDate((prev) => (prev === date ? null : date));
  }

  return (
    <div className="trend-panel">
      <div className="trend-panel-head">
        <div className="hybrid-legend">
          {mode === "load" && (
            <>
              <span className="legend-item">
                <span className="legend-bar-swatch" />
                Miles
              </span>
              <span className="legend-item">
                <span className="legend-line-swatch" />
                Readiness
              </span>
            </>
          )}
          {mode === "hrv" && (
            <span className="legend-item">
              <span className="legend-line-swatch" />
              HRV (ms)
            </span>
          )}
          {mode === "sleep" && (
            <>
              <span className="legend-item">
                <span className="legend-bar-swatch" />
                Hours
              </span>
              <span className="legend-item">
                <span className="legend-line-swatch" />
                Score
              </span>
            </>
          )}
        </div>

        <div className="segmented-control" role="tablist" aria-label="7-day chart metric">
          {(
            [
              { id: "load", label: "Load" },
              { id: "hrv", label: "HRV" },
              { id: "sleep", label: "Sleep" },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              role="tab"
              aria-selected={mode === opt.id}
              className={`segmented-btn ${mode === opt.id ? "active" : ""}`}
              onClick={() => setMode(opt.id)}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      <svg
        viewBox={`0 0 ${width} 160`}
        width="100%"
        role="img"
        aria-label={
          mode === "load"
            ? "Last 7 days miles ran compared with daily training readiness. Tap any day to inspect."
            : mode === "hrv"
              ? "Last 7 days HRV trend. Tap any day to inspect."
              : "Last 7 days sleep duration and score. Tap any day to inspect."
        }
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
          const colX = idx * colWidth;
          const cx = colX + colWidth / 2;
          const isToday = idx === days.length - 1;
          const isSelected = selectedDate === day.date;
          const health = healthByDate.get(day.date);

          const miles = day.distance_m / 1609.344;
          const hasActivity = day.activity_count > 0 && miles > 0;
          const sleepSec = health?.sleep_seconds ?? null;
          const sleepHrs = sleepSec != null && sleepSec > 0 ? sleepSec / 3600 : 0;

          const barW = 24;
          let showBar = false;
          let hasBarData = false;
          let barH = 2;

          if (mode === "load") {
            showBar = true;
            hasBarData = hasActivity;
            barH = hasActivity
              ? Math.max(8, (miles / maxMiles) * (chartHeight - 8))
              : 2;
          } else if (mode === "sleep") {
            showBar = true;
            hasBarData = sleepHrs > 0;
            barH = hasBarData
              ? Math.max(8, (sleepHrs / maxSleepHours) * (chartHeight - 8))
              : 2;
          }

          const barY = chartBottom - barH;
          const subValue =
            mode === "load"
              ? hasActivity
                ? miles.toFixed(1)
                : "—"
              : mode === "hrv"
                ? health?.hrv != null
                  ? `${Math.round(health.hrv)}`
                  : "—"
                : sleepHrs > 0
                  ? `${sleepHrs.toFixed(1)}h`
                  : "—";
          const hasSubValue = subValue !== "—";

          return (
            <g key={day.date}>
              {isSelected && (
                <rect
                  x={colX + 3}
                  y={6}
                  width={colWidth - 6}
                  height={150}
                  rx={8}
                  fill="var(--accent-soft)"
                  stroke="var(--accent-border)"
                  strokeWidth="1"
                />
              )}

              {showBar && (
                <rect
                  x={cx - barW / 2}
                  y={barY}
                  width={barW}
                  height={barH}
                  rx={hasBarData ? 4 : 1}
                  fill={
                    !hasBarData
                      ? "var(--border-subtle)"
                      : isSelected || isToday
                        ? "var(--chart-bar-today)"
                        : "var(--chart-bar)"
                  }
                />
              )}

              <text
                x={cx}
                y={134}
                textAnchor="middle"
                fill={
                  isSelected
                    ? "var(--accent)"
                    : isToday
                      ? "var(--ink-primary)"
                      : "var(--ink-secondary)"
                }
                fontSize="12"
                fontFamily="var(--font-sans)"
                fontWeight={isSelected || isToday ? "700" : "500"}
              >
                {formatWeekday(day.date)}
              </text>

              <text
                x={cx}
                y={150}
                textAnchor="middle"
                fill={
                  isSelected
                    ? "var(--accent)"
                    : hasSubValue
                      ? "var(--ink-secondary)"
                      : "var(--ink-tertiary)"
                }
                fontSize="11"
                fontFamily="var(--font-sans)"
                fontWeight={hasSubValue ? "600" : "400"}
                style={{ fontVariantNumeric: "tabular-nums" }}
              >
                {subValue}
              </text>
            </g>
          );
        })}

        {activeLinePoints.length >= 2 && (
          <polyline
            fill="none"
            stroke="var(--telemetry)"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            points={polylineStr}
          />
        )}

        {activeLinePoints.map((p) => {
          const isSelected = selectedDate === p.date;
          return (
            <g key={`pt-${mode}-${p.date}`}>
              <circle
                cx={p.x}
                cy={p.y}
                r={isSelected || p.isLast ? "4.5" : "3.5"}
                fill={isSelected || p.isLast ? "var(--telemetry)" : "var(--bg-surface)"}
                stroke={
                  isSelected || p.isLast ? "var(--bg-surface)" : "var(--telemetry)"
                }
                strokeWidth="2"
              />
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
                {p.value}
              </text>
            </g>
          );
        })}

        {/* Full-column interactive hit targets for touch & keyboard */}
        {days.map((day, idx) => {
          const colX = idx * colWidth;
          const isSelected = selectedDate === day.date;
          return (
            <rect
              key={`hit-${day.date}`}
              x={colX}
              y={0}
              width={colWidth}
              height={160}
              fill="transparent"
              className="chart-col-hit"
              role="button"
              tabIndex={0}
              aria-pressed={isSelected}
              aria-label={`Inspect ${formatLongDate(day.date)}`}
              onClick={() => toggleDay(day.date)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  toggleDay(day.date);
                }
              }}
            />
          );
        })}
      </svg>

      {selectedDay ? (
        <div className="chart-day-inspector" role="region" aria-live="polite">
          <div className="chart-inspector-head">
            <span className="chart-inspector-date">
              {formatLongDate(selectedDay.date)}
            </span>
            <div className="chart-inspector-actions">
              {selectedRuns.length > 0 && (
                <button
                  type="button"
                  className="chart-inspector-run-btn"
                  onClick={() => onSelectActivity(selectedRuns[0])}
                >
                  <span>
                    {selectedRuns.length === 1
                      ? "Inspect run"
                      : `Inspect run (${selectedRuns.length})`}
                  </span>
                  <ChevronRight size={13} strokeWidth={2} aria-hidden="true" />
                </button>
              )}
              <button
                type="button"
                className="btn-icon btn-icon-ghost chart-inspector-close"
                aria-label="Close day breakdown"
                onClick={() => setSelectedDate(null)}
              >
                <X size={13} strokeWidth={2} />
              </button>
            </div>
          </div>

          <div className="chart-inspector-grid num">
            <div className="chart-inspector-stat">
              <span className="chart-inspector-label">Readiness</span>
              <span className="chart-inspector-val">
                {selectedDay.readiness_score ?? selectedHealth?.readiness_score ?? "—"}
              </span>
            </div>
            <div className="chart-inspector-stat">
              <span className="chart-inspector-label">Miles</span>
              <span className="chart-inspector-val">
                {selectedDay.distance_m > 0
                  ? formatMiles(selectedDay.distance_m)
                  : "Rest"}
              </span>
            </div>
            <div className="chart-inspector-stat">
              <span className="chart-inspector-label">Sleep</span>
              <span className="chart-inspector-val">
                {selectedHealth?.sleep_seconds
                  ? formatSleepHours(selectedHealth.sleep_seconds)
                  : "—"}
                {selectedHealth?.sleep_score != null
                  ? ` · ${selectedHealth.sleep_score}`
                  : ""}
              </span>
            </div>
            <div className="chart-inspector-stat">
              <span className="chart-inspector-label">HRV</span>
              <span className="chart-inspector-val">
                {selectedHealth?.hrv != null
                  ? `${Math.round(selectedHealth.hrv)} ms`
                  : "—"}
              </span>
            </div>
            <div className="chart-inspector-stat">
              <span className="chart-inspector-label">RHR</span>
              <span className="chart-inspector-val">
                {selectedHealth?.resting_hr != null
                  ? `${Math.round(selectedHealth.resting_hr)} bpm`
                  : "—"}
              </span>
            </div>
            <div className="chart-inspector-stat">
              <span className="chart-inspector-label">Battery</span>
              <span className="chart-inspector-val">
                {selectedHealth?.body_battery != null
                  ? `${selectedHealth.body_battery}`
                  : "—"}
              </span>
            </div>
          </div>
        </div>
      ) : (
        <div className="chart-tap-hint">Tap any day to inspect recovery &amp; run details</div>
      )}
    </div>
  );
}

function FitnessPanel({ fitness }: { fitness: FitnessSummary | null | undefined }) {
  if (!fitness) return null;
  const ts = fitness.training_status;
  const rp = fitness.race_predictions;
  const raceEntries = rp
    ? RACE_DISTANCES.filter(({ key }) => Boolean(rp[key]))
    : [];

  if (!ts && raceEntries.length === 0) return null;

  const statusLabel = formatStatusPhrase(ts?.status);
  const statusTone = trainingStatusTone(ts?.status);
  const loadFocusLabel = formatStatusPhrase(ts?.load_focus);
  const acwrLabel = formatStatusPhrase(ts?.acwr_status);

  return (
    <section className="section-block" aria-label="Fitness and race predictions">
      <div className="section-header">
        <h2>Fitness</h2>
        {statusLabel && (
          <span className={`pill ${statusTone}`.trim()}>{statusLabel}</span>
        )}
      </div>

      <div className="fitness-panel">
        {ts &&
          (ts.vo2_max != null ||
            (ts.acute_load != null && ts.chronic_load != null) ||
            loadFocusLabel) && (
            <div className="fitness-stats-row">
              {ts.vo2_max != null && (
                <div className="fitness-stat-well">
                  <span className="metric-label">VO2 Max</span>
                  <span className="fitness-stat-value num">
                    {ts.vo2_max.toFixed(1)}
                  </span>
                  <span className="fitness-stat-sub">ml/kg/min</span>
                </div>
              )}

              {ts.acute_load != null && ts.chronic_load != null && (
                <div className="fitness-stat-well">
                  <span className="metric-label">Acute / Chronic</span>
                  <span className="fitness-stat-value num">
                    {ts.acute_load}
                    <span className="fitness-stat-sep"> / </span>
                    {ts.chronic_load}
                  </span>
                  {(ts.load_ratio != null || acwrLabel) && (
                    <span className="fitness-stat-sub num">
                      {ts.load_ratio != null ? `Ratio ${ts.load_ratio.toFixed(2)}` : ""}
                      {ts.load_ratio != null && acwrLabel ? " · " : ""}
                      {acwrLabel}
                    </span>
                  )}
                </div>
              )}
            </div>
          )}

        {loadFocusLabel && (
          <div className="fitness-focus-line">
            <span className="fitness-focus-label">Load focus</span>
            <span className="fitness-focus-val">{loadFocusLabel}</span>
          </div>
        )}

        {raceEntries.length > 0 && (
          <div className="race-pred-block">
            <div className="race-pred-heading">Garmin race predictions</div>
            <div className="race-pred-grid num">
              {raceEntries.map(({ key, label }) => (
                <div key={key} className="race-pred-cell">
                  <span className="race-pred-dist">{label}</span>
                  <span className="race-pred-time">{rp?.[key]}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </section>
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
  const [sportFilter, setSportFilter] = useState<ActivitySportFilter>("runs");
  const [pagedActivities, setPagedActivities] = useState<Activity[]>([]);
  const [activitiesTotal, setActivitiesTotal] = useState<number>(0);
  const [hasMoreActivities, setHasMoreActivities] = useState<boolean>(false);
  const [loadingActivities, setLoadingActivities] = useState<boolean>(false);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);
  const [activitiesError, setActivitiesError] = useState<string | null>(null);
  const requestSeqRef = useRef(0);

  // Sync local activity list whenever dashboard payload refreshes
  useEffect(() => {
    if (!data) return;
    if (sportFilter === "runs") {
      requestSeqRef.current += 1;
      setPagedActivities(data.activities ?? []);
      setActivitiesTotal(data.activities_total ?? (data.activities?.length ?? 0));
      setHasMoreActivities(Boolean(data.activities_has_more));
      setLoadingActivities(false);
      setLoadingMore(false);
      setActivitiesError(null);
      return;
    }

    const reqId = ++requestSeqRef.current;
    setLoadingActivities(true);
    setLoadingMore(false);
    setActivitiesError(null);
    fetchActivities("all", 0, 15)
      .then((res) => {
        if (requestSeqRef.current !== reqId) return;
        setPagedActivities(res.activities);
        setActivitiesTotal(res.total);
        setHasMoreActivities(res.has_more);
      })
      .catch((err) => {
        if (requestSeqRef.current !== reqId) return;
        setActivitiesError(
          err instanceof Error ? err.message : "Failed to load activities."
        );
      })
      .finally(() => {
        if (requestSeqRef.current === reqId) {
          setLoadingActivities(false);
        }
      });
  }, [data, sportFilter]);

  async function handleLoadMore() {
    if (loadingMore || !hasMoreActivities) return;
    const reqId = ++requestSeqRef.current;
    setLoadingMore(true);
    setActivitiesError(null);
    try {
      const res = await fetchActivities(sportFilter, pagedActivities.length, 15);
      if (requestSeqRef.current !== reqId) return;
      setPagedActivities((prev) => {
        const seen = new Set(prev.map((a) => a.activity_id));
        const next = [...prev];
        for (const item of res.activities) {
          if (!seen.has(item.activity_id)) {
            seen.add(item.activity_id);
            next.push(item);
          }
        }
        return next;
      });
      setActivitiesTotal(res.total);
      setHasMoreActivities(res.has_more);
    } catch (err) {
      if (requestSeqRef.current !== reqId) return;
      setActivitiesError(
        err instanceof Error ? err.message : "Failed to load more activities."
      );
    } finally {
      if (requestSeqRef.current === reqId) {
        setLoadingMore(false);
      }
    }
  }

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
  const healthTrend = data?.health_trend ?? [];
  const upcomingWorkouts = data?.upcoming_workouts ?? [];
  const hasSoonWorkout =
    upcomingWorkouts.length > 0 &&
    formatScheduledBadge(upcomingWorkouts[0].scheduled_date).isSoon;
  const showSportToggle =
    (data?.all_activities_total ?? 0) > 0 || pagedActivities.length > 0;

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

      {hasSoonWorkout && (
        <UpcomingWorkoutsStrip workouts={upcomingWorkouts} placement="top" />
      )}

      <ReadinessHero
        score={health?.readiness_score ?? null}
        sleepSeconds={health?.sleep_seconds}
        hrv={health?.hrv}
        hrvStatus={health?.hrv_status}
        bodyBattery={health?.body_battery}
        restingHr={health?.resting_hr}
        baselines={baselines}
      />

      {!hasSoonWorkout && upcomingWorkouts.length > 0 && (
        <UpcomingWorkoutsStrip workouts={upcomingWorkouts} placement="below-hero" />
      )}

      <section className="section-block">
        <div className="section-header">
          <h2>Last 7 days</h2>
          <span className="section-meta num">
            {formatMiles(data?.weekly_summary.distance_m)} across{" "}
            {data?.weekly_summary.activity_count ?? 0}{" "}
            {(data?.weekly_summary.activity_count ?? 0) === 1 ? "run" : "runs"}
          </span>
        </div>

        <HybridLoadChart
          days={dailyVolume}
          healthTrend={healthTrend}
          latestHealth={health}
          activities={data?.activities ?? []}
          onSelectActivity={setSelectedActivity}
        />
      </section>

      <FitnessPanel fitness={data?.fitness} />

      <section className="section-block">
        <div className="section-header section-header-center">
          <div className="section-title-group">
            <h2>{sportFilter === "runs" ? "Recent runs" : "Recent activities"}</h2>
            {activitiesTotal > 0 && (
              <span className="section-meta num">{activitiesTotal}</span>
            )}
          </div>

          {showSportToggle && (
            <div
              className="segmented-control"
              role="tablist"
              aria-label="Filter recent activities"
            >
              <button
                type="button"
                role="tab"
                aria-selected={sportFilter === "runs"}
                className={`segmented-btn ${sportFilter === "runs" ? "active" : ""}`}
                onClick={() => setSportFilter("runs")}
              >
                Runs
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={sportFilter === "all"}
                className={`segmented-btn ${sportFilter === "all" ? "active" : ""}`}
                onClick={() => setSportFilter("all")}
              >
                All
              </button>
            </div>
          )}
        </div>

        {activitiesError && (
          <div className="notice-banner danger" role="alert">
            <span>{activitiesError}</span>
          </div>
        )}

        {loadingActivities && pagedActivities.length === 0 ? (
          <div className="empty-state">
            <h3>Loading activities</h3>
            <p>Reading synced Garmin sessions.</p>
          </div>
        ) : pagedActivities.length === 0 ? (
          <div className="empty-state">
            <h3>
              {sportFilter === "runs"
                ? "No synced runs yet"
                : "No synced activities yet"}
            </h3>
            <p>
              Sync Garmin to fetch your last 14 days of runs and 7 days of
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
            {pagedActivities.map((act) => {
              const isRun = isRunningSportClient(act.sport_type);
              const pace = isRun ? formatPace(act.distance_m, act.duration_s) : null;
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
                      {sportFilter === "all" && !isRun && (
                        <span className="activity-sport-tag">
                          {formatSportLabel(act.sport_type)}
                        </span>
                      )}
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

            {hasMoreActivities && (
              <div className="activity-load-more-wrap">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm activity-load-more-btn"
                  disabled={loadingMore}
                  onClick={handleLoadMore}
                >
                  {loadingMore
                    ? "Loading..."
                    : `Load more (${pagedActivities.length} of ${activitiesTotal})`}
                </button>
              </div>
            )}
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
