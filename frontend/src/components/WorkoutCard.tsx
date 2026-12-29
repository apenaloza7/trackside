import { useState } from "react";
import { Check, Code2, Send, Trash2 } from "lucide-react";
import {
  approveWorkout,
  rejectWorkout,
  updateWorkoutDraft,
  type WorkoutItem,
} from "../api/client";

interface WorkoutCardProps {
  workout: WorkoutItem;
  onUpdated: (workout: WorkoutItem) => void;
}

export function WorkoutCard({ workout, onUpdated }: WorkoutCardProps) {
  const [name, setName] = useState(workout.name);
  const [scheduledDate, setScheduledDate] = useState(workout.scheduled_date ?? "");
  const [showJson, setShowJson] = useState(false);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(workout.error_message);

  const isDraft = workout.status === "draft" || workout.status === "failed";

  async function handleApprove() {
    setBusy(true);
    setError(null);
    try {
      if (editing && (name !== workout.name || scheduledDate !== (workout.scheduled_date ?? ""))) {
        const resEdit = await updateWorkoutDraft(workout.id, {
          name: name.trim() || workout.name,
          scheduled_date: scheduledDate.trim() || null,
        });
        onUpdated(resEdit.workout);
      }
      const res = await approveWorkout(workout.id);
      onUpdated(res.workout);
      setEditing(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not push workout.");
    } finally {
      setBusy(false);
    }
  }

  async function handleReject() {
    setBusy(true);
    setError(null);
    try {
      const res = await rejectWorkout(workout.id);
      onUpdated(res.workout);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not discard draft.");
    } finally {
      setBusy(false);
    }
  }

  const statusText: Record<WorkoutItem["status"], string> = {
    draft: "Needs approval",
    approved: "Pushing",
    pushed: "On Garmin Connect",
    rejected: "Discarded",
    failed: "Push failed",
  };

  return (
    <article className={`workout-card ${isDraft ? "draft" : ""}`}>
      <div className="workout-card-head">
        <h3 className="workout-title">{workout.name}</h3>
        <span className={`status-tag ${workout.status}`}>{statusText[workout.status]}</span>
      </div>

      <p className="workout-desc">
        {workout.description || `Action: ${workout.tool_name}`}
        {workout.scheduled_date ? ` | Scheduled ${workout.scheduled_date}` : ""}
        {workout.garmin_id ? ` | Garmin ID ${workout.garmin_id}` : ""}
      </p>

      {editing && isDraft && (
        <div className="workout-edit-grid">
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Workout title"
            aria-label="Workout title"
          />
          <input
            type="date"
            value={scheduledDate}
            onChange={(e) => setScheduledDate(e.target.value)}
            aria-label="Scheduled date"
          />
        </div>
      )}

      {showJson && (
        <pre className="payload-pre">{JSON.stringify(workout.payload, null, 2)}</pre>
      )}

      {error && (
        <div className="notice-banner signal" style={{ marginBottom: 10 }}>
          {error}
        </div>
      )}

      <div className="workout-actions">
        {isDraft && (
          <>
            <button
              type="button"
              className="btn-signal"
              disabled={busy}
              onClick={handleApprove}
            >
              <Send size={14} />
              <span>{busy ? "Pushing" : "Push to watch"}</span>
            </button>
            <button
              type="button"
              className="btn-ghost"
              disabled={busy}
              onClick={() => setEditing((v) => !v)}
            >
              {editing ? "Done editing" : "Edit"}
            </button>
            <button
              type="button"
              className="btn-ghost"
              disabled={busy}
              onClick={handleReject}
            >
              <Trash2 size={14} />
              <span>Discard</span>
            </button>
          </>
        )}

        {workout.status === "pushed" && (
          <span className="section-meta" style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
            <Check size={14} color="#0F6B5E" />
            Watch pulls on next sync
          </span>
        )}

        <button
          type="button"
          className="btn-ghost"
          onClick={() => setShowJson((v) => !v)}
        >
          <Code2 size={14} />
          <span>{showJson ? "Hide payload" : "Payload"}</span>
        </button>
      </div>
    </article>
  );
}
