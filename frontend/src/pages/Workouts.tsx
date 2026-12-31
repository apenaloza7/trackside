import { useEffect, useState } from "react";
import { fetchWorkouts, type WorkoutItem } from "../api/client";
import { WorkoutCard } from "../components/WorkoutCard";

interface WorkoutsProps {
  onGoToCoach: () => void;
  onWorkoutChanged: () => void;
}

let cachedWorkouts: WorkoutItem[] | null = null;
let inflightWorkouts: Promise<WorkoutItem[]> | null = null;

export function prefetchWorkouts(): Promise<WorkoutItem[]> {
  if (!inflightWorkouts) {
    inflightWorkouts = fetchWorkouts()
      .then((res) => {
        cachedWorkouts = res.workouts;
        return res.workouts;
      })
      .finally(() => {
        inflightWorkouts = null;
      });
  }
  return inflightWorkouts;
}

export function Workouts({ onGoToCoach, onWorkoutChanged }: WorkoutsProps) {
  const [items, setItems] = useState<WorkoutItem[]>(() => cachedWorkouts ?? []);
  const [loaded, setLoaded] = useState(() => cachedWorkouts !== null);
  const [showSlowLoading, setShowSlowLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const req = inflightWorkouts ?? prefetchWorkouts();
    req
      .then((workouts) => {
        if (cancelled) return;
        setItems(workouts);
        setLoaded(true);
      })
      .catch(() => {
        if (cancelled) return;
        setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (loaded) {
      setShowSlowLoading(false);
      return;
    }
    const timer = window.setTimeout(() => setShowSlowLoading(true), 250);
    return () => window.clearTimeout(timer);
  }, [loaded]);

  function handleUpdated(updated: WorkoutItem) {
    setItems((prev) => {
      const next = prev.map((w) => (w.id === updated.id ? updated : w));
      cachedWorkouts = next;
      return next;
    });
    onWorkoutChanged();
  }

  const pending = items.filter((w) => w.status === "draft" || w.status === "failed");
  const history = items.filter((w) => w.status !== "draft" && w.status !== "failed");

  if (!loaded) {
    if (!showSlowLoading) return null;
    return (
      <div className="empty-state">
        <h3>Loading workouts</h3>
        <p>Checking saved workout drafts and watch pushes.</p>
      </div>
    );
  }

  if (items.length === 0) {
    return (
      <div className="empty-state">
        <h3>No workouts queued</h3>
        <p>
          Ask Coach to build a session. Drafts land here so you can adjust steps,
          targets, or dates before pushing to your watch.
        </p>
        <button type="button" className="btn btn-primary" onClick={onGoToCoach}>
          Open Coach
        </button>
      </div>
    );
  }

  return (
    <div>
      {pending.length > 0 && (
        <section>
          <div className="section-header">
            <h2>Awaiting approval</h2>
            <span className="section-meta num">{pending.length}</span>
          </div>
          <div className="card-stack">
            {pending.map((wk) => (
              <WorkoutCard
                key={wk.id}
                workout={wk}
                onUpdated={handleUpdated}
                collapsible
                defaultExpanded={false}
              />
            ))}
          </div>
        </section>
      )}

      {history.length > 0 && (
        <section className={pending.length > 0 ? "section-block" : ""}>
          <div className="section-header">
            <h2>History</h2>
            <span className="section-meta num">{history.length}</span>
          </div>
          <div className="card-stack">
            {history.map((wk) => (
              <WorkoutCard
                key={wk.id}
                workout={wk}
                onUpdated={handleUpdated}
                collapsible
                defaultExpanded={false}
              />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
