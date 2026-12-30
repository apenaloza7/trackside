import { useEffect, useId, useMemo, useState } from "react";
import {
  Calendar,
  Check,
  ChevronDown,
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
import { formatLongDate } from "../utils/format";
import {
  formatSummaryTotals,
  parseWorkoutPayload,
} from "../utils/workoutSteps";
import { WorkoutStepEditor } from "./WorkoutStepEditor";

interface WorkoutCardProps {
  workout: WorkoutItem;
  onUpdated: (workout: WorkoutItem) => void;
  collapsible?: boolean;
  defaultExpanded?: boolean;
}

export function WorkoutCard({
  workout,
  onUpdated,
  collapsible = false,
  defaultExpanded = true,
}: WorkoutCardProps) {
  const detailsId = useId();
  const [expanded, setExpanded] = useState(!collapsible || defaultExpanded);
  const [name, setName] = useState(workout.name);
  const [description, setDescription] = useState(workout.description);
  const [scheduledDate, setScheduledDate] = useState(workout.scheduled_date ?? "");
  const [draftPayload, setDraftPayload] = useState<Record<string, unknown>>(
    workout.payload
  );
  const [showJson, setShowJson] = useState(false);
  const [editing, setEditing] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [busyMode, setBusyMode] = useState<null | "save" | "push" | "reject">(null);
  const [justSaved, setJustSaved] = useState(false);
  const [error, setError] = useState<string | null>(workout.error_message);

  const isDraft = workout.status === "draft" || workout.status === "failed";
  const busy = busyMode !== null;
  const isExpanded = !collapsible || expanded;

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
    setConfirmDiscard(false);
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
    setConfirmDiscard(false);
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
      setConfirmDiscard(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not discard draft.");
    } finally {
      setBusyMode(null);
    }
  }

  const statusMeta: Record<WorkoutItem["status"], { label: string; tone: string }> = {
    draft: { label: "Needs approval", tone: "telemetry" },
    approved: { label: "Pushing", tone: "telemetry" },
    pushed: { label: "On Garmin Connect", tone: "ok" },
    rejected: { label: "Discarded", tone: "" },
    failed: { label: "Push failed", tone: "danger" },
  };

  const activeDate = editing ? scheduledDate : workout.scheduled_date ?? "";
  const shownPayload = editing ? draftPayload : workout.payload;
  const statusInfo = statusMeta[workout.status];

  const parsedCompact = useMemo(() => {
    if (!collapsible) return null;
    const parsed = parseWorkoutPayload(workout.tool_name, shownPayload);
    return {
      sportLabel: parsed.sportLabel,
      totalChips: formatSummaryTotals(parsed.summary),
      totalSteps: parsed.summary.totalSteps,
    };
  }, [collapsible, workout.tool_name, shownPayload]);

  const cardBody = (
    <>
      {!editing && workout.description && (
        <p className="workout-desc">{workout.description}</p>
      )}

      {editing && isDraft && (
        <div className="workout-edit-grid">
          <label className="workout-field">
            <span className="workout-field-label">Title</span>
            <input
              type="text"
              className="field-input field-input-sm"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Workout title"
              aria-label="Workout title"
            />
          </label>

          <label className="workout-field">
            <span className="workout-field-label">Notes</span>
            <input
              type="text"
              className="field-input field-input-sm"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Optional summary"
              aria-label="Workout description"
            />
          </label>

          <div className="workout-field">
            <span className="workout-field-label">Scheduled date</span>
            <div className="workout-date-input-row">
              <input
                type="date"
                className="field-input field-input-sm"
                value={scheduledDate}
                onChange={(e) => setScheduledDate(e.target.value)}
                aria-label="Scheduled date"
              />
              {scheduledDate && (
                <button
                  type="button"
                  className="btn-icon"
                  onClick={() => setScheduledDate("")}
                  aria-label="Clear scheduled date"
                  title="Clear scheduled date"
                >
                  <X size={14} strokeWidth={1.75} />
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
        hideSummaryBar={collapsible}
        onChangePayload={setDraftPayload}
      />

      {showJson && (
        <pre className="payload-pre">{JSON.stringify(shownPayload, null, 2)}</pre>
      )}

      {error && (
        <div className="notice-banner danger workout-error-banner">
          <span>{error}</span>
        </div>
      )}

      {isDraft ? (
        confirmDiscard ? (
          <div className="workout-actions">
            <div className="workout-discard-bar" role="region" aria-label="Confirm discard">
              <span className="workout-discard-prompt">Discard this draft?</span>
              <div className="workout-discard-actions">
                <button
                  type="button"
                  className="btn btn-secondary workout-action-btn workout-discard-cancel"
                  disabled={busy}
                  onClick={() => setConfirmDiscard(false)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn btn-danger workout-action-btn workout-discard-confirm"
                  disabled={busy}
                  onClick={handleReject}
                >
                  {busyMode === "reject" ? "Discarding..." : "Confirm discard"}
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div
            className={`workout-actions workout-actions-draft${editing ? " is-editing" : ""}`}
          >
            <button
              type="button"
              className="btn btn-primary workout-primary-cta"
              disabled={busy}
              onClick={handleApprove}
            >
              <Send size={15} strokeWidth={2} />
              <span>{busyMode === "push" ? "Pushing..." : "Push to watch"}</span>
            </button>

            <div className="workout-secondary-bar">
              <div className="workout-secondary-left">
                {editing ? (
                  <>
                    {hasChanges && (
                      <button
                        type="button"
                        className="btn btn-secondary workout-action-btn"
                        disabled={busy}
                        onClick={handleSave}
                      >
                        <Save size={14} strokeWidth={1.75} />
                        <span>{busyMode === "save" ? "Saving..." : "Save"}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-ghost workout-action-btn"
                      disabled={busy}
                      onClick={resetDraft}
                    >
                      {hasChanges ? "Cancel" : "Done"}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="btn btn-secondary workout-action-btn"
                    disabled={busy}
                    onClick={() => {
                      setConfirmDiscard(false);
                      setEditing(true);
                    }}
                  >
                    <Pencil size={14} strokeWidth={1.75} />
                    <span>Edit</span>
                  </button>
                )}

                <button
                  type="button"
                  className="btn btn-danger-ghost workout-action-btn workout-discard-btn"
                  disabled={busy}
                  onClick={() => setConfirmDiscard(true)}
                >
                  <Trash2 size={14} strokeWidth={1.75} />
                  <span>Discard</span>
                </button>
              </div>

              <button
                type="button"
                className={`btn-icon btn-icon-ghost workout-json-btn${showJson ? " active" : ""}`}
                onClick={() => setShowJson((v) => !v)}
                aria-expanded={showJson}
                aria-label={showJson ? "Hide raw JSON" : "Inspect raw JSON"}
                title={showJson ? "Hide JSON" : "Inspect JSON"}
              >
                <Code2 size={16} strokeWidth={1.75} />
              </button>
            </div>
          </div>
        )
      ) : (
        <div className="workout-actions workout-actions-readonly">
          <button
            type="button"
            className={`btn btn-ghost workout-inspect-btn${showJson ? " active" : ""}`}
            onClick={() => setShowJson((v) => !v)}
            aria-expanded={showJson}
            aria-label={showJson ? "Hide raw JSON" : "Inspect raw JSON"}
          >
            <Code2 size={15} strokeWidth={1.75} />
            <span>{showJson ? "Hide payload" : "Inspect payload"}</span>
          </button>
        </div>
      )}
    </>
  );

  if (collapsible) {
    return (
      <article
        className={`workout-card workout-card-collapsible${isExpanded ? " is-expanded" : ""}`}
      >
        <button
          type="button"
          className="workout-collapse-trigger"
          aria-expanded={isExpanded}
          aria-controls={detailsId}
          onClick={() => setExpanded((v) => !v)}
        >
          <div className="workout-card-head">
            <h3 className="workout-title">
              {editing ? name || workout.name : workout.name}
            </h3>
            <span className="workout-head-right">
              <span className={`pill workout-status-pill ${statusInfo.tone}`.trim()}>
                {statusInfo.label}
              </span>
              <ChevronDown
                size={16}
                strokeWidth={2}
                className="workout-chevron"
                aria-hidden="true"
              />
            </span>
          </div>

          <div className="workout-compact-meta num">
            {activeDate ? (
              <span className="workout-compact-item is-scheduled">
                <Calendar size={13} strokeWidth={1.85} aria-hidden="true" />
                <span>{formatLongDate(activeDate)}</span>
              </span>
            ) : (
              isDraft && (
                <span className="workout-compact-item muted">
                  <Calendar size={13} strokeWidth={1.85} aria-hidden="true" />
                  <span>Unscheduled</span>
                </span>
              )
            )}

            {parsedCompact?.sportLabel && (
              <span className="workout-compact-item strong">
                {parsedCompact.sportLabel}
              </span>
            )}

            {parsedCompact?.totalChips.map((chip, idx) => (
              <span key={idx} className="workout-compact-item">
                {chip}
              </span>
            ))}

            {parsedCompact && parsedCompact.totalSteps > 0 && (
              <span className="workout-compact-item muted">
                {parsedCompact.totalSteps}{" "}
                {parsedCompact.totalSteps === 1 ? "step" : "steps"}
              </span>
            )}

            {hasChanges && editing && (
              <span className="pill warn workout-compact-badge">Unsaved</span>
            )}

            {justSaved && !editing && (
              <span className="pill ok workout-compact-badge">
                <Check size={12} strokeWidth={2} aria-hidden="true" />
                <span>Saved</span>
              </span>
            )}
          </div>
        </button>

        {isExpanded && (
          <div id={detailsId} className="workout-collapse-body">
            {cardBody}
          </div>
        )}
      </article>
    );
  }

  return (
    <article className="workout-card">
      <div className="workout-card-head">
        <h3 className="workout-title">{editing ? name || workout.name : workout.name}</h3>
        <span className={`pill workout-status-pill ${statusInfo.tone}`.trim()}>
          {statusInfo.label}
        </span>
      </div>

      <div className="workout-meta-strip">
        {activeDate ? (
          <span className="pill ok">
            <Calendar size={14} strokeWidth={1.75} />
            <span>{formatLongDate(activeDate)}</span>
          </span>
        ) : (
          isDraft && (
            <span className="pill">
              <Calendar size={14} strokeWidth={1.75} />
              <span>Unscheduled</span>
            </span>
          )
        )}

        {hasChanges && editing && <span className="pill warn">Unsaved edits</span>}

        {justSaved && !editing && (
          <span className="pill ok">
            <Check size={14} strokeWidth={1.75} />
            <span>Saved</span>
          </span>
        )}
      </div>

      {cardBody}
    </article>
  );
}
