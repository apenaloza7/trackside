export type StepKind =
  | "warmup"
  | "interval"
  | "recovery"
  | "rest"
  | "cooldown"
  | "other";

export type DurationKind = "time" | "distance" | "reps" | "open";
export type DurationUnit = "sec" | "min" | "m" | "km" | "mi" | "reps" | "open";

export type TargetKind =
  | "none"
  | "hr_zone"
  | "hr_range"
  | "pace_range"
  | "power_zone"
  | "power_range";

export interface NormalizedTarget {
  kind: TargetKind;
  zone?: number;
  /** For hr_range (bpm), power_range (watts), or pace_range (faster sec/mi). */
  min?: number;
  /** For hr_range (bpm), power_range (watts), or pace_range (slower sec/mi). */
  max?: number;
}

export interface StepEditCapabilities {
  canEditDuration: boolean;
  allowedDurationUnits: DurationUnit[];
  canEditTarget: boolean;
  allowedTargetKinds: TargetKind[];
}

export interface NormalizedStep {
  id: string;
  kind: StepKind;
  label: string;
  note?: string;
  durationKind: DurationKind;
  /** Seconds for time, meters for distance, count for reps, null for open. */
  durationValue: number | null;
  preferredUnit: DurationUnit;
  target: NormalizedTarget;
  edit: StepEditCapabilities;
}

export interface NormalizedRepeatGroup {
  type: "repeat";
  id: string;
  reps: number;
  steps: NormalizedStep[];
  canEditReps: boolean;
}

export type NormalizedBlock =
  | ({ type: "step" } & NormalizedStep)
  | NormalizedRepeatGroup;

export type WorkoutFormat =
  | "garmin_dto"
  | "builder_run_interval"
  | "builder_run"
  | "builder_walk_run"
  | "builder_z2_walk"
  | "builder_strength"
  | "flat_steps"
  | "unstructured";

export interface WorkoutSummary {
  totalSeconds: number;
  totalMeters: number;
  totalSteps: number;
  hasOpenSteps: boolean;
}

export interface ParsedWorkout {
  format: WorkoutFormat;
  sportLabel?: string;
  blocks: NormalizedBlock[];
  summary: WorkoutSummary;
}

type AnyDict = Record<string, unknown>;

const METERS_PER_MILE = 1609.344;

