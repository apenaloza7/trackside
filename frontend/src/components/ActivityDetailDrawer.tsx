import { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw, X } from "lucide-react";
import {
  fetchActivityDetails,
  type Activity,
  type ActivityDetailsResponse,
  type ActivityHrZone,
  type ActivitySplit,
} from "../api/client";
import {
  formatDuration,
  formatElevationFeet,
  formatLongDate,
  formatMiles,
  formatPace,
  formatPaceSeconds,
  formatRelativeTime,
  formatSplitDuration,
  formatSportLabel,
} from "../utils/format";

interface ActivityDetailDrawerProps {
  activity: Activity | null;
  onClose: () => void;
}

const ZONE_COLORS: Record<number, string> = {
  1: "var(--zone-1)",
  2: "var(--zone-2)",
  3: "var(--zone-3)",
  4: "var(--zone-4)",
  5: "var(--zone-5)",
};

function formatZoneBounds(zone: ActivityHrZone): string {
  if (zone.low_bpm != null && zone.high_bpm != null) {
    return `${zone.low_bpm}–${zone.high_bpm} bpm`;
  }
  if (zone.low_bpm != null) {
    return `${zone.low_bpm}+ bpm`;
  }
  return "";
}

function HrZoneChart({ zones }: { zones: ActivityHrZone[] }) {
  const maxPct = Math.max(10, ...zones.map((z) => z.percentage));

  return (
    <div className="hr-zones-list" role="list" aria-label="Heart rate zones breakdown">
      {zones.map((z) => {
        const barColor = ZONE_COLORS[z.zone] ?? "var(--pine-solid)";
        const widthPct = z.seconds > 0 ? Math.max(3, (z.percentage / maxPct) * 100) : 0;
        const bounds = formatZoneBounds(z);

        return (
          <div className="hr-zone-row" key={z.zone} role="listitem">
            <div className="hr-zone-meta">
              <div className="hr-zone-title">
                <span
                  className="hr-zone-pill num"
                  style={{ backgroundColor: barColor }}
                >
                  Z{z.zone}
                </span>
                <span className="hr-zone-name">{z.label}</span>
                {bounds && <span className="hr-zone-bounds num">{bounds}</span>}
              </div>
              <div className="hr-zone-values num">
                <span>{formatSplitDuration(z.seconds)}</span>
                <span className="hr-zone-pct">{Math.round(z.percentage)}%</span>
              </div>
            </div>
            <div className="hr-zone-track" aria-hidden="true">
              <div
                className="hr-zone-fill"
                style={{
                  width: `${widthPct}%`,
                  backgroundColor: barColor,
                }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}

function SplitsTable({ splits }: { splits: ActivitySplit[] }) {
  const validPaces = splits
    .map((s) => s.pace_s_per_mi)
    .filter((p): p is number => p != null && p > 0);
  const fastest = validPaces.length > 0 ? Math.min(...validPaces) : null;
  const slowest = validPaces.length > 0 ? Math.max(...validPaces) : null;
  const paceSpan = fastest != null && slowest != null ? Math.max(15, slowest - fastest) : 0;

  const showDistCol = splits.some(
    (s) => s.distance_mi != null && Math.abs(s.distance_mi - 1.0) > 0.04
  );

  return (
    <div className="splits-table-wrap">
      <table className="splits-table">
        <thead>
          <tr>
            <th>Split</th>
            {showDistCol && <th className="align-right">Dist</th>}
            <th className="align-right">Pace</th>
            <th className="align-right">Time</th>
            <th className="align-right">Avg HR</th>
            <th className="align-right">Elev</th>
          </tr>
        </thead>
        <tbody>
          {splits.map((s) => {
            // Higher bar = faster split (lower seconds per mile)
            let barRatio = 0;
            if (s.pace_s_per_mi != null && fastest != null && slowest != null) {
              barRatio =
                paceSpan > 0
                  ? Math.max(0.22, Math.min(1, 1 - (s.pace_s_per_mi - fastest) / (paceSpan * 1.15)))
                  : 0.7;
            }
            const elevFt =
              s.elevation_gain_m != null ? Math.round(s.elevation_gain_m * 3.28084) : null;

            return (
              <tr key={`${s.split_number}-${s.distance_m ?? "x"}-${s.duration_s ?? "y"}`}>
                <td className="num split-num-cell">{s.split_number}</td>
                {showDistCol && (
                  <td className="num align-right muted-cell">
                    {s.distance_mi != null ? `${s.distance_mi.toFixed(2)}` : "—"}
                  </td>
                )}
                <td className="num align-right pace-cell">
                  <div className="pace-cell-inner">
                    <span>
                      {s.pace_s_per_mi != null
                        ? formatPaceSeconds(s.pace_s_per_mi).replace(" /mi", "")
                        : "—"}
                    </span>
                    {barRatio > 0 && (
                      <span
                        className="split-pace-bar"
                        style={{ width: `${Math.round(barRatio * 100)}%` }}
                        aria-hidden="true"
                      />
                    )}
                  </div>
                </td>
                <td className="num align-right">{formatSplitDuration(s.duration_s)}</td>
                <td className="num align-right">
                  {s.avg_hr != null ? `${s.avg_hr}` : "—"}
                </td>
                <td className="num align-right muted-cell">
                  {elevFt != null ? `+${elevFt} ft` : "—"}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function DrawerSkeleton() {
  return (
    <div className="drawer-skeleton" aria-busy="true" aria-label="Loading activity details">
      <div className="drawer-metrics-grid">
        <div className="skeleton-card" />
        <div className="skeleton-card" />
        <div className="skeleton-card" />
        <div className="skeleton-card" />
      </div>
      <div className="skeleton-section">
        <div className="skeleton-line short" />
        <div className="skeleton-bar" />
        <div className="skeleton-bar" />
        <div className="skeleton-bar" />
      </div>
      <div className="skeleton-section">
        <div className="skeleton-line short" />
        <div className="skeleton-row" />
        <div className="skeleton-row" />
        <div className="skeleton-row" />
      </div>
    </div>
  );
}

export function ActivityDetailDrawer({ activity, onClose }: ActivityDetailDrawerProps) {
  const [details, setDetails] = useState<ActivityDetailsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestIdRef = useRef(0);

  const loadDetails = useCallback(async (activityId: string, refresh: boolean) => {
    const reqId = ++requestIdRef.current;
    if (refresh) {
      setRefreshing(true);
    } else {
      setLoading(true);
      setDetails(null);
    }
    setError(null);

    try {
      const res = await fetchActivityDetails(activityId, refresh);
      if (requestIdRef.current !== reqId) return;
      setDetails(res);
    } catch (err) {
      if (requestIdRef.current !== reqId) return;
      setError(err instanceof Error ? err.message : "Unable to load activity details.");
    } finally {
      if (requestIdRef.current === reqId) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!activity) {
      setDetails(null);
      setError(null);
      setLoading(false);
      setRefreshing(false);
      return;
    }
    loadDetails(activity.activity_id, false);
  }, [activity, loadDetails]);

  useEffect(() => {
    if (!activity) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", handleKeyDown);

    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [activity, onClose]);

  if (!activity) return null;

  const summary = details?.summary;
  const title = summary?.name || activity.name;
  const dateStr = summary?.date || activity.date;
  const sportType = summary?.sport_type || activity.sport_type;
  const distanceM = summary?.distance_m ?? activity.distance_m;
  const durationS = summary?.duration_s ?? activity.duration_s;
  const paceLabel =
    summary?.pace_s_per_mi != null
      ? formatPaceSeconds(summary.pace_s_per_mi)
      : formatPace(distanceM, durationS) ?? "—";

  const avgHr = summary?.avg_hr ?? activity.avg_hr;
  const maxHr = summary?.max_hr ?? activity.max_hr;
  const elevGainM = summary?.elevation_gain_m ?? activity.elevation_m;
  const elevLossM = summary?.elevation_loss_m ?? null;
  const calories = summary?.calories ?? activity.calories;

  const splits = details?.splits ?? [];
  const hrZones = details?.hr_zones ?? [];
  const hasActiveZones = hrZones.some((z) => z.seconds > 0);

  const sourceLabel = !details
    ? ""
    : details.source === "local_fallback"
      ? "Synced summary"
      : details.cached
        ? "Cached locally"
        : "Fresh from Garmin";

  return (
    <div
      className="drawer-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="drawer-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="activity-drawer-title"
      >
        <div className="drawer-handle-wrap" aria-hidden="true">
          <span className="drawer-handle" />
        </div>

        <header className="drawer-header">
          <div className="drawer-title-group">
            <div className="drawer-kicker">
              <span className="drawer-sport-pill">{formatSportLabel(sportType)}</span>
              <span className="drawer-date">{formatLongDate(dateStr)}</span>
            </div>
            <h2 id="activity-drawer-title" className="drawer-title">
              {title}
            </h2>
          </div>

          <div className="drawer-header-actions">
            <button
              type="button"
              className="drawer-icon-btn"
              onClick={() => loadDetails(activity.activity_id, true)}
              disabled={loading || refreshing}
              title="Refresh details from Garmin"
              aria-label="Refresh details from Garmin"
            >
              <RefreshCw size={16} className={refreshing ? "spin" : ""} />
            </button>
            <button
              type="button"
              className="drawer-icon-btn"
              onClick={onClose}
              title="Close details"
              aria-label="Close activity details"
            >
              <X size={18} />
            </button>
          </div>
        </header>

        {/* Primary telemetry strip */}
        <div className="drawer-hero-strip">
          <div className="drawer-hero-stat">
            <span className="drawer-stat-label">Distance</span>
            <span className="drawer-stat-val num">
              {distanceM > 0 ? formatMiles(distanceM) : "—"}
            </span>
          </div>
          <div className="drawer-hero-stat">
            <span className="drawer-stat-label">Duration</span>
            <span className="drawer-stat-val num">{formatDuration(durationS)}</span>
          </div>
          <div className="drawer-hero-stat">
            <span className="drawer-stat-label">Avg Pace</span>
            <span className="drawer-stat-val num">{paceLabel}</span>
          </div>
        </div>

        <div className="drawer-body">
          {error && <div className="drawer-notice signal">{error}</div>}
          {!error && details?.message && (
            <div className="drawer-notice">{details.message}</div>
          )}

          {loading ? (
            <DrawerSkeleton />
          ) : (
            <>
              {/* Key Metrics Grid */}
              <section className="drawer-section">
                <div className="drawer-metrics-grid">
                  <div className="drawer-metric-card">
                    <span className="drawer-metric-label">Avg HR</span>
                    <span className="drawer-metric-value num">
                      {avgHr != null ? `${avgHr}` : "—"}
                      {avgHr != null && <span className="drawer-metric-unit"> bpm</span>}
                    </span>
                  </div>
                  <div className="drawer-metric-card">
                    <span className="drawer-metric-label">Max HR</span>
                    <span className="drawer-metric-value num">
                      {maxHr != null ? `${maxHr}` : "—"}
                      {maxHr != null && <span className="drawer-metric-unit"> bpm</span>}
                    </span>
                  </div>
                  <div className="drawer-metric-card">
                    <span className="drawer-metric-label">Elev Gain</span>
                    <span className="drawer-metric-value num">
                      {formatElevationFeet(elevGainM)}
                    </span>
                    {elevLossM != null && elevLossM > 0 && (
                      <span className="drawer-metric-sub num">
                        −{Math.round(elevLossM * 3.28084).toLocaleString()} ft loss
                      </span>
                    )}
                  </div>
                  <div className="drawer-metric-card">
                    <span className="drawer-metric-label">Calories</span>
                    <span className="drawer-metric-value num">
                      {calories != null ? calories.toLocaleString() : "—"}
                      {calories != null && <span className="drawer-metric-unit"> kcal</span>}
                    </span>
                  </div>
                </div>

                {(summary?.avg_cadence != null ||
                  summary?.training_effect != null ||
                  summary?.training_load != null) && (
                  <div className="drawer-secondary-chips">
                    {summary?.avg_cadence != null && (
                      <span className="drawer-chip num">
                        Cadence <strong>{summary.avg_cadence} spm</strong>
                      </span>
                    )}
                    {summary?.training_effect != null && (
                      <span className="drawer-chip num">
                        Aerobic TE <strong>{summary.training_effect.toFixed(1)}</strong>
                      </span>
                    )}
                    {summary?.training_load != null && (
                      <span className="drawer-chip num">
                        Load <strong>{Math.round(summary.training_load)}</strong>
                      </span>
                    )}
                  </div>
                )}
              </section>

              {/* HR Zone Breakdown */}
              <section className="drawer-section">
                <div className="drawer-section-head">
                  <h3>Heart Rate Zones</h3>
                  <span className="drawer-section-meta">Zones 1–5</span>
                </div>
                {hasActiveZones ? (
                  <HrZoneChart zones={hrZones} />
                ) : (
                  <p className="drawer-empty-note">
                    No heart rate zone breakdown available for this session.
                  </p>
                )}
              </section>

              {/* Mile Splits */}
              <section className="drawer-section">
                <div className="drawer-section-head">
                  <h3>Splits</h3>
                  {splits.length > 0 && (
                    <span className="drawer-section-meta num">
                      {splits.length} {splits.length === 1 ? "split" : "splits"}
                    </span>
                  )}
                </div>
                {splits.length > 0 ? (
                  <SplitsTable splits={splits} />
                ) : (
                  <p className="drawer-empty-note">
                    No split breakdown available for this session.
                  </p>
                )}
              </section>

              {details && (
                <footer className="drawer-footer">
                  <span>{sourceLabel}</span>
                  {details.fetched_at && (
                    <span className="num">
                      {formatRelativeTime(details.fetched_at).replace(/^Synced /, "Updated ")}
                    </span>
                  )}
                </footer>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
