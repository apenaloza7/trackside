import { useEffect, useState } from "react";
import { fetchWorkouts, type WorkoutItem } from "../api/client";
import { WorkoutCard } from "../components/WorkoutCard";

interface WorkoutsProps {
  onGoToCoach: () => void;
  onWorkoutChanged: () => void;
}

export function Workouts({ onGoToCoach, onWorkoutChanged }: WorkoutsProps) {
  const [items, setItems] = useState<WorkoutItem[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetchWorkouts()
      .then((res) => setItems(res.workouts))
      .finally(() => setLoading(false));
  }, []);

  function handleUpdated(updated: WorkoutItem) {
    setItems((prev) => prev.map((w) => (w.id === updated.id ? updated : w)));
    onWorkoutChanged();
  }

  const pending = items.filter((w) => w.status === "draft" || w.status === "failed");
  const history = items.filter((w) => w.status !== "draft" && w.status !== "failed");

  if (loading) {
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