function isRecord(v: unknown): v is AnyDict {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function asNumber(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function deepClone<T>(obj: T): T {
  return JSON.parse(JSON.stringify(obj)) as T;
}

function parseZone(val: unknown): number | null {
  if (typeof val === "number" && Number.isFinite(val)) {
    const z = Math.round(val);
    return z >= 1 && z <= 7 ? z : null;
  }
  if (typeof val === "string") {
    const m = val.trim().toUpperCase().match(/^Z?([1-7])$/);
    if (m) return Number(m[1]);
  }
  return null;
}

export function mpsToSecPerMile(mps: number): number {
  if (!Number.isFinite(mps) || mps <= 0) return 480;
  return Math.round(METERS_PER_MILE / mps);
}

export function secPerMileToMps(secPerMile: number): number {
  if (!Number.isFinite(secPerMile) || secPerMile <= 0) return 3.353;
  return Number((METERS_PER_MILE / secPerMile).toFixed(3));
}

export function formatPaceSec(secPerMile: number): string {
  const safe = Math.max(180, Math.min(1800, Math.round(secPerMile)));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export interface ParsePaceOptions {
  /** Allow bare integer minutes like "6" -> 6:00 (default: true). */
  allowBareMinutes?: boolean;
  /** Require two-digit seconds after ":" like "6:05" instead of "6:5" (default: false). */
  requireTwoDigitSeconds?: boolean;
}

export function parsePaceStr(
  raw: string,
  options?: ParsePaceOptions
): number | null {
  const allowBareMinutes = options?.allowBareMinutes ?? true;
  const requireTwoDigitSeconds = options?.requireTwoDigitSeconds ?? false;
  const clean = raw.trim().replace(/\s*\/?(mi|mile|km).*$/i, "");
  if (!clean) return null;
  const parts = clean.split(":");
  if (parts.length === 2) {
    const minPart = parts[0].trim();
    const secPart = parts[1].trim();
    if (!/^\d+$/.test(minPart) || !/^\d+$/.test(secPart)) return null;
    if (requireTwoDigitSeconds && secPart.length !== 2) return null;
    const mins = Number(minPart);
    const secs = Number(secPart);
    if (
      Number.isFinite(mins) &&
      Number.isFinite(secs) &&
      mins >= 3 &&
      mins <= 25 &&
      secs >= 0 &&
      secs < 60
    ) {
      return Math.round(mins * 60 + secs);
    }
    return null;
  }
  if (parts.length === 1 && allowBareMinutes) {
    const justMin = Number(clean);
    if (Number.isFinite(justMin) && justMin >= 3 && justMin <= 25) {
      return Math.round(justMin * 60);
    }
  }
  return null;
}

export function pickTimeUnit(seconds: number): DurationUnit {
  if (seconds >= 120 && seconds % 60 === 0) return "min";
  return "sec";
}

export function pickDistanceUnit(meters: number): DurationUnit {
  if (meters >= 1600 && Math.abs(meters / METERS_PER_MILE - Math.round((meters / METERS_PER_MILE) * 4) / 4) < 0.03) {
    return "mi";
  }
  if (meters >= 1000 && meters % 100 === 0) return "km";
  return "m";
}

export function baseValueToUnitDisplay(
  durationKind: DurationKind,
  value: number | null,
  unit: DurationUnit
): string {
  if (durationKind === "open" || value == null) return "";
  if (unit === "min") return String(Number((value / 60).toFixed(2)));
  if (unit === "sec") return String(Math.round(value));
  if (unit === "km") return String(Number((value / 1000).toFixed(2)));
  if (unit === "mi") return String(Number((value / METERS_PER_MILE).toFixed(2)));
  if (unit === "m") return String(Math.round(value));
  if (unit === "reps") return String(Math.round(value));
  return String(value);
}

export function unitValueToBase(
  unit: DurationUnit,
  numericValue: number
): { durationKind: DurationKind; valueBase: number | null } {
  if (unit === "open") return { durationKind: "open", valueBase: null };
  const safe = Math.max(0, numericValue);
  if (unit === "min") return { durationKind: "time", valueBase: Math.round(safe * 60) };
  if (unit === "sec") return { durationKind: "time", valueBase: Math.round(safe) };
  if (unit === "km") return { durationKind: "distance", valueBase: Math.round(safe * 1000) };
  if (unit === "mi") return { durationKind: "distance", valueBase: Math.round(safe * METERS_PER_MILE) };
  if (unit === "m") return { durationKind: "distance", valueBase: Math.round(safe) };
  return { durationKind: "reps", valueBase: Math.max(1, Math.round(safe)) };
}

export function formatStepDuration(kind: DurationKind, value: number | null): string {
  if (kind === "open" || value == null) return "Lap button";
  if (kind === "reps") {
    const r = Math.round(value);
    return `${r} ${r === 1 ? "rep" : "reps"}`;
  }
  if (kind === "time") {
    const s = Math.round(value);
    if (s <= 0) return "0s";
    if (s < 60) return `${s}s`;
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const rem = s % 60;
    if (h > 0) return rem > 0 ? `${h}h ${m}m ${rem}s` : m > 0 ? `${h}h ${m}m` : `${h}h`;
    if (rem === 0) return `${m} min`;
    return `${m}:${rem.toString().padStart(2, "0")}`;
  }
  // distance (meters)
  const m = Math.round(value);
  if (m <= 0) return "0 m";
  const miles = m / METERS_PER_MILE;
  if (m >= 1600 && Math.abs(miles - Math.round(miles * 4) / 4) < 0.03) {
    const rounded = Number(miles.toFixed(2));
    return `${rounded} mi`;
  }
  if (m >= 1000 && m % 100 === 0) {
    return `${Number((m / 1000).toFixed(1))} km`;
  }
  return `${m} m`;
}

export function formatTargetBadge(target: NormalizedTarget): string | null {
  switch (target.kind) {
    case "none":
      return null;
    case "hr_zone":
      return target.zone ? `Z${target.zone} HR` : "HR Zone";
    case "hr_range":
      if (target.min != null && target.max != null) {
        return `${Math.round(target.min)}–${Math.round(target.max)} bpm`;
      }
      return "HR target";
    case "pace_range":
      if (target.min != null && target.max != null) {
        const fast = formatPaceSec(Math.min(target.min, target.max));
        const slow = formatPaceSec(Math.max(target.min, target.max));
        return fast === slow ? `${fast} /mi` : `${fast}–${slow} /mi`;
      }
      return "Pace target";
    case "power_zone":
      return target.zone ? `Z${target.zone} Power` : "Power Zone";
    case "power_range":
      if (target.min != null && target.max != null) {
        return `${Math.round(target.min)}–${Math.round(target.max)} W`;
      }
      return "Power target";
    default:
      return null;
  }
}

export function formatSummaryTotals(summary: WorkoutSummary): string[] {
  const parts: string[] = [];
  if (summary.totalSeconds > 0) {
    const mins = Math.round(summary.totalSeconds / 60);
    if (mins >= 60) {
      const h = Math.floor(mins / 60);
      const rem = mins % 60;
      parts.push(rem > 0 ? `~${h}h ${rem}m` : `~${h}h`);
    } else if (mins >= 1) {
      parts.push(`~${mins} min`);
    } else {
      parts.push(`${Math.round(summary.totalSeconds)}s`);
    }
  }
  if (summary.totalMeters > 0) {
    const miles = summary.totalMeters / METERS_PER_MILE;
    if (miles >= 0.5) {
      parts.push(`${miles.toFixed(1)} mi`);
    } else {
      parts.push(`${Math.round(summary.totalMeters)} m`);
    }
  }
  if (summary.hasOpenSteps) {
    parts.push("+ open");
  }
  return parts;
}

export function stepKindLabel(kind: StepKind): string {
  switch (kind) {
    case "warmup":
      return "Warmup";
    case "interval":
      return "Interval";
    case "recovery":
      return "Recovery";
    case "rest":
      return "Rest";
    case "cooldown":
      return "Cooldown";
    default:
      return "Step";
  }
}

function classifyStepKind(rawKey: unknown, rawId?: unknown): StepKind {
  const key = typeof rawKey === "string" ? rawKey.toLowerCase().trim() : "";
  if (key.includes("warm")) return "warmup";
  if (key.includes("cool")) return "cooldown";
  if (key.includes("recov") || key === "jog" || key === "walk") return "recovery";
  if (key === "rest") return "rest";
  if (key === "interval" || key === "work" || key === "run" || key === "active") return "interval";
  const id = asNumber(rawId);
  if (id === 1) return "warmup";
  if (id === 2) return "cooldown";
  if (id === 3) return "interval";
  if (id === 4) return "recovery";
  if (id === 5) return "rest";
  return "other";
}

function getDtoRoot(payload: AnyDict): { root: AnyDict; wrapperKey: string | null } | null {
  if (Array.isArray(payload.workoutSegments)) {
    return { root: payload, wrapperKey: null };
  }
  for (const key of ["workout_data", "workout", "workout_json"]) {
    const candidate = payload[key];
    if (isRecord(candidate) && Array.isArray(candidate.workoutSegments)) {
      return { root: candidate, wrapperKey: key };
    }
  }
  return null;
}

function formatSportLabel(raw: unknown): string | undefined {
  let key = "";
  if (isRecord(raw)) {
    key = String(raw.sportTypeKey ?? raw.key ?? "");
  } else if (typeof raw === "string") {
    key = raw;
  }
  if (!key) return undefined;
  return key
    .replace(/_/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function parseDtoTarget(step: AnyDict, sportKey: string): NormalizedTarget {
  const targetType = isRecord(step.targetType) ? step.targetType : {};
  const key = String(targetType.workoutTargetTypeKey ?? "").toLowerCase();
  const id = asNumber(targetType.workoutTargetTypeId);

  const zone = asNumber(step.zoneNumber) ?? asNumber(targetType.zoneNumber);
  const v1 = asNumber(step.targetValueOne) ?? asNumber(targetType.targetValueOne);
  const v2 = asNumber(step.targetValueTwo) ?? asNumber(targetType.targetValueTwo);

  if (key === "no.target" || id === 1 || (!key && id == null && zone == null && v1 == null)) {
    return { kind: "none" };
  }
  if (key === "heart.rate.zone" || id === 4) {
    if (zone != null && zone >= 1 && zone <= 5) {
      return { kind: "hr_zone", zone: Math.round(zone) };
    }
    if (v1 != null && v2 != null && v1 > 10 && v2 > 10) {
      return {
        kind: "hr_range",
        min: Math.round(Math.min(v1, v2)),
        max: Math.round(Math.max(v1, v2)),
      };
    }
    if (v1 != null && v1 >= 1 && v1 <= 5 && v2 == null) {
      return { kind: "hr_zone", zone: Math.round(v1) };
    }
    return { kind: "hr_zone", zone: 3 };
  }
  if (key === "pace.zone" || key === "speed.zone" || (id === 6 && !sportKey.includes("cycl"))) {
    if (v1 != null && v2 != null && v1 > 0 && v2 > 0) {
      const fastSpeed = Math.max(v1, v2);
      const slowSpeed = Math.min(v1, v2);
      return {
        kind: "pace_range",
        min: mpsToSecPerMile(fastSpeed),
        max: mpsToSecPerMile(slowSpeed),
      };
    }
    return { kind: "pace_range", min: 450, max: 480 };
  }
  if (key === "power.zone" || id === 2) {
    if (zone != null && zone >= 1 && zone <= 7) {
      return { kind: "power_zone", zone: Math.round(zone) };
    }
    if (v1 != null && v2 != null) {
      return { kind: "power_range", min: Math.round(Math.min(v1, v2)), max: Math.round(Math.max(v1, v2)) };
    }
    return { kind: "power_zone", zone: 3 };
  }
  if (key === "power.between" || (id === 6 && sportKey.includes("cycl"))) {
    if (v1 != null && v2 != null) {
      return { kind: "power_range", min: Math.round(Math.min(v1, v2)), max: Math.round(Math.max(v1, v2)) };
    }
  }
  return { kind: "none" };
}

function parseDtoExecutableStep(
  step: AnyDict,
  id: string,
  sportKey: string
): NormalizedStep {
  const stepTypeObj = isRecord(step.stepType) ? step.stepType : {};
  const kind = classifyStepKind(stepTypeObj.stepTypeKey, stepTypeObj.stepTypeId);

  const endCond = isRecord(step.endCondition) ? step.endCondition : {};
  const condKey = String(endCond.conditionTypeKey ?? "").toLowerCase();
  const condId = asNumber(endCond.conditionTypeId);
  const rawVal = asNumber(step.endConditionValue);

  let durationKind: DurationKind = "open";
  let durationValue: number | null = null;
  let preferredUnit: DurationUnit = "open";

  if (condKey === "time" || condId === 2) {
    durationKind = "time";
    durationValue = rawVal ?? 60;
    preferredUnit = pickTimeUnit(durationValue);
  } else if (condKey === "distance" || condId === 3) {
    durationKind = "distance";
    durationValue = rawVal ?? 1000;
    preferredUnit = pickDistanceUnit(durationValue);
  } else if (condKey === "reps" || condId === 10) {
    durationKind = "reps";
    durationValue = rawVal ?? 10;
    preferredUnit = "reps";
  }

  const desc = typeof step.description === "string" ? step.description.trim() : "";
  const exName = typeof step.exerciseName === "string" ? step.exerciseName.trim() : "";
  const baseLabel = exName ? exName.replace(/_/g, " ") : stepKindLabel(kind);
  const note = desc && desc.toLowerCase() !== baseLabel.toLowerCase() ? desc : undefined;

  const isStrength = sportKey.includes("strength") || durationKind === "reps";
  const allowedDurationUnits: DurationUnit[] = isStrength
    ? ["reps", "sec", "min", "open"]
    : ["min", "sec", "m", "km", "mi", "open"];

  const allowedTargetKinds: TargetKind[] = sportKey.includes("cycl")
    ? ["none", "hr_zone", "hr_range", "power_zone", "power_range"]
    : ["none", "pace_range", "hr_zone", "hr_range"];

  return {
    id,
    kind,
    label: baseLabel,
    note,
    durationKind,
    durationValue,
    preferredUnit,
    target: parseDtoTarget(step, sportKey),
    edit: {
      canEditDuration: true,
      allowedDurationUnits,
      canEditTarget: !isStrength,
      allowedTargetKinds,
    },
  };
}

function computeSummary(blocks: NormalizedBlock[]): WorkoutSummary {
  let totalSeconds = 0;
  let totalMeters = 0;
  let totalSteps = 0;
  let hasOpenSteps = false;

  function accumulate(step: NormalizedStep, mult: number) {
    totalSteps += mult;
    if (step.durationKind === "time" && step.durationValue != null) {
      totalSeconds += step.durationValue * mult;
    } else if (step.durationKind === "distance" && step.durationValue != null) {
      totalMeters += step.durationValue * mult;
      // Estimate duration for distance steps with pace targets
      if (step.target.kind === "pace_range" && step.target.min && step.target.max) {
        const avgSecPerMile = (step.target.min + step.target.max) / 2;
        totalSeconds += ((step.durationValue * mult) / METERS_PER_MILE) * avgSecPerMile;
      }
    } else if (step.durationKind === "open") {
      hasOpenSteps = true;
    }
  }

  for (const b of blocks) {
    if (b.type === "repeat") {
      for (const child of b.steps) {
        accumulate(child, Math.max(1, b.reps));
      }
    } else {
      accumulate(b, 1);
    }
  }

  return { totalSeconds, totalMeters, totalSteps, hasOpenSteps };
}

function parseHrBuilderTarget(
  hrZone: unknown,
  hrMin: unknown,
  hrMax: unknown,
  fallbackNone = false
): NormalizedTarget {
  const minVal = asNumber(hrMin);
  const maxVal = asNumber(hrMax);
  if (minVal != null && maxVal != null && minVal > 0 && maxVal > 0) {
    return { kind: "hr_range", min: Math.round(minVal), max: Math.round(maxVal) };
  }
  const z = parseZone(hrZone);
  if (z != null) {
    return { kind: "hr_zone", zone: z };
  }
  return fallbackNone ? { kind: "none" } : { kind: "hr_zone", zone: 3 };
}

function parseFlatStep(step: AnyDict, id: string): NormalizedStep {
  const kind = classifyStepKind(step.type ?? step.step_type ?? step.kind);
  const durSec = asNumber(step.duration_seconds ?? step.duration_s);
  const durMin = asNumber(step.duration_min ?? step.minutes);
  const distM = asNumber(step.distance_m ?? step.distance_meters);
  const distKm = asNumber(step.distance_km);
  const repsVal = asNumber(step.reps);

  let durationKind: DurationKind = "open";
  let durationValue: number | null = null;
  let preferredUnit: DurationUnit = "open";

  if (durSec != null) {
    durationKind = "time";
    durationValue = durSec;
    preferredUnit = pickTimeUnit(durSec);
  } else if (durMin != null) {
    durationKind = "time";
    durationValue = durMin * 60;
    preferredUnit = "min";
  } else if (distM != null) {
    durationKind = "distance";
    durationValue = distM;
    preferredUnit = pickDistanceUnit(distM);
  } else if (distKm != null) {
    durationKind = "distance";
    durationValue = distKm * 1000;
    preferredUnit = "km";
  } else if (repsVal != null) {
    durationKind = "reps";
    durationValue = repsVal;
    preferredUnit = "reps";
  }

  let target: NormalizedTarget = { kind: "none" };
  const hrMin = asNumber(step.hr_min);
  const hrMax = asNumber(step.hr_max);
  const hrZ = parseZone(step.hr_zone);
  const pwrZ = parseZone(step.power_zone);
  const paceFast = typeof step.pace_min === "string" ? parsePaceStr(step.pace_min) : asNumber(step.pace_min_s);
  const paceSlow = typeof step.pace_max === "string" ? parsePaceStr(step.pace_max) : asNumber(step.pace_max_s);

  if (hrMin != null && hrMax != null) {
    target = { kind: "hr_range", min: Math.round(hrMin), max: Math.round(hrMax) };
  } else if (hrZ != null) {
    target = { kind: "hr_zone", zone: hrZ };
  } else if (paceFast != null && paceSlow != null) {
    target = { kind: "pace_range", min: Math.min(paceFast, paceSlow), max: Math.max(paceFast, paceSlow) };
  } else if (pwrZ != null) {
    target = { kind: "power_zone", zone: pwrZ };
  }

  const desc = typeof step.description === "string" ? step.description.trim() : "";
  const label = typeof step.name === "string" && step.name.trim() ? step.name.trim() : stepKindLabel(kind);

  return {
    id,
    kind,
    label,
    note: desc && desc.toLowerCase() !== label.toLowerCase() ? desc : undefined,
    durationKind,
    durationValue,
    preferredUnit,
    target,
    edit: {
      canEditDuration: true,
      allowedDurationUnits: ["min", "sec", "m", "km", "mi", "open"],
      canEditTarget: true,
      allowedTargetKinds: ["none", "pace_range", "hr_zone", "hr_range", "power_zone"],
    },
  };
}

export function parseWorkoutPayload(
  toolName: string,
  payload: Record<string, unknown>
): ParsedWorkout {
  const lowTool = toolName.toLowerCase();

  // 1. Garmin Connect DTO (root or nested under workout_data / workout)
  const dtoInfo = getDtoRoot(payload);
  if (dtoInfo) {
    const { root } = dtoInfo;
    const segments = root.workoutSegments as unknown[];
    const rootSportObj = root.sportType;
    const sportKey = isRecord(rootSportObj)
      ? String(rootSportObj.sportTypeKey ?? "").toLowerCase()
      : "";
    const sportLabel = formatSportLabel(rootSportObj);

    const blocks: NormalizedBlock[] = [];
    segments.forEach((seg, segIdx) => {
      if (!isRecord(seg) || !Array.isArray(seg.workoutSteps)) return;
      const segSportKey = isRecord(seg.sportType)
        ? String(seg.sportType.sportTypeKey ?? sportKey).toLowerCase()
        : sportKey;

      seg.workoutSteps.forEach((rawStep, stepIdx) => {
        if (!isRecord(rawStep)) return;
        const stepTypeKey = isRecord(rawStep.stepType)
          ? String(rawStep.stepType.stepTypeKey ?? "").toLowerCase()
          : "";
        const isRepeat =
          rawStep.type === "RepeatGroupDTO" ||
          stepTypeKey === "repeat" ||
          Array.isArray(rawStep.workoutSteps);

        if (isRepeat && Array.isArray(rawStep.workoutSteps)) {
          const reps =
            asNumber(rawStep.numberOfIterations) ??
            asNumber(rawStep.endConditionValue) ??
            1;
          const children: NormalizedStep[] = [];
          rawStep.workoutSteps.forEach((child, childIdx) => {
            if (!isRecord(child)) return;
            children.push(
              parseDtoExecutableStep(
                child,
                `dto:${segIdx}:${stepIdx}:${childIdx}`,
                segSportKey
              )
            );
          });
          blocks.push({
            type: "repeat",
            id: `dto:${segIdx}:${stepIdx}`,
            reps: Math.max(1, Math.round(reps)),
            steps: children,
            canEditReps: true,
          });
        } else {
          const parsed = parseDtoExecutableStep(
            rawStep,
            `dto:${segIdx}:${stepIdx}`,
            segSportKey
          );
          blocks.push({ type: "step", ...parsed });
        }
      });
    });

    return {
      format: "garmin_dto",
      sportLabel: sportLabel || "Workout",
      blocks,
      summary: computeSummary(blocks),
    };
  }

  // 2. garmin_mcp create_run_interval_workout
  if (
    lowTool === "create_run_interval_workout" ||
    (asNumber(payload.repeats) != null && asNumber(payload.rep_seconds) != null)
  ) {
    const repeats = Math.max(1, Math.round(asNumber(payload.repeats) ?? 1));
    const repSec = Math.max(1, Math.round(asNumber(payload.rep_seconds) ?? 180));
    const recSec = Math.max(0, Math.round(asNumber(payload.recovery_seconds) ?? 0));
    const warmupMin = Math.max(0, Math.round(asNumber(payload.warmup_min) ?? 0));
    const cooldownMin = Math.max(0, Math.round(asNumber(payload.cooldown_min) ?? 0));

    const blocks: NormalizedBlock[] = [];
    if (warmupMin > 0) {
      blocks.push({
        type: "step",
        id: "builder:warmup_min",
        kind: "warmup",
        label: "Warmup",
        durationKind: "time",
        durationValue: warmupMin * 60,
        preferredUnit: "min",
        target: { kind: "none" },
        edit: {
          canEditDuration: true,
          allowedDurationUnits: ["min"],
          canEditTarget: false,
          allowedTargetKinds: ["none"],
        },
      });
    }

    const repeatSteps: NormalizedStep[] = [
      {
        id: "builder:rep_seconds",
        kind: "interval",
        label: "Work Interval",
        durationKind: "time",
        durationValue: repSec,
        preferredUnit: pickTimeUnit(repSec),
        target: parseHrBuilderTarget(payload.hr_zone ?? "Z4", payload.hr_min, payload.hr_max),
        edit: {
          canEditDuration: true,
          allowedDurationUnits: ["min", "sec"],
          canEditTarget: true,
          allowedTargetKinds: ["hr_zone", "hr_range"],
        },
      },
    ];

    if (recSec > 0) {
      repeatSteps.push({
        id: "builder:recovery_seconds",
        kind: "recovery",
        label: "Jog Recovery",
        durationKind: "time",
        durationValue: recSec,
        preferredUnit: pickTimeUnit(recSec),
        target: parseHrBuilderTarget(null, payload.recovery_hr_min, payload.recovery_hr_max, true),
        edit: {
          canEditDuration: true,
          allowedDurationUnits: ["min", "sec"],
          canEditTarget: true,
          allowedTargetKinds: ["none", "hr_range"],
        },
      });
    }

    blocks.push({
      type: "repeat",
      id: "builder:repeats",
      reps: repeats,
      steps: repeatSteps,
      canEditReps: true,
    });

    if (cooldownMin > 0) {
      blocks.push({
        type: "step",
        id: "builder:cooldown_min",
        kind: "cooldown",
        label: "Cooldown",
        durationKind: "time",
        durationValue: cooldownMin * 60,
        preferredUnit: "min",
        target: { kind: "none" },
        edit: {
          canEditDuration: true,
          allowedDurationUnits: ["min"],
          canEditTarget: false,
          allowedTargetKinds: ["none"],
        },
      });
    }

    return {
      format: "builder_run_interval",
      sportLabel: "Running",
      blocks,
      summary: computeSummary(blocks),
    };
  }

  // 3. garmin_mcp create_walk_run_workout
  if (
    lowTool === "create_walk_run_workout" ||
    (asNumber(payload.run_seconds) != null && asNumber(payload.walk_seconds) != null)
  ) {
    const repeats = Math.max(1, Math.round(asNumber(payload.repeats) ?? 1));
    const runSec = Math.max(1, Math.round(asNumber(payload.run_seconds) ?? 120));
    const walkSec = Math.max(1, Math.round(asNumber(payload.walk_seconds) ?? 60));
    const warmupMin = Math.max(0, Math.round(asNumber(payload.warmup_min) ?? 0));
    const cooldownMin = Math.max(0, Math.round(asNumber(payload.cooldown_min) ?? 0));
    const target = parseHrBuilderTarget(payload.hr_zone ?? "Z3", null, null);

    const blocks: NormalizedBlock[] = [];
    if (warmupMin > 0) {
      blocks.push({
        type: "step",
        id: "builder:warmup_min",
        kind: "warmup",
        label: "Warmup",
        durationKind: "time",
        durationValue: warmupMin * 60,
        preferredUnit: "min",
        target: { kind: "none" },
        edit: {
          canEditDuration: true,
          allowedDurationUnits: ["min"],
          canEditTarget: false,
          allowedTargetKinds: ["none"],
        },
      });
    }

    blocks.push({
      type: "repeat",
      id: "builder:repeats",
      reps: repeats,
      canEditReps: true,
      steps: [
        {
          id: "builder:run_seconds",
          kind: "interval",
          label: "Run",
          durationKind: "time",
          durationValue: runSec,
          preferredUnit: pickTimeUnit(runSec),
          target,
          edit: {
            canEditDuration: true,
            allowedDurationUnits: ["min", "sec"],
            canEditTarget: true,
            allowedTargetKinds: ["hr_zone"],
          },
        },
        {
          id: "builder:walk_seconds",
          kind: "recovery",
          label: "Walk",
          durationKind: "time",
          durationValue: walkSec,
          preferredUnit: pickTimeUnit(walkSec),
          target,
          edit: {
            canEditDuration: true,
            allowedDurationUnits: ["min", "sec"],
            canEditTarget: false,
            allowedTargetKinds: ["hr_zone"],
          },
        },
      ],
    });

    if (cooldownMin > 0) {
      blocks.push({
        type: "step",
        id: "builder:cooldown_min",
        kind: "cooldown",
        label: "Cooldown",
        durationKind: "time",
        durationValue: cooldownMin * 60,
        preferredUnit: "min",
        target: { kind: "none" },
        edit: {
          canEditDuration: true,
          allowedDurationUnits: ["min"],
          canEditTarget: false,
          allowedTargetKinds: ["none"],
        },
      });
    }

    return {
      format: "builder_walk_run",
      sportLabel: "Walk / Run",
      blocks,
      summary: computeSummary(blocks),
    };
  }

  // 4. garmin_mcp create_run_workout
  if (lowTool === "create_run_workout" || asNumber(payload.run_seconds) != null) {
    const runSec = Math.max(1, Math.round(asNumber(payload.run_seconds) ?? 1800));
    const warmupMin = Math.max(0, Math.round(asNumber(payload.warmup_min) ?? 0));
    const cooldownMin = Math.max(0, Math.round(asNumber(payload.cooldown_min) ?? 0));

    const blocks: NormalizedBlock[] = [];
    if (warmupMin > 0) {
      blocks.push({
        type: "step",
        id: "builder:warmup_min",
        kind: "warmup",
        label: "Warmup",
        durationKind: "time",
        durationValue: warmupMin * 60,
        preferredUnit: "min",
        target: { kind: "none" },
        edit: {
          canEditDuration: true,
          allowedDurationUnits: ["min"],
          canEditTarget: false,
          allowedTargetKinds: ["none"],
        },
      });
    }

    blocks.push({
      type: "step",
      id: "builder:run_seconds",
      kind: "interval",
      label: "Steady Run",
      durationKind: "time",
      durationValue: runSec,
      preferredUnit: pickTimeUnit(runSec),
      target: parseHrBuilderTarget(payload.hr_zone ?? "Z3", payload.hr_min, payload.hr_max),
      edit: {
        canEditDuration: true,
        allowedDurationUnits: ["min", "sec"],
        canEditTarget: true,
        allowedTargetKinds: ["hr_zone", "hr_range"],
      },
    });

    if (cooldownMin > 0) {
      blocks.push({
        type: "step",
        id: "builder:cooldown_min",
        kind: "cooldown",
        label: "Cooldown",
        durationKind: "time",
        durationValue: cooldownMin * 60,
        preferredUnit: "min",
        target: { kind: "none" },
        edit: {
          canEditDuration: true,
          allowedDurationUnits: ["min"],
          canEditTarget: false,
          allowedTargetKinds: ["none"],
        },
      });
    }

    return {
      format: "builder_run",
      sportLabel: "Running",
      blocks,
      summary: computeSummary(blocks),
    };
  }

  // 5. garmin_mcp create_z2_walk_workout
  if (lowTool === "create_z2_walk_workout" || asNumber(payload.duration_min) != null) {
    const durationMin = Math.max(1, Math.round(asNumber(payload.duration_min) ?? 30));
    const blocks: NormalizedBlock[] = [
      {
        type: "step",
        id: "z2:warmup",
        kind: "warmup",
        label: "Warmup",
        durationKind: "time",
        durationValue: 300,
        preferredUnit: "min",
        target: { kind: "none" },
        edit: {
          canEditDuration: false,
          allowedDurationUnits: ["min"],
          canEditTarget: false,
          allowedTargetKinds: ["none"],
        },
      },
      {
        type: "step",
        id: "builder:duration_min",
        kind: "interval",
        label: "Zone 2 Walk",
        durationKind: "time",
        durationValue: durationMin * 60,
        preferredUnit: "min",
        target: parseHrBuilderTarget("Z2", payload.hr_min, payload.hr_max),
        edit: {
          canEditDuration: true,
          allowedDurationUnits: ["min"],
          canEditTarget: true,
          allowedTargetKinds: ["hr_range"],
        },
      },
      {
        type: "step",
        id: "z2:cooldown",
        kind: "cooldown",
        label: "Cooldown",
        durationKind: "time",
        durationValue: 300,
        preferredUnit: "min",
        target: { kind: "none" },
        edit: {
          canEditDuration: false,
          allowedDurationUnits: ["min"],
          canEditTarget: false,
          allowedTargetKinds: ["none"],
        },
      },
    ];
    return {
      format: "builder_z2_walk",
      sportLabel: "Walking",
      blocks,
      summary: computeSummary(blocks),
    };
  }

  // 6. garmin_mcp create_strength_workout
  if (lowTool === "create_strength_workout" || Array.isArray(payload.exercises)) {
    const exercises = Array.isArray(payload.exercises) ? payload.exercises : [];
    const blocks: NormalizedBlock[] = [];
    exercises.forEach((rawEx, idx) => {
      if (!isRecord(rawEx)) return;
      const exName = String(rawEx.name ?? `Exercise ${idx + 1}`);
      const sets = Math.max(1, Math.round(asNumber(rawEx.sets) ?? 1));
      const reps = Math.max(1, Math.round(asNumber(rawEx.reps) ?? 10));
      const restSec = Math.max(0, Math.round(asNumber(rawEx.rest_seconds) ?? 60));

      const workStep: NormalizedStep = {
        id: `strength:${idx}:reps`,
        kind: "interval",
        label: exName,
        note: typeof rawEx.category === "string" ? rawEx.category : undefined,
        durationKind: "reps",
        durationValue: reps,
        preferredUnit: "reps",
        target: { kind: "none" },
        edit: {
          canEditDuration: true,
          allowedDurationUnits: ["reps"],
          canEditTarget: false,
          allowedTargetKinds: ["none"],
        },
      };

      const restStep: NormalizedStep | null =
        restSec > 0
          ? {
              id: `strength:${idx}:rest`,
              kind: "rest",
              label: "Rest",
              durationKind: "time",
              durationValue: restSec,
              preferredUnit: pickTimeUnit(restSec),
              target: { kind: "none" },
              edit: {
                canEditDuration: true,
                allowedDurationUnits: ["sec", "min"],
                canEditTarget: false,
                allowedTargetKinds: ["none"],
              },
            }
          : null;

      if (sets > 1) {
        blocks.push({
          type: "repeat",
          id: `strength:${idx}:sets`,
          reps: sets,
          canEditReps: true,
          steps: restStep ? [workStep, restStep] : [workStep],
        });
      } else {
        blocks.push({ type: "step", ...workStep });
        if (restStep && idx < exercises.length - 1) {
          blocks.push({ type: "step", ...restStep });
        }
      }
    });

    return {
      format: "builder_strength",
      sportLabel: "Strength",
      blocks,
      summary: computeSummary(blocks),
    };
  }

  // 7. Flat steps array (e.g. payload.steps or payload.workout_steps)
  const flatSteps = Array.isArray(payload.steps)
    ? payload.steps
    : Array.isArray(payload.workout_steps)
      ? payload.workout_steps
      : null;

  if (flatSteps && flatSteps.length > 0) {
    const blocks: NormalizedBlock[] = [];
    flatSteps.forEach((rawStep, idx) => {
      if (!isRecord(rawStep)) return;
      const isRepeat =
        String(rawStep.type ?? "").toLowerCase() === "repeat" ||
        Array.isArray(rawStep.steps);
      if (isRepeat && Array.isArray(rawStep.steps)) {
        const reps = Math.max(
          1,
          Math.round(asNumber(rawStep.repeats ?? rawStep.numberOfIterations) ?? 1)
        );
        const children = rawStep.steps
          .filter(isRecord)
          .map((child, childIdx) => parseFlatStep(child, `flat:${idx}:${childIdx}`));
        blocks.push({
          type: "repeat",
          id: `flat:${idx}`,
          reps,
          steps: children,
          canEditReps: true,
        });
      } else {
        blocks.push({ type: "step", ...parseFlatStep(rawStep, `flat:${idx}`) });
      }
    });

    return {
      format: "flat_steps",
      sportLabel: formatSportLabel(payload.sport_type ?? payload.sport) || "Workout",
      blocks,
      summary: computeSummary(blocks),
    };
  }

  return {
    format: "unstructured",
    blocks: [],
    summary: { totalSeconds: 0, totalMeters: 0, totalSteps: 0, hasOpenSteps: false },
  };
}

// ---------------------------------------------------------------------------
// Immutable Payload Updaters
// ---------------------------------------------------------------------------

function locateDtoStep(
  cloned: AnyDict,
  stepId: string
): AnyDict | null {
  const parts = stepId.split(":");
  if (parts[0] !== "dto") return null;
  const info = getDtoRoot(cloned);
  if (!info) return null;
  const segments = info.root.workoutSegments as AnyDict[];
  const segIdx = Number(parts[1]);
  const stepIdx = Number(parts[2]);
  const seg = segments?.[segIdx];
  if (!isRecord(seg) || !Array.isArray(seg.workoutSteps)) return null;
  const topStep = seg.workoutSteps[stepIdx];
  if (!isRecord(topStep)) return null;
  if (parts.length === 4) {
    const childIdx = Number(parts[3]);
    const nested = topStep.workoutSteps;
    if (!Array.isArray(nested) || !isRecord(nested[childIdx])) return null;
    return nested[childIdx] as AnyDict;
  }
  return topStep;
}

function locateFlatStep(cloned: AnyDict, stepId: string): AnyDict | null {
  const parts = stepId.split(":");
  if (parts[0] !== "flat") return null;
  const list = (Array.isArray(cloned.steps) ? cloned.steps : cloned.workout_steps) as AnyDict[];
  if (!Array.isArray(list)) return null;
  const idx = Number(parts[1]);
  const top = list[idx];
  if (!isRecord(top)) return null;
  if (parts.length === 3) {
    const childIdx = Number(parts[2]);
    if (!Array.isArray(top.steps) || !isRecord(top.steps[childIdx])) return null;
    return top.steps[childIdx] as AnyDict;
  }
  return top;
}

export function applyRepeatCountEdit(
  _toolName: string,
  payload: Record<string, unknown>,
  groupId: string,
  reps: number
): Record<string, unknown> {
  const safeReps = Math.max(1, Math.min(99, Math.round(reps)));
  const cloned = deepClone(payload);

  if (groupId.startsWith("dto:")) {
    const group = locateDtoStep(cloned, groupId);
    if (group) {
      group.numberOfIterations = safeReps;
      group.endCondition = { conditionTypeId: 7, conditionTypeKey: "iterations" };
      group.endConditionValue = safeReps;
    }
    return cloned;
  }

  if (groupId === "builder:repeats") {
    cloned.repeats = safeReps;
    return cloned;
  }

  if (groupId.startsWith("strength:")) {
    const idx = Number(groupId.split(":")[1]);
    if (Array.isArray(cloned.exercises) && isRecord(cloned.exercises[idx])) {
      (cloned.exercises[idx] as AnyDict).sets = safeReps;
    }
    return cloned;
  }

  if (groupId.startsWith("flat:")) {
    const group = locateFlatStep(cloned, groupId);
    if (group) {
      if ("numberOfIterations" in group) group.numberOfIterations = safeReps;
      else group.repeats = safeReps;
    }
    return cloned;
  }

  return cloned;
}

export function applyStepDurationEdit(
  _toolName: string,
  payload: Record<string, unknown>,
  stepId: string,
  durationKind: DurationKind,
  valueBase: number | null
): Record<string, unknown> {
  const cloned = deepClone(payload);

  if (stepId.startsWith("dto:")) {
    const step = locateDtoStep(cloned, stepId);
    if (!step) return cloned;

    if (durationKind === "open" || valueBase == null) {
      step.endCondition = { conditionTypeId: 1, conditionTypeKey: "lap.button" };
      delete step.endConditionValue;
      delete step.endConditionUnit;
    } else if (durationKind === "time") {
      step.endCondition = { conditionTypeId: 2, conditionTypeKey: "time" };
      step.endConditionValue = Math.max(1, Math.round(valueBase));
      delete step.endConditionUnit;
    } else if (durationKind === "distance") {
      step.endCondition = { conditionTypeId: 3, conditionTypeKey: "distance" };
      step.endConditionValue = Math.max(1, Math.round(valueBase));
      delete step.endConditionUnit;
    } else if (durationKind === "reps") {
      step.endCondition = { conditionTypeId: 10, conditionTypeKey: "reps" };
      step.endConditionValue = Math.max(1, Math.round(valueBase));
      delete step.endConditionUnit;
    }
    return cloned;
  }

  if (stepId.startsWith("builder:")) {
    const field = stepId.slice("builder:".length);
    const val = Math.max(0, Math.round(valueBase ?? 0));
    if (field === "warmup_min" || field === "cooldown_min" || field === "duration_min") {
      const minVal = Math.max(field === "duration_min" ? 1 : 0, Math.round(val / 60));
      cloned[field] = minVal;
    } else {
      cloned[field] = Math.max(field === "recovery_seconds" ? 0 : 1, val);
    }
    return cloned;
  }

  if (stepId.startsWith("strength:")) {
    const [, idxStr, field] = stepId.split(":");
    const idx = Number(idxStr);
    if (Array.isArray(cloned.exercises) && isRecord(cloned.exercises[idx])) {
      const ex = cloned.exercises[idx] as AnyDict;
      if (field === "reps") ex.reps = Math.max(1, Math.round(valueBase ?? 1));
      if (field === "rest") ex.rest_seconds = Math.max(0, Math.round(valueBase ?? 0));
    }
    return cloned;
  }

  if (stepId.startsWith("flat:")) {
    const step = locateFlatStep(cloned, stepId);
    if (!step) return cloned;
    delete step.duration_seconds;
    delete step.duration_s;
    delete step.duration_min;
    delete step.distance_m;
    delete step.distance_meters;
    delete step.distance_km;
    if (durationKind === "time" && valueBase != null) {
      step.duration_seconds = Math.max(1, Math.round(valueBase));
    } else if (durationKind === "distance" && valueBase != null) {
      step.distance_m = Math.max(1, Math.round(valueBase));
    } else if (durationKind === "reps" && valueBase != null) {
      step.reps = Math.max(1, Math.round(valueBase));
    }
    return cloned;
  }

  return cloned;
}

export function applyStepTargetEdit(
  _toolName: string,
  payload: Record<string, unknown>,
  stepId: string,
  target: NormalizedTarget
): Record<string, unknown> {
  const cloned = deepClone(payload);

  if (stepId.startsWith("dto:")) {
    const step = locateDtoStep(cloned, stepId);
    if (!step) return cloned;

    delete step.zoneNumber;
    delete step.targetValueOne;
    delete step.targetValueTwo;

    if (target.kind === "none") {
      step.targetType = { workoutTargetTypeId: 1, workoutTargetTypeKey: "no.target" };
    } else if (target.kind === "hr_zone") {
      step.targetType = { workoutTargetTypeId: 4, workoutTargetTypeKey: "heart.rate.zone" };
      step.zoneNumber = Math.max(1, Math.min(5, Math.round(target.zone ?? 3)));
    } else if (target.kind === "hr_range") {
      const low = Math.max(60, Math.min(220, Math.round(target.min ?? 140)));
      const high = Math.max(low + 1, Math.min(230, Math.round(target.max ?? 160)));
      step.targetType = { workoutTargetTypeId: 4, workoutTargetTypeKey: "heart.rate.zone" };
      step.targetValueOne = low;
      step.targetValueTwo = high;
    } else if (target.kind === "pace_range") {
      const fastSec = Math.max(180, Math.min(1500, Math.round(target.min ?? 440)));
      const slowSec = Math.max(fastSec, Math.min(1600, Math.round(target.max ?? 470)));
      step.targetType = { workoutTargetTypeId: 6, workoutTargetTypeKey: "pace.zone" };
      // Garmin pace.zone expects speeds in m/s (lower m/s = slower pace, higher m/s = faster pace)
      step.targetValueOne = secPerMileToMps(slowSec);
      step.targetValueTwo = secPerMileToMps(fastSec);
    } else if (target.kind === "power_zone") {
      step.targetType = { workoutTargetTypeId: 2, workoutTargetTypeKey: "power.zone" };
      step.zoneNumber = Math.max(1, Math.min(7, Math.round(target.zone ?? 3)));
    } else if (target.kind === "power_range") {
      const low = Math.max(50, Math.round(target.min ?? 180));
      const high = Math.max(low + 5, Math.round(target.max ?? 220));
      step.targetType = { workoutTargetTypeId: 6, workoutTargetTypeKey: "power.between" };
      step.targetValueOne = low;
      step.targetValueTwo = high;
    }
    return cloned;
  }

  if (stepId.startsWith("builder:")) {
    const field = stepId.slice("builder:".length);
    if (field === "recovery_seconds") {
      if (target.kind === "hr_range") {
        const low = Math.max(60, Math.round(target.min ?? 120));
        const high = Math.max(low + 1, Math.round(target.max ?? 145));
        cloned.recovery_hr_min = low;
        cloned.recovery_hr_max = high;
      } else {
        delete cloned.recovery_hr_min;
        delete cloned.recovery_hr_max;
      }
      return cloned;
    }

    // Main interval / run / walk target
    if (target.kind === "hr_range") {
      const low = Math.max(60, Math.round(target.min ?? 150));
      const high = Math.max(low + 1, Math.round(target.max ?? 170));
      cloned.hr_min = low;
      cloned.hr_max = high;
    } else if (target.kind === "hr_zone") {
      const z = Math.max(1, Math.min(5, Math.round(target.zone ?? 3)));
      cloned.hr_zone = `Z${z}`;
      delete cloned.hr_min;
      delete cloned.hr_max;
    }
    return cloned;
  }

  if (stepId.startsWith("flat:")) {
    const step = locateFlatStep(cloned, stepId);
    if (!step) return cloned;
    delete step.hr_zone;
    delete step.hr_min;
    delete step.hr_max;
    delete step.power_zone;
    delete step.pace_min;
    delete step.pace_max;
    delete step.pace_min_s;
    delete step.pace_max_s;

    if (target.kind === "hr_zone") {
      step.hr_zone = `Z${Math.max(1, Math.min(5, Math.round(target.zone ?? 3)))}`;
    } else if (target.kind === "hr_range") {
      step.hr_min = Math.max(60, Math.round(target.min ?? 140));
      step.hr_max = Math.max((step.hr_min as number) + 1, Math.round(target.max ?? 160));
    } else if (target.kind === "pace_range") {
      const fast = Math.min(target.min ?? 440, target.max ?? 470);
      const slow = Math.max(target.min ?? 440, target.max ?? 470);
      step.pace_min = formatPaceSec(fast);
      step.pace_max = formatPaceSec(slow);
    } else if (target.kind === "power_zone") {
      step.power_zone = Math.max(1, Math.min(7, Math.round(target.zone ?? 3)));
    }
    return cloned;
  }

  return cloned;
}
