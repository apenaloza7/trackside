import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Activity, Dumbbell, MessageSquare, Moon, Sun } from "lucide-react";
import {
  fetchDashboard,
  triggerManualSync,
  type DashboardData,
  type HealthLevel,
} from "./api/client";
import { SyncButton } from "./components/SyncButton";
import { SystemStatusSheet } from "./components/SystemStatusSheet";
import { Coach } from "./pages/Coach";
import { Dashboard } from "./pages/Dashboard";
import { Workouts, prefetchWorkouts } from "./pages/Workouts";
import { formatRelativeTime } from "./utils/format";
import { useTheme } from "./utils/theme";

type Tab = "today" | "coach" | "workouts";

interface SyncBanner {
  tone: "ok" | "danger";
  text: string;
}

export function App() {
  const { theme, toggleTheme } = useTheme();
  const [tab, setTab] = useState<Tab>("today");
  const [coachMounted, setCoachMounted] = useState(false);
  const [dashboard, setDashboard] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [syncBanner, setSyncBanner] = useState<SyncBanner | null>(null);
  const [statusOpen, setStatusOpen] = useState(false);
  const [systemHealth, setSystemHealth] = useState<HealthLevel | null>(null);
  const tabScrollRef = useRef<Record<Tab, number>>({
    today: 0,
    coach: 0,
    workouts: 0,
  });

  const switchTab = useCallback(
    (next: Tab) => {
      if (next === tab) return;
      tabScrollRef.current[tab] = window.scrollY;
      if (next === "coach") {
        setCoachMounted(true);
      }
      setTab(next);
    },
    [tab]
  );

  useLayoutEffect(() => {
    if (tab !== "coach") {
      window.scrollTo(0, tabScrollRef.current[tab] ?? 0);
    }
  }, [tab]);

  const loadDashboard = useCallback(async () => {
    void prefetchWorkouts().catch(() => {
      // ignore prefetch errors; Workouts tab will retry on mount
    });
    try {
      const data = await fetchDashboard();
      setDashboard(data);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  useEffect(() => {
    if (!syncBanner || syncBanner.tone === "danger") return;
    const timer = window.setTimeout(() => setSyncBanner(null), 6000);
    return () => window.clearTimeout(timer);
  }, [syncBanner]);

  async function handleSync() {
    if (syncing) return;
    setSyncing(true);
    setSyncBanner(null);
    try {
      const run = await triggerManualSync();
      await loadDashboard();
      if (run.status === "error") {
        setSyncBanner({ tone: "danger", text: `Sync failed: ${run.details}` });
      } else {
        setSyncBanner({
          tone: "ok",
          text: run.details || `Sync finished (${run.items_added} new).`,
        });
      }
    } catch (err) {
      setSyncBanner({
        tone: "danger",
        text: err instanceof Error ? err.message : "Sync failed.",
      });
    } finally {
      setSyncing(false);
    }
  }

  const pendingCount = dashboard?.pending_workout_count ?? 0;

  const derivedHealth: HealthLevel | "muted" = systemHealth
    ? systemHealth
    : !dashboard
      ? "muted"
      : !dashboard.has_garmin_tokens || dashboard.last_sync?.status === "error"
        ? "error"
        : !dashboard.mcp_connected ||
            !dashboard.has_anthropic_key ||
            dashboard.last_sync?.status === "partial"
          ? "warn"
          : "ok";

  return (
    <div className="app-shell">
      {tab !== "coach" && (
        <header className="topbar">
          <div className="brand-group">
            <span className="brand-mark">Trackside</span>
            <span className="sync-stamp">
              {formatRelativeTime(dashboard?.last_sync?.ran_at)}
            </span>
          </div>
          <div className="topbar-actions">
            <button
              type="button"
              className="btn-icon"
              onClick={toggleTheme}
              aria-label={
                theme === "dark" ? "Switch to light mode" : "Switch to dark mode"
              }
              title={theme === "dark" ? "Light mode" : "Dark mode"}
            >
              {theme === "dark" ? (
                <Sun size={16} strokeWidth={1.75} />
              ) : (
                <Moon size={16} strokeWidth={1.75} />
              )}
            </button>
            <button
              type="button"
              className={`btn-status ${statusOpen ? "open" : ""}`}
              onClick={() => setStatusOpen((v) => !v)}
              aria-expanded={statusOpen}
              aria-label="Open System Status"
              title="System Status"
            >
              <span className={`status-dot ${derivedHealth}`} aria-hidden="true" />
              <span className="status-btn-label">Status</span>
            </button>
            <SyncButton syncing={syncing} onSync={handleSync} />
          </div>
        </header>
      )}

      <main className={`main-content ${tab === "coach" ? "chat-layout" : ""}`}>
        {tab === "today" && (
          <Dashboard
            data={dashboard}
            loading={loading}
            syncing={syncing}
            syncBanner={syncBanner}
            onDismissSyncBanner={() => setSyncBanner(null)}
            onSync={handleSync}
          />
        )}
        {coachMounted && (
          <div className="coach-tab-pane" hidden={tab !== "coach"}>
            <Coach
              isActive={tab === "coach"}
              onWorkoutChanged={loadDashboard}
              theme={theme}
              onToggleTheme={toggleTheme}
              onOpenStatus={() => setStatusOpen(true)}
              systemHealth={derivedHealth}
            />
          </div>
        )}
        {tab === "workouts" && (
          <Workouts
            onGoToCoach={() => switchTab("coach")}
            onWorkoutChanged={loadDashboard}
          />
        )}
      </main>

      <nav className="bottom-nav" aria-label="Primary navigation">
        <button
          type="button"
          className={`nav-item ${tab === "today" ? "active" : ""}`}
          aria-current={tab === "today" ? "page" : undefined}
          onClick={() => switchTab("today")}
        >
          <Activity size={18} strokeWidth={1.75} />
          <span>Today</span>
        </button>

        <button
          type="button"
          className={`nav-item ${tab === "coach" ? "active" : ""}`}
          aria-current={tab === "coach" ? "page" : undefined}
          onClick={() => switchTab("coach")}
        >
          <MessageSquare size={18} strokeWidth={1.75} />
          <span>Coach</span>
        </button>

        <button
          type="button"
          className={`nav-item ${tab === "workouts" ? "active" : ""}`}
          aria-current={tab === "workouts" ? "page" : undefined}
          onClick={() => switchTab("workouts")}
        >
          <Dumbbell size={18} strokeWidth={1.75} />
          <span>Workouts</span>
          {pendingCount > 0 && <span className="nav-badge num">{pendingCount}</span>}
        </button>
      </nav>

      <SystemStatusSheet
        open={statusOpen}
        onClose={() => setStatusOpen(false)}
        syncing={syncing}
        onStatusLoaded={setSystemHealth}
      />
    </div>
  );
}
