import { useCallback, useEffect, useRef, useState } from "react";
import {
  ChevronDown,
  Clock,
  Cpu,
  DollarSign,
  KeyRound,
  RefreshCw,
  X,
} from "lucide-react";
import {
  fetchSystemStatus,
  type HealthLevel,
  type SyncRun,
  type SystemStatusData,
} from "../api/client";
import { shortModelLabel } from "../utils/format";

interface SystemStatusSheetProps {
  open: boolean;
  onClose: () => void;
  syncing?: boolean;
  onStatusLoaded?: (status: HealthLevel) => void;
}

function formatUptime(seconds: number | null | undefined): string {
  if (seconds == null || seconds < 0) return "—";
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMin = mins % 60;
  if (hrs < 24) return remMin > 0 ? `${hrs}h ${remMin}m` : `${hrs}h`;
  const days = Math.floor(hrs / 24);
  const remHrs = hrs % 24;
  return remHrs > 0 ? `${days}d ${remHrs}h` : `${days}d`;
}

function formatAgeAgo(iso: string | null | undefined): string {
  if (!iso) return "Never";
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return "—";
  const diffSec = Math.max(0, Math.round((Date.now() - dt.getTime()) / 1000));
  if (diffSec < 60) return "just now";
  const mins = Math.round(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.round(hrs / 24)}d ago`;
}

function formatClockStamp(iso: string | null | undefined, tz?: string): string {
  if (!iso) return "—";
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return "—";
  try {
    return dt.toLocaleString(undefined, {
      timeZone: tz || undefined,
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  } catch {
    return dt.toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  }
}

function formatUsd(cost: number | null | undefined): string {
  const val = Number(cost ?? 0);
  if (!Number.isFinite(val) || val <= 0) return "$0.00";
  if (val < 0.001) return "<$0.001";
  if (val < 0.1) return `$${val.toFixed(3)}`;
  return `$${val.toFixed(2)}`;
}

function formatTokens(count: number | null | undefined): string {
  const n = Number(count ?? 0);
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function formatTriggerLabel(run: SyncRun, tz?: string): string {
  if (run.trigger === "manual") return "Manual";
  if (run.trigger === "pm2_cron") {
    const dt = new Date(run.ran_at);
    if (!Number.isNaN(dt.getTime())) {
      try {
        const hourStr = dt.toLocaleString("en-US", {
          timeZone: tz || undefined,
          hour: "numeric",
          hour12: false,
        });
        const hour = Number.parseInt(hourStr, 10);
        if (hour >= 12 && hour < 18) return "2 PM Cron";
        if (hour >= 18 || hour < 6) return "10 PM Cron";
      } catch {
        // fall through
      }
    }
    return "Scheduled";
  }
  return run.trigger;
}

function formatExpiryDuration(seconds: number | null | undefined): string {
  if (seconds == null) return "—";
  if (seconds <= 0) return `expired ${formatUptime(Math.abs(seconds))} ago`;
  return `in ${formatUptime(seconds)}`;
}

export function SystemStatusSheet({
  open,
  onClose,
  syncing = false,
  onStatusLoaded,
}: SystemStatusSheetProps) {
  const [data, setData] = useState<SystemStatusData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const prevSyncingRef = useRef(syncing);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await fetchSystemStatus();
      setData(next);
      onStatusLoaded?.(next.overall_status);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load system status.");
    } finally {
      setLoading(false);
    }
  }, [onStatusLoaded]);

  useEffect(() => {
    if (open) {
      loadStatus();
    }
  }, [open, loadStatus]);

  // Refresh sheet automatically when a sync finishes while open
  useEffect(() => {
    if (prevSyncingRef.current && !syncing && open) {
      loadStatus();
    }
    prevSyncingRef.current = syncing;
  }, [syncing, open, loadStatus]);

  useEffect(() => {
    if (!open) return;

    const scrollY = window.scrollY;
    const htmlStyle = document.documentElement.style;
    const bodyStyle = document.body.style;
    const prevHtmlOverscroll = htmlStyle.overscrollBehavior;
    const prevPosition = bodyStyle.position;
    const prevTop = bodyStyle.top;
    const prevLeft = bodyStyle.left;
    const prevRight = bodyStyle.right;
    const prevWidth = bodyStyle.width;
    const prevOverflow = bodyStyle.overflow;

    htmlStyle.overscrollBehavior = "none";
    bodyStyle.position = "fixed";
    bodyStyle.top = `-${scrollY}px`;
    bodyStyle.left = "0";
    bodyStyle.right = "0";
    bodyStyle.width = "100%";
    bodyStyle.overflow = "hidden";

    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKeyDown);

    return () => {
      htmlStyle.overscrollBehavior = prevHtmlOverscroll;
      bodyStyle.position = prevPosition;
      bodyStyle.top = prevTop;
      bodyStyle.left = prevLeft;
      bodyStyle.right = prevRight;
      bodyStyle.width = prevWidth;
      bodyStyle.overflow = prevOverflow;
      window.removeEventListener("keydown", onKeyDown);
      window.scrollTo(0, scrollY);
    };
  }, [open, onClose]);

  if (!open) return null;

  const overall = data?.overall_status ?? "ok";
  const spend = data?.claude.spend;
  const curMonth = spend?.current_month;
  const garmin = data?.garmin;
  const runtime = data?.runtime;
  const syncInfo = data?.sync;

  const garminBadgeClass =
    garmin?.health === "healthy"
      ? "ok"
      : garmin?.health === "degraded"
        ? "warn"
        : "error";

  const garminBadgeText =
    garmin?.health === "healthy"
      ? "Healthy"
      : garmin?.health === "degraded"
        ? "Degraded"
        : "Attention";

  return (
    <div
      className="sheet-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section
        className="ops-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="System Status"
      >
        <div className="ops-sheet-handle" aria-hidden="true" />

        <header className="ops-sheet-header">
          <div className="ops-sheet-title-group">
            <span className={`status-dot ${data ? overall : "muted"}`} aria-hidden="true" />
            <div>
              <h2 className="ops-sheet-title">System Status</h2>
              <div className="ops-sheet-sub">
                {data
                  ? `${data.runtime.hostname} · Checked ${formatAgeAgo(data.checked_at)}`
                  : "Pi Ops & Observability"}
              </div>
            </div>
          </div>

          <div className="ops-sheet-actions">
            <button
              type="button"
              className="ops-icon-btn"
              onClick={loadStatus}
              disabled={loading}
              aria-label="Refresh system status"
              title="Refresh"
            >
              <RefreshCw size={15} className={loading ? "spin" : ""} />
            </button>
            <button
              type="button"
              className="ops-icon-btn"
              onClick={onClose}
              aria-label="Close system status"
              title="Close"
            >
              <X size={16} />
            </button>
          </div>
        </header>

        <div className="ops-sheet-body">
          {error && <div className="notice-banner signal">{error}</div>}

          {!data && loading && (
            <div className="ops-loading">Loading runtime telemetry…</div>
          )}

          {data && runtime && garmin && syncInfo && spend && curMonth && (
            <>
              {/* 1. Runtime & PM2 Uptime */}
              <details className="ops-section" open>
                <summary className="ops-section-summary">
                  <span className="ops-section-title">
                    <Cpu size={14} />
                    Runtime &amp; PM2 Uptime
                  </span>
                  <span className="ops-summary-right">
                    <span className="ops-summary-meta num">
                      {runtime.pm2_processes.length > 0
                        ? `${runtime.pm2_processes.length} PM2`
                        : `Up ${formatUptime(runtime.uptime_seconds)}`}
                    </span>
                    <ChevronDown size={14} className="ops-chevron" />
                  </span>
                </summary>

                <div className="ops-section-content">
                  {runtime.pm2_processes.length > 0 ? (
                    <div className="ops-list">
                      {runtime.pm2_processes.map((proc) => {
                        const isCronWorker = Boolean(proc.cron_restart);
                        const statusClass =
                          proc.status === "online"
                            ? "ok"
                            : proc.status === "errored"
                              ? "error"
                              : isCronWorker && proc.status === "stopped"
                                ? "muted"
                                : "warn";
                        const statusLabel =
                          isCronWorker && proc.status === "stopped"
                            ? "cron idle"
                            : proc.status;

                        return (
                          <div key={`${proc.name}-${proc.pm_id ?? "x"}`} className="ops-row">
                            <div className="ops-row-main">
                              <div className="ops-row-title-line">
                                <span className="ops-mono-name">{proc.name}</span>
                                <span className={`ops-pill ${statusClass}`}>{statusLabel}</span>
                              </div>
                              <div className="ops-row-meta">
                                {proc.uptime_seconds != null ? (
                                  <span>
                                    Up <strong className="num">{formatUptime(proc.uptime_seconds)}</strong>
                                  </span>
                                ) : proc.cron_restart ? (
                                  <span className="num">cron {proc.cron_restart}</span>
                                ) : (
                                  <span>Offline</span>
                                )}
                                <span>·</span>
                                <span>
                                  <strong className="num">{proc.restarts}</strong> restarts
                                </span>
                                {proc.memory_mb != null && (
                                  <>
                                    <span>·</span>
                                    <span className="num">{proc.memory_mb} MB</span>
                                  </>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="ops-kv-grid">
                      <div className="ops-kv-cell">
                        <span className="ops-kv-label">Backend uptime</span>
                        <span className="ops-kv-val num">
                          {formatUptime(runtime.uptime_seconds)}
                        </span>
                      </div>
                      <div className="ops-kv-cell">
                        <span className="ops-kv-label">Process</span>
                        <span className="ops-kv-val num">PID {runtime.pid}</span>
                      </div>
                      <div className="ops-kv-cell">
                        <span className="ops-kv-label">PM2</span>
                        <span className="ops-kv-val">
                          {runtime.pm2_available ? "No garmin apps" : "Local dev"}
                        </span>
                      </div>
                    </div>
                  )}

                  <div className="ops-footnote">
                    API server up <span className="num">{formatUptime(runtime.uptime_seconds)}</span>
                    {" · "}
                    <span className="num">{runtime.platform}</span>
                    {" · "}
                    <span>{runtime.tz}</span>
                    {runtime.pm2_error ? ` · PM2: ${runtime.pm2_error}` : ""}
                  </div>
                </div>
              </details>

              {/* 2. Garmin Token & MCP Health */}
              <details className="ops-section" open>
                <summary className="ops-section-summary">
                  <span className="ops-section-title">
                    <KeyRound size={14} />
                    Garmin Token &amp; MCP Health
                  </span>
                  <span className="ops-summary-right">
                    <span className={`ops-pill ${garminBadgeClass}`}>{garminBadgeText}</span>
                    <ChevronDown size={14} className="ops-chevron" />
                  </span>
                </summary>

                <div className="ops-section-content">
                  <div className="ops-kv-grid">
                    <div className="ops-kv-cell">
                      <span className="ops-kv-label">MCP Session</span>
                      <span className="ops-kv-val">
                        {garmin.mcp_connected ? (
                          <>
                            Connected <span className="num">({garmin.mcp_tool_count})</span>
                          </>
                        ) : (
                          "Disconnected"
                        )}
                      </span>
                    </div>
                    <div className="ops-kv-cell">
                      <span className="ops-kv-label">
                        {!garmin.oauth1_present && !garmin.oauth2_present && garmin.has_tokens
                          ? "Token File"
                          : "OAuth1 / OAuth2"}
                      </span>
                      <span className="ops-kv-val num">
                        {!garmin.oauth1_present && !garmin.oauth2_present && garmin.has_tokens
                          ? "✓ Present"
                          : `${garmin.oauth1_present ? "✓" : "✗"} / ${garmin.oauth2_present ? "✓" : "✗"}`}
                      </span>
                    </div>
                    <div className="ops-kv-cell">
                      <span className="ops-kv-label">Token Refresh</span>
                      <span className="ops-kv-val">
                        {garmin.refresh_expires_in_seconds != null
                          ? formatExpiryDuration(garmin.refresh_expires_in_seconds)
                          : garmin.last_modified_at
                            ? formatAgeAgo(garmin.last_modified_at)
                            : "Missing"}
                      </span>
                    </div>
                  </div>

                  <div className="ops-footnote">
                    <span>{garmin.summary}</span>
                    {" · "}
                    <span className="num">{garmin.tokens_dir}</span>
                    {garmin.oauth2_expires_in_seconds != null && (
                      <>
                        {" · "}
                        {garmin.oauth2_expired && garmin.oauth1_present
                          ? "OAuth2 auto-refreshes on sync"
                          : `OAuth2 ${formatExpiryDuration(garmin.oauth2_expires_in_seconds)}`}
                      </>
                    )}
                  </div>

                  {garmin.mcp_error && (
                    <div className="ops-inline-error">{garmin.mcp_error}</div>
                  )}
                </div>
              </details>

              {/* 3. Monthly Claude API Spend */}
              <details className="ops-section" open>
                <summary className="ops-section-summary">
                  <span className="ops-section-title">
                    <DollarSign size={14} />
                    Claude API Spend
                  </span>
                  <span className="ops-summary-right">
                    <span className="ops-summary-meta num">
                      {formatUsd(curMonth.cost_usd)}
                    </span>
                    <ChevronDown size={14} className="ops-chevron" />
                  </span>
                </summary>

                <div className="ops-section-content">
                  <div className="ops-spend-hero">
                    <div>
                      <div className="ops-spend-amount num">
                        {formatUsd(curMonth.cost_usd)}
                      </div>
                      <div className="ops-row-meta">
                        {curMonth.label} · persisted across cleared chats
                      </div>
                    </div>
                    <span
                      className={`ops-pill ${data.claude.has_anthropic_key ? "ok" : "warn"}`}
                    >
                      {data.claude.has_anthropic_key ? "API key set" : "No API key"}
                    </span>
                  </div>

                  <div className="ops-kv-grid">
                    <div className="ops-kv-cell">
                      <span className="ops-kv-label">Requests</span>
                      <span className="ops-kv-val num">{curMonth.request_count}</span>
                    </div>
                    <div className="ops-kv-cell">
                      <span className="ops-kv-label">Month tokens</span>
                      <span className="ops-kv-val num">
                        {formatTokens(curMonth.total_tokens)}
                      </span>
                    </div>
                    <div className="ops-kv-cell">
                      <span className="ops-kv-label">All-time</span>
                      <span className="ops-kv-val num">
                        {formatUsd(spend.all_time.cost_usd)}
                      </span>
                    </div>
                  </div>

                  {curMonth.total_tokens > 0 && (
                    <div className="ops-token-bar num">
                      <span>In {formatTokens(curMonth.input_tokens)}</span>
                      <span>Out {formatTokens(curMonth.output_tokens)}</span>
                      <span>Cache R {formatTokens(curMonth.cache_read_tokens)}</span>
                      <span>Cache W {formatTokens(curMonth.cache_creation_tokens)}</span>
                    </div>
                  )}

                  {curMonth.by_model.length > 0 && (
                    <div className="ops-sublist">
                      <div className="ops-sublist-title">This month by model</div>
                      {curMonth.by_model.map((m) => (
                        <div key={m.model} className="ops-compact-row">
                          <span className="ops-compact-label">
                            {shortModelLabel(m.model)}
                          </span>
                          <span className="ops-compact-right num">
                            {m.request_count} req · {formatUsd(m.cost_usd)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  {spend.previous_months.length > 0 && (
                    <div className="ops-sublist">
                      <div className="ops-sublist-title">Previous months</div>
                      {spend.previous_months.map((pm) => (
                        <div key={pm.month} className="ops-compact-row">
                          <span className="ops-compact-label">{pm.label}</span>
                          <span className="ops-compact-right num">
                            {pm.request_count} req · {formatUsd(pm.cost_usd)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </details>

              {/* 4. Recent Sync History */}
              <details className="ops-section" open>
                <summary className="ops-section-summary">
                  <span className="ops-section-title">
                    <Clock size={14} />
                    Sync History
                  </span>
                  <span className="ops-summary-right">
                    {syncInfo.running ? (
                      <span className="ops-pill ok">Syncing</span>
                    ) : (
                      <span className="ops-summary-meta num">
                        {syncInfo.recent_runs.length} runs
                      </span>
                    )}
                    <ChevronDown size={14} className="ops-chevron" />
                  </span>
                </summary>

                <div className="ops-section-content">
                  <div className="ops-cron-grid">
                    {(
                      [
                        ["Last 2 PM", syncInfo.scheduled_summary.last_2pm],
                        ["Last 10 PM", syncInfo.scheduled_summary.last_10pm],
                      ] as const
                    ).map(([label, run]) => {
                      const dotClass = !run
                        ? "muted"
                        : run.status === "ok"
                          ? "ok"
                          : run.status === "partial"
                            ? "warn"
                            : "error";
                      return (
                        <div key={label} className="ops-cron-card">
                          <div className="ops-cron-head">
                            <span className={`status-dot ${dotClass}`} />
                            <span className="ops-kv-label">{label}</span>
                          </div>
                          <div className="ops-cron-val">
                            {run ? formatClockStamp(run.ran_at, syncInfo.tz) : "No runs yet"}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {syncInfo.recent_runs.length === 0 ? (
                    <div className="ops-footnote">No sync runs logged yet.</div>
                  ) : (
                    <div className="ops-sync-list">
                      {syncInfo.recent_runs.map((run) => {
                        const pillClass =
                          run.status === "ok"
                            ? "ok"
                            : run.status === "partial"
                              ? "warn"
                              : "error";
                        return (
                          <div key={run.id} className="ops-sync-item">
                            <div className="ops-sync-top">
                              <div className="ops-row-title-line">
                                <span className={`ops-pill ${pillClass}`}>
                                  {run.status}
                                </span>
                                <span className="ops-trigger-tag">
                                  {formatTriggerLabel(run, syncInfo.tz)}
                                </span>
                                {run.items_added > 0 && (
                                  <span className="ops-added-tag num">
                                    +{run.items_added} new
                                  </span>
                                )}
                              </div>
                              <span
                                className="ops-sync-time num"
                                title={formatClockStamp(run.ran_at, syncInfo.tz)}
                              >
                                {formatAgeAgo(run.ran_at)}
                              </span>
                            </div>
                            {run.details && (
                              <div className="ops-sync-details">{run.details}</div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </details>
            </>
          )}
        </div>
      </section>
    </div>
  );
}
