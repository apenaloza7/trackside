import { useEffect, useMemo, useState } from "react";
import {
  Calendar,
  Check,
  Code2,
  Pencil,
  Save,
  Send,
  Trash2,
  X,
} from "lucide-react";
import {
  approveWorkout,
  rejectWorkout,
  updateWorkoutDraft,
  type WorkoutItem,
} from "../api/client";
import { formatShortDate } from "../utils/format";
import { WorkoutStepEditor } from "./WorkoutStepEditor";

interface WorkoutCardProps {
  workout: WorkoutItem;
  onUpdated: (workout: WorkoutItem) => void;
}

export function WorkoutCard({ workout, onUpdated }: WorkoutCardProps) {
  const [name, setName] = useState(workout.name);
  const [description, setDescription] = useState(workout.description);
  const [scheduledDate, setScheduledDate] = useState(workout.scheduled_date ?? "");
  const [draftPayload, setDraftPayload] = useState<Record<string, unknown>>(
    workout.payload
  );
  const [showJson, setShowJson] = useState(false);
  const [editing, setEditing] = useState(false);
  const [busyMode, setBusyMode] = useState<null | "save" | "push" | "reject">(null);
  const [justSaved, setJustSaved] = useState(false);
  const [error, setError] = useState<string | null>(workout.error_message);

  const isDraft = workout.status === "draft" || workout.status === "failed";
  const busy = busyMode !== null;

  // Keep local state in sync when workout prop updates externally
  useEffect(() => {
    if (!editing) {
      setName(workout.name);
      setDescription(workout.description);
      setScheduledDate(workout.scheduled_date ?? "");
      setDraftPayload(workout.payload);
    }
    setError(workout.error_message);
  }, [workout, editing]);

  const hasChanges = useMemo(() => {
    const cleanName = name.trim() || workout.name;
    const cleanDate = scheduledDate.trim() || null;
    if (cleanName !== workout.name) return true;
    if (description.trim() !== workout.description.trim()) return true;
    if (cleanDate !== (workout.scheduled_date ?? null)) return true;
    return JSON.stringify(draftPayload) !== JSON.stringify(workout.payload);
  }, [name, description, scheduledDate, draftPayload, workout]);

  function resetDraft() {
    setName(workout.name);
    setDescription(workout.description);
    setScheduledDate(workout.scheduled_date ?? "");
    setDraftPayload(workout.payload);
    setEditing(false);
    setError(null);
  }

  async function persistEdits(): Promise<WorkoutItem> {
    const res = await updateWorkoutDraft(workout.id, {
      name: name.trim() || workout.name,
      description: description.trim(),
      scheduled_date: scheduledDate.trim() || null,
      payload: draftPayload,
    });
    onUpdated(res.workout);
    setName(res.workout.name);
    setDescription(res.workout.description);
    setScheduledDate(res.workout.scheduled_date ?? "");
    setDraftPayload(res.workout.payload);
    return res.workout;
  }

  async function handleSave() {
    setBusyMode("save");
    setError(null);
    try {
      await persistEdits();
      setEditing(false);
      setJustSaved(true);
      window.setTimeout(() => setJustSaved(false), 2000);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save draft edits.");
    } finally {
      setBusyMode(null);
    }
  }

  async function handleApprove() {
    setBusyMode("push");
    setError(null);
    try {
      if (hasChanges) {
        await persistEdits();
      }
      const res = await approveWorkout(workout.id);
      onUpdated(res.workout);
      setEditing(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not push workout.");
    } finally {
      setBusyMode(null);
    }
  }

  async function handleReject() {
    setBusyMode("reject");
    setError(null);
    try {
      const res = await rejectWorkout(workout.id);
      onUpdated(res.workout);
      setEditing(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not discard draft.");
    } finally {
      setBusyMode(null);
    }
  }

  const statusText: Record<WorkoutItem["status"], string> = {
    draft: "Needs approval",
    approved: "Pushing",
    pushed: "On Garmin Connect",
    rejected: "Discarded",
    failed: "Push failed",
  };

  const activeDate = editing ? scheduledDate : workout.scheduled_date ?? "";
  const shownPayload = editing ? draftPayload : workout.payload;

  return (
    <article className={`workout-card ${isDraft ? "draft" : ""}${editing ? " editing" : ""}`}>
      <div className="workout-card-head">
        <h3 className="workout-title">{editing ? name || workout.name : workout.name}</h3>
        <span className={`status-tag ${workout.status}`}>{statusText[workout.status]}</span>
      </div>

      <div className="workout-meta-strip">
        {activeDate ? (
          <span className="workout-date-chip">
            <Calendar size={12} />
            <span>{formatShortDate(activeDate)}</span>
            <span className="num muted">({activeDate})</span>
          </span>
        ) : (
          isDraft && (
            <span className="workout-date-chip unscheduled">
              <Calendar size={12} />
              <span>Unscheduled</span>
            </span>
          )
        )}

        {workout.garmin_id && (
          <span className="workout-meta-pill num">ID {workout.garmin_id}</span>
        )}

        {hasChanges && editing && (
          <span className="workout-dirty-pill">Unsaved edits</span>
        )}

        {justSaved && !editing && (
          <span className="workout-saved-pill">
            <Check size={12} />
            Saved
          </span>
        )}
      </div>

      {!editing && (workout.description || workout.tool_name) && (
        <p className="workout-desc">
          {workout.description || `Action: ${workout.tool_name}`}
        </p>
      )}

      {editing && isDraft && (
        <div className="workout-edit-grid">
          <label className="workout-field">
            <span className="workout-field-label">Title</span>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Workout title"
              aria-label="Workout title"
            />
          </label>

          <label className="workout-field">
            <span className="workout-field-label">Description</span>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Optional notes or summary"
              aria-label="Workout description"
            />
          </label>

          <div className="workout-field">
            <span className="workout-field-label">Scheduled date</span>
            <div className="workout-date-input-row">
              <input
                type="date"
                value={scheduledDate}
                onChange={(e) => setScheduledDate(e.target.value)}
                aria-label="Scheduled date"
              />
              {scheduledDate && (
                <button
                  type="button"
                  className="btn-icon-clear"
                  onClick={() => setScheduledDate("")}
                  aria-label="Clear scheduled date"
                  title="Clear scheduled date"
                >
                  <X size={14} />
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      <WorkoutStepEditor
        toolName={workout.tool_name}
        payload={shownPayload}
        editing={editing && isDraft}
        onChangePayload={setDraftPayload}
      />

      {showJson && (
        <pre className="payload-pre">{JSON.stringify(shownPayload, null, 2)}</pre>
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
              <span>{busyMode === "push" ? "Pushing..." : "Push to watch"}</span>
            </button>

            {editing ? (
              <>
                {hasChanges && (
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={busy}
                    onClick={handleSave}
                  >
                    <Save size={14} />
                    <span>{busyMode === "save" ? "Saving..." : "Save"}</span>
                  </button>
                )}
                <button
                  type="button"
                  className="btn-ghost"
                  disabled={busy}
                  onClick={resetDraft}
                >
                  {hasChanges ? "Cancel" : "Done"}
                </button>
              </>
            ) : (
              <button
                type="button"
                className="btn-ghost"
                disabled={busy}
                onClick={() => setEditing(true)}
              >
                <Pencil size={13} />
                <span>Edit</span>
              </button>
            )}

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
          <span
            className="section-meta"
            style={{ display: "inline-flex", alignItems: "center", gap: 5 }}
          >
            <Check size={14} color="var(--pine)" />
            Watch pulls on next sync
          </span>
        )}

        <button
          type="button"
          className="btn-ghost workout-json-toggle"
          onClick={() => setShowJson((v) => !v)}
        >
          <Code2 size={13} />
          <span>{showJson ? "Hide JSON" : "Raw JSON"}</span>
        </button>
      </div>
    </article>
  );
}
