import { useCallback, useEffect, useState } from "react";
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
import { Workouts } from "./pages/Workouts";
import { formatRelativeTime } from "./utils/format";
import { useTheme } from "./utils/theme";

type Tab = "today" | "coach" | "workouts";

export function App() {
  const { theme, toggleTheme } = useTheme();
  const [tab, setTab] = useState<Tab>("today");
  const [dashboard, setDashboard] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  const [statusOpen, setStatusOpen] = useState(false);
  const [systemHealth, setSystemHealth] = useState<HealthLevel | null>(null);

  const loadDashboard = useCallback(async () => {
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

  async function handleSync() {
    if (syncing) return;
    setSyncing(true);
    setSyncMessage(null);
    try {
      const run = await triggerManualSync();
      await loadDashboard();
      setSyncMessage(
        run.status === "error"
          ? `Sync failed: ${run.details}`
          : run.details || `Sync finished (${run.items_added} new).`
      );
    } catch (err) {
      setSyncMessage(err instanceof Error ? err.message : "Sync failed.");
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
      <header className="topbar">
        <div className="brand-group">
          <span className="brand-mark">garminDash</span>
          <span className="sync-stamp">
            {formatRelativeTime(dashboard?.last_sync?.ran_at)}
          </span>
        </div>
        <div className="topbar-actions">
          <button
            type="button"
            className="btn-theme"
            onClick={toggleTheme}
            aria-label={
              theme === "dark" ? "Switch to light mode" : "Switch to dark mode"
            }
            title={theme === "dark" ? "Light mode" : "Dark mode"}
          >
            {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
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
            <span className="status-btn-label">Ops</span>
          </button>
          <SyncButton syncing={syncing} onSync={handleSync} />
        </div>
      </header>

      <main className={`main-content ${tab === "coach" ? "chat-layout" : ""}`}>
        {tab === "today" && (
          <Dashboard
            data={dashboard}
            loading={loading}
            syncing={syncing}
            syncMessage={syncMessage}
            onSync={handleSync}
          />
        )}
        {tab === "coach" && <Coach onWorkoutChanged={loadDashboard} />}
        {tab === "workouts" && (
          <Workouts
            onGoToCoach={() => setTab("coach")}
            onWorkoutChanged={loadDashboard}
          />
        )}
      </main>

      <nav className="bottom-nav" aria-label="Primary navigation">
        <button
          type="button"
          className={`nav-item ${tab === "today" ? "active" : ""}`}
          onClick={() => setTab("today")}
        >
          <Activity size={20} />
          <span>Today</span>
        </button>

        <button
          type="button"
          className={`nav-item ${tab === "coach" ? "active" : ""}`}
          onClick={() => setTab("coach")}
        >
          <MessageSquare size={20} />
          <span>Coach</span>
        </button>

        <button
          type="button"
          className={`nav-item ${tab === "workouts" ? "active" : ""}`}
          onClick={() => setTab("workouts")}
        >
          <Dumbbell size={20} />
          <span>Workouts</span>
          {pendingCount > 0 && <span className="nav-badge">{pendingCount}</span>}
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
