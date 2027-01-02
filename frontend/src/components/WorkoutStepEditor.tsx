import { useEffect, useRef, useState } from "react";
import { Minus, Plus, Repeat } from "lucide-react";
import {
  applyRepeatCountEdit,
  applyStepDurationEdit,
  applyStepTargetEdit,
  baseValueToUnitDisplay,
  formatPaceSec,
  formatStepDuration,
  formatSummaryTotals,
  formatTargetBadge,
  parsePaceStr,
  parseWorkoutPayload,
  unitValueToBase,
  type DurationUnit,
  type NormalizedRepeatGroup,
  type NormalizedStep,
  type NormalizedTarget,
  type TargetKind,
} from "../utils/workoutSteps";

interface WorkoutStepEditorProps {
  toolName: string;
  payload: Record<string, unknown>;
  editing: boolean;
  hideSummaryBar?: boolean;
  onChangePayload: (nextPayload: Record<string, unknown>) => void;
}

const UNIT_LABELS: Record<DurationUnit, string> = {
  min: "min",
  sec: "sec",
  m: "m",
  km: "km",
  mi: "mi",
  reps: "reps",
  open: "Open",
};

const TARGET_LABELS: Record<TargetKind, string> = {
  none: "No target",
  hr_zone: "HR Zone",
  hr_range: "HR bpm",
  pace_range: "Pace /mi",
  power_zone: "Power Zone",
  power_range: "Power W",
};

type FocusableField =
  | "dur"
  | "hrMin"
  | "hrMax"
  | "paceFast"
  | "paceSlow"
  | "pwrMin"
  | "pwrMax";

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) {
    return false;
  }
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  const recA = a as Record<string, unknown>;
  const recB = b as Record<string, unknown>;
  const keysA = Object.keys(recA);
  const keysB = Object.keys(recB);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(recB, key)) return false;
    if (!deepEqual(recA[key], recB[key])) return false;
  }
  return true;
}

interface StepRowProps {
  step: NormalizedStep;
  editing: boolean;
  syncVersion: number;
  nested?: boolean;
  onDurationChange: (
    stepId: string,
    durationKind: NormalizedStep["durationKind"],
    valueBase: number | null
  ) => void;
  onTargetChange: (stepId: string, target: NormalizedTarget) => void;
}

function StepRow({
  step,
  editing,
  syncVersion,
  nested = false,
  onDurationChange,
  onTargetChange,
}: StepRowProps) {
  const [unit, setUnit] = useState<DurationUnit>(step.preferredUnit);
  const [durInput, setDurInput] = useState<string>(
    baseValueToUnitDisplay(step.durationKind, step.durationValue, step.preferredUnit)
  );
  const [hrMinInput, setHrMinInput] = useState<string>(
    step.target.kind === "hr_range" && step.target.min != null
      ? String(step.target.min)
      : "145"
  );
  const [hrMaxInput, setHrMaxInput] = useState<string>(
    step.target.kind === "hr_range" && step.target.max != null
      ? String(step.target.max)
      : "165"
  );
  const [paceFastInput, setPaceFastInput] = useState<string>(
    step.target.kind === "pace_range" && step.target.min != null
      ? formatPaceSec(step.target.min)
      : "7:30"
  );
  const [paceSlowInput, setPaceSlowInput] = useState<string>(
    step.target.kind === "pace_range" && step.target.max != null
      ? formatPaceSec(step.target.max)
      : "8:00"
  );
  const [pwrMinInput, setPwrMinInput] = useState<string>(
    step.target.kind === "power_range" && step.target.min != null
      ? String(step.target.min)
      : "180"
  );
  const [pwrMaxInput, setPwrMaxInput] = useState<string>(
    step.target.kind === "power_range" && step.target.max != null
      ? String(step.target.max)
      : "220"
  );

  const focusedFieldRef = useRef<FocusableField | null>(null);
  const lastSyncedRef = useRef<{ stepId: string; syncVersion: number }>({
    stepId: step.id,
    syncVersion,
  });

  // Sync local input buffers only on step identity change or external/edit-session reset,
  // never on echoes of the user's own onChange edits or on an actively focused field.
  useEffect(() => {
    if (!editing) {
      focusedFieldRef.current = null;
    }
    if (
      lastSyncedRef.current.stepId === step.id &&
      lastSyncedRef.current.syncVersion === syncVersion
    ) {
      return;
    }
    const stepChanged = lastSyncedRef.current.stepId !== step.id;
    lastSyncedRef.current = { stepId: step.id, syncVersion };

    const activeField = editing && !stepChanged ? focusedFieldRef.current : null;

    if (activeField !== "dur") {
      setUnit(step.preferredUnit);
      setDurInput(
        baseValueToUnitDisplay(step.durationKind, step.durationValue, step.preferredUnit)
      );
    }
    if (step.target.kind === "hr_range") {
      if (activeField !== "hrMin" && step.target.min != null) {
        setHrMinInput(String(step.target.min));
      }
      if (activeField !== "hrMax" && step.target.max != null) {
        setHrMaxInput(String(step.target.max));
      }
    } else if (step.target.kind === "pace_range") {
      if (activeField !== "paceFast" && step.target.min != null) {
        setPaceFastInput(formatPaceSec(step.target.min));
      }
      if (activeField !== "paceSlow" && step.target.max != null) {
        setPaceSlowInput(formatPaceSec(step.target.max));
      }
    } else if (step.target.kind === "power_range") {
      if (activeField !== "pwrMin" && step.target.min != null) {
        setPwrMinInput(String(step.target.min));
      }
      if (activeField !== "pwrMax" && step.target.max != null) {
        setPwrMaxInput(String(step.target.max));
      }
    }
  }, [step, editing, syncVersion]);

  const targetBadge = formatTargetBadge(step.target);
  const durationBadge = formatStepDuration(step.durationKind, step.durationValue);
  const canEditAny = editing && (step.edit.canEditDuration || step.edit.canEditTarget);

  function commitDuration(nextUnit: DurationUnit, rawStr: string, allowZero = false) {
    if (nextUnit === "open") {
      onDurationChange(step.id, "open", null);
      return;
    }
    if (!rawStr.trim()) return;
    const num = Number(rawStr);
    if (!Number.isFinite(num)) return;
    if (allowZero ? num < 0 : num <= 0) return;
    const { durationKind, valueBase } = unitValueToBase(nextUnit, num);
    onDurationChange(step.id, durationKind, valueBase);
  }

  function handleUnitChange(nextUnit: DurationUnit) {
    setUnit(nextUnit);
    if (nextUnit === "open") {
      setDurInput("");
      onDurationChange(step.id, "open", null);
      return;
    }
    const parsed = Number(durInput);
    const fallbackNum =
      Number.isFinite(parsed) && parsed > 0
        ? parsed
        : nextUnit === "min"
          ? 5
          : nextUnit === "sec"
            ? 60
            : nextUnit === "km"
              ? 1
              : nextUnit === "mi"
                ? 1
                : nextUnit === "reps"
                  ? 10
                  : 400;
    const nextStr = String(fallbackNum);
    setDurInput(nextStr);
    commitDuration(nextUnit, nextStr);
  }

  function handleTargetKindChange(nextKind: TargetKind) {
    if (nextKind === "none") {
      onTargetChange(step.id, { kind: "none" });
    } else if (nextKind === "hr_zone") {
      onTargetChange(step.id, { kind: "hr_zone", zone: step.target.zone ?? 3 });
    } else if (nextKind === "hr_range") {
      const low = Number(hrMinInput) || 145;
      const high = Math.max(low + 5, Number(hrMaxInput) || 165);
      setHrMinInput(String(low));
      setHrMaxInput(String(high));
      onTargetChange(step.id, { kind: "hr_range", min: low, max: high });
    } else if (nextKind === "pace_range") {
      const fast = parsePaceStr(paceFastInput) ?? 450;
      const slow = Math.max(fast + 15, parsePaceStr(paceSlowInput) ?? 480);
      setPaceFastInput(formatPaceSec(fast));
      setPaceSlowInput(formatPaceSec(slow));
      onTargetChange(step.id, { kind: "pace_range", min: fast, max: slow });
    } else if (nextKind === "power_zone") {
      onTargetChange(step.id, { kind: "power_zone", zone: step.target.zone ?? 3 });
    } else if (nextKind === "power_range") {
      const low = Number(pwrMinInput) || 180;
      const high = Math.max(low + 10, Number(pwrMaxInput) || 220);
      setPwrMinInput(String(low));
      setPwrMaxInput(String(high));
      onTargetChange(step.id, { kind: "power_range", min: low, max: high });
    }
  }

  function commitHrRange(rawMin: string, rawMax: string) {
    const low = Number(rawMin);
    const high = Number(rawMax);
    if (!Number.isFinite(low) || !Number.isFinite(high)) return;
    if (low >= 60 && high > low && high <= 230) {
      onTargetChange(step.id, { kind: "hr_range", min: Math.round(low), max: Math.round(high) });
    }
  }

  function commitPaceRange(
    rawFast: string,
    rawSlow: string,
    allowBareMinutes = false
  ) {
    const opts = allowBareMinutes
      ? undefined
      : { allowBareMinutes: false, requireTwoDigitSeconds: true };
    const fast = parsePaceStr(rawFast, opts);
    const slow = parsePaceStr(rawSlow, opts);
    if (fast == null || slow == null) return;
    onTargetChange(step.id, {
      kind: "pace_range",
      min: Math.min(fast, slow),
      max: Math.max(fast, slow),
    });
  }

  function commitPowerRange(rawMin: string, rawMax: string) {
    const low = Number(rawMin);
    const high = Number(rawMax);
    if (!Number.isFinite(low) || !Number.isFinite(high)) return;
    if (low >= 40 && high > low) {
      onTargetChange(step.id, { kind: "power_range", min: Math.round(low), max: Math.round(high) });
    }
  }

  return (
    <div className={`step-block step-kind-${step.kind}${nested ? " nested" : ""}`}>
      <div className="step-main-row">
        <div className="step-title-col">
          <span className={`step-kind-pill ${step.kind}`}>{step.label}</span>
          {step.note && !editing && <span className="step-note">{step.note}</span>}
        </div>
        <div className="step-metrics-col">
          <span className="step-duration-chip num">{durationBadge}</span>
          {targetBadge && <span className="step-target-chip num">{targetBadge}</span>}
        </div>
      </div>

      {canEditAny && (
        <div className="step-edit-panel">
          {step.edit.canEditDuration && (
            <div className="step-edit-row">
              <span className="step-edit-label">Length</span>
              <div className="step-edit-controls">
                {unit !== "open" && (
                  <input
                    type="number"
                    inputMode="decimal"
                    min={0}
                    step={unit === "km" || unit === "mi" ? "0.1" : "1"}
                    className="step-input-num num"
                    value={durInput}
                    aria-label={`${step.label} duration`}
                    onFocus={() => {
                      focusedFieldRef.current = "dur";
                    }}
                    onChange={(e) => {
                      setDurInput(e.target.value);
                      commitDuration(unit, e.target.value, false);
                    }}
                    onBlur={() => {
                      if (focusedFieldRef.current === "dur") focusedFieldRef.current = null;
                      commitDuration(unit, durInput, true);
                    }}
                  />
                )}
                {step.edit.allowedDurationUnits.length > 1 ? (
                  <select
                    className="step-select"
                    value={unit}
                    aria-label={`${step.label} unit`}
                    onChange={(e) => handleUnitChange(e.target.value as DurationUnit)}
                  >
                    {step.edit.allowedDurationUnits.map((u) => (
                      <option key={u} value={u}>
                        {UNIT_LABELS[u]}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="step-unit-fixed">{UNIT_LABELS[unit]}</span>
                )}
              </div>
            </div>
          )}

          {step.edit.canEditTarget && (
            <div className="step-edit-row">
              <span className="step-edit-label">Target</span>
              <div className="step-edit-controls target-controls">
                {step.edit.allowedTargetKinds.length > 1 && (
                  <select
                    className="step-select"
                    value={step.target.kind}
                    aria-label={`${step.label} target type`}
                    onChange={(e) => handleTargetKindChange(e.target.value as TargetKind)}
                  >
                    {step.edit.allowedTargetKinds.map((tk) => (
                      <option key={tk} value={tk}>
                        {TARGET_LABELS[tk]}
                      </option>
                    ))}
                  </select>
                )}

                {step.target.kind === "hr_zone" && (
                  <div className="zone-pills" role="group" aria-label="Heart rate zone">
                    {[1, 2, 3, 4, 5].map((z) => (
                      <button
                        key={z}
                        type="button"
                        className={`zone-pill num${step.target.zone === z ? " active" : ""}`}
                        onClick={() => onTargetChange(step.id, { kind: "hr_zone", zone: z })}
                      >
                        Z{z}
                      </button>
                    ))}
                  </div>
                )}

                {step.target.kind === "power_zone" && (
                  <div className="zone-pills" role="group" aria-label="Power zone">
                    {[1, 2, 3, 4, 5, 6, 7].map((z) => (
                      <button
                        key={z}
                        type="button"
                        className={`zone-pill num${step.target.zone === z ? " active" : ""}`}
                        onClick={() => onTargetChange(step.id, { kind: "power_zone", zone: z })}
                      >
                        Z{z}
                      </button>
                    ))}
                  </div>
                )}

                {step.target.kind === "hr_range" && (
                  <div className="range-inputs">
                    <input
                      type="number"
                      inputMode="numeric"
                      min={60}
                      max={220}
                      className="step-input-sm num"
                      value={hrMinInput}
                      aria-label="Min HR bpm"
                      onFocus={() => {
                        focusedFieldRef.current = "hrMin";
                      }}
                      onChange={(e) => {
                        setHrMinInput(e.target.value);
                        commitHrRange(e.target.value, hrMaxInput);
                      }}
                      onBlur={() => {
                        if (focusedFieldRef.current === "hrMin") focusedFieldRef.current = null;
                      }}
                    />
                    <span className="range-dash">–</span>
                    <input
                      type="number"
                      inputMode="numeric"
                      min={65}
                      max={230}
                      className="step-input-sm num"
                      value={hrMaxInput}
                      aria-label="Max HR bpm"
                      onFocus={() => {
                        focusedFieldRef.current = "hrMax";
                      }}
                      onChange={(e) => {
                        setHrMaxInput(e.target.value);
                        commitHrRange(hrMinInput, e.target.value);
                      }}
                      onBlur={() => {
                        if (focusedFieldRef.current === "hrMax") focusedFieldRef.current = null;
                      }}
                    />
                    <span className="step-unit-fixed">bpm</span>
                  </div>
                )}

                {step.target.kind === "pace_range" && (
                  <div className="range-inputs">
                    <input
                      type="text"
                      inputMode="text"
                      className="step-input-sm num"
                      value={paceFastInput}
                      placeholder="7:20"
                      aria-label="Fast pace min/mi"
                      onFocus={() => {
                        focusedFieldRef.current = "paceFast";
                      }}
                      onChange={(e) => {
                        setPaceFastInput(e.target.value);
                        commitPaceRange(e.target.value, paceSlowInput, false);
                      }}
                      onBlur={() => {
                        if (focusedFieldRef.current === "paceFast") focusedFieldRef.current = null;
                        const parsed = parsePaceStr(paceFastInput);
                        if (parsed != null) {
                          const formatted = formatPaceSec(parsed);
                          setPaceFastInput(formatted);
                          commitPaceRange(formatted, paceSlowInput, true);
                        }
                      }}
                    />
                    <span className="range-dash">–</span>
                    <input
                      type="text"
                      inputMode="text"
                      className="step-input-sm num"
                      value={paceSlowInput}
                      placeholder="7:45"
                      aria-label="Slow pace min/mi"
                      onFocus={() => {
                        focusedFieldRef.current = "paceSlow";
                      }}
                      onChange={(e) => {
                        setPaceSlowInput(e.target.value);
                        commitPaceRange(paceFastInput, e.target.value, false);
                      }}
                      onBlur={() => {
                        if (focusedFieldRef.current === "paceSlow") focusedFieldRef.current = null;
                        const parsed = parsePaceStr(paceSlowInput);
                        if (parsed != null) {
                          const formatted = formatPaceSec(parsed);
                          setPaceSlowInput(formatted);
                          commitPaceRange(paceFastInput, formatted, true);
                        }
                      }}
                    />
                    <span className="step-unit-fixed">/mi</span>
                  </div>
                )}

                {step.target.kind === "power_range" && (
                  <div className="range-inputs">
                    <input
                      type="number"
                      inputMode="numeric"
                      min={40}
                      className="step-input-sm num"
                      value={pwrMinInput}
                      aria-label="Min watts"
                      onFocus={() => {
                        focusedFieldRef.current = "pwrMin";
                      }}
                      onChange={(e) => {
                        setPwrMinInput(e.target.value);
                        commitPowerRange(e.target.value, pwrMaxInput);
                      }}
                      onBlur={() => {
                        if (focusedFieldRef.current === "pwrMin") focusedFieldRef.current = null;
                      }}
                    />
                    <span className="range-dash">–</span>
                    <input
                      type="number"
                      inputMode="numeric"
                      min={50}
                      className="step-input-sm num"
                      value={pwrMaxInput}
                      aria-label="Max watts"
                      onFocus={() => {
                        focusedFieldRef.current = "pwrMax";
                      }}
                      onChange={(e) => {
                        setPwrMaxInput(e.target.value);
                        commitPowerRange(pwrMinInput, e.target.value);
                      }}
                      onBlur={() => {
                        if (focusedFieldRef.current === "pwrMax") focusedFieldRef.current = null;
                      }}
                    />
                    <span className="step-unit-fixed">W</span>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

interface RepeatGroupBlockProps {
  group: NormalizedRepeatGroup;
  editing: boolean;
  syncVersion: number;
  onRepeatChange: (groupId: string, reps: number) => void;
  onDurationChange: StepRowProps["onDurationChange"];
  onTargetChange: StepRowProps["onTargetChange"];
}

function RepeatGroupBlock({
  group,
  editing,
  syncVersion,
  onRepeatChange,
  onDurationChange,
  onTargetChange,
}: RepeatGroupBlockProps) {
  return (
    <div className="step-repeat-group">
      <div className="step-repeat-header">
        <div className="step-repeat-title">
          <Repeat size={14} strokeWidth={1.75} />
          <span className="repeat-count-badge num">{group.reps}×</span>
          <span className="repeat-label">Repeat</span>
        </div>

        {editing && group.canEditReps && (
          <div className="repeat-stepper" role="group" aria-label="Repeat count">
            <button
              type="button"
              className="stepper-btn"
              disabled={group.reps <= 1}
              aria-label="Decrease repeats"
              onClick={() => onRepeatChange(group.id, Math.max(1, group.reps - 1))}
            >
              <Minus size={14} strokeWidth={1.75} />
            </button>
            <input
              type="number"
              inputMode="numeric"
              min={1}
              max={99}
              className="stepper-input num"
              value={group.reps}
              aria-label="Number of repeats"
              onChange={(e) => {
                const v = Number(e.target.value);
                if (Number.isFinite(v) && v >= 1 && v <= 99) {
                  onRepeatChange(group.id, Math.round(v));
                }
              }}
            />
            <button
              type="button"
              className="stepper-btn"
              disabled={group.reps >= 99}
              aria-label="Increase repeats"
              onClick={() => onRepeatChange(group.id, Math.min(99, group.reps + 1))}
            >
              <Plus size={14} strokeWidth={1.75} />
            </button>
          </div>
        )}
      </div>

      <div className="step-repeat-body">
        {group.steps.map((child) => (
          <StepRow
            key={child.id}
            step={child}
            editing={editing}
            syncVersion={syncVersion}
            nested
            onDurationChange={onDurationChange}
            onTargetChange={onTargetChange}
          />
        ))}
      </div>
    </div>
  );
}

export function WorkoutStepEditor({
  toolName,
  payload,
  editing,
  hideSummaryBar = false,
  onChangePayload,
}: WorkoutStepEditorProps) {
  const emittedPayloadsRef = useRef<WeakSet<Record<string, unknown>>>(new WeakSet());
  const lastEmittedPayloadRef = useRef<Record<string, unknown> | null>(null);
  const prevInputsRef = useRef({ toolName, payload, editing });
  const [syncVersion, setSyncVersion] = useState(0);

  useEffect(() => {
    const prev = prevInputsRef.current;
    prevInputsRef.current = { toolName, payload, editing };

    const editingChanged = prev.editing !== editing;
    const toolChanged = prev.toolName !== toolName;
    const payloadChanged = prev.payload !== payload;

    if (editingChanged || toolChanged) {
      lastEmittedPayloadRef.current = null;
      setSyncVersion((v) => v + 1);
      return;
    }

    if (payloadChanged) {
      const isOwnRef = emittedPayloadsRef.current.has(payload);
      const isOwnStructural =
        !isOwnRef &&
        lastEmittedPayloadRef.current !== null &&
        deepEqual(payload, lastEmittedPayloadRef.current);

      if (!isOwnRef && !isOwnStructural) {
        lastEmittedPayloadRef.current = null;
        setSyncVersion((v) => v + 1);
      }
    }
  }, [toolName, payload, editing]);

  const parsed = parseWorkoutPayload(toolName, payload);

  if (parsed.blocks.length === 0) {
    return null;
  }

  const totalChips = formatSummaryTotals(parsed.summary);

  function emitPayload(nextPayload: Record<string, unknown>) {
    emittedPayloadsRef.current.add(nextPayload);
    lastEmittedPayloadRef.current = nextPayload;
    onChangePayload(nextPayload);
  }

  function handleRepeatChange(groupId: string, reps: number) {
    emitPayload(applyRepeatCountEdit(toolName, payload, groupId, reps));
  }

  function handleDurationChange(
    stepId: string,
    durationKind: NormalizedStep["durationKind"],
    valueBase: number | null
  ) {
    emitPayload(
      applyStepDurationEdit(toolName, payload, stepId, durationKind, valueBase)
    );
  }

  function handleTargetChange(stepId: string, target: NormalizedTarget) {
    emitPayload(applyStepTargetEdit(toolName, payload, stepId, target));
  }

  return (
    <div className="workout-breakdown">
      {!hideSummaryBar && (
        <div className="workout-summary-bar">
          {parsed.sportLabel && (
            <span className="summary-sport-pill">{parsed.sportLabel}</span>
          )}
          <div className="summary-stats num">
            {totalChips.map((chip, idx) => (
              <span key={idx} className="summary-stat-item">
                {chip}
              </span>
            ))}
            {parsed.summary.totalSteps > 0 && (
              <span className="summary-stat-item muted">
                {parsed.summary.totalSteps}{" "}
                {parsed.summary.totalSteps === 1 ? "step" : "steps"}
              </span>
            )}
          </div>
        </div>
      )}

      <div className="workout-steps">
        {parsed.blocks.map((block) =>
          block.type === "repeat" ? (
            <RepeatGroupBlock
              key={block.id}
              group={block}
              editing={editing}
              syncVersion={syncVersion}
              onRepeatChange={handleRepeatChange}
              onDurationChange={handleDurationChange}
              onTargetChange={handleTargetChange}
            />
          ) : (
            <StepRow
              key={block.id}
              step={block}
              editing={editing}
              syncVersion={syncVersion}
              onDurationChange={handleDurationChange}
              onTargetChange={handleTargetChange}
            />
          )
        )}
      </div>
    </div>
  );
}
