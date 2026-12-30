export function formatMiles(meters: number | null | undefined): string {
  if (!meters || meters <= 0) return "0.0 mi";
  return `${(meters / 1609.344).toFixed(1)} mi`;
}

export function formatDuration(seconds: number | null | undefined): string {
  if (!seconds || seconds <= 0) return "0m";
  const totalMin = Math.round(seconds / 60);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

export function formatPace(distanceMeters: number, durationSeconds: number): string | null {
  if (!distanceMeters || distanceMeters < 200 || !durationSeconds) return null;
  const miles = distanceMeters / 1609.344;
  const secPerMile = durationSeconds / miles;
  if (secPerMile < 180 || secPerMile > 1500) return null;
  const mins = Math.floor(secPerMile / 60);
  const secs = Math.round(secPerMile % 60);
  return `${mins}:${secs.toString().padStart(2, "0")} /mi`;
}

export function formatSleepHours(seconds: number | null | undefined): string {
  if (!seconds || seconds <= 0) return "—";
  const totalMin = Math.round(seconds / 60);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m.toString().padStart(2, "0")}m`;
}

export function formatSignedMinutes(minutes: number | null | undefined): string | null {
  if (minutes == null || !Number.isFinite(minutes)) return null;
  const rounded = Math.round(minutes);
  if (Math.abs(rounded) < 3) return "On baseline";
  const sign = rounded > 0 ? "+" : "−";
  const abs = Math.abs(rounded);
  if (abs >= 60) {
    const h = Math.floor(abs / 60);
    const m = abs % 60;
    return m > 0 ? `${sign}${h}h ${m}m` : `${sign}${h}h`;
  }
  return `${sign}${abs}m`;
}

export function formatSignedDelta(
  delta: number | null | undefined,
  unit = ""
): string | null {
  if (delta == null || !Number.isFinite(delta)) return null;
  const rounded = Math.round(delta);
  if (rounded === 0) return "On baseline";
  const sign = rounded > 0 ? "+" : "−";
  return `${sign}${Math.abs(rounded)}${unit ? ` ${unit}` : ""}`;
}

export function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return "Not synced yet";
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return "Not synced yet";
  const diffMin = Math.max(0, Math.round((Date.now() - dt.getTime()) / 60000));
  if (diffMin < 1) return "Synced just now";
  if (diffMin < 60) return `Synced ${diffMin}m ago`;
  const hrs = Math.round(diffMin / 60);
  if (hrs < 24) return `Synced ${hrs}h ago`;
  return `Synced ${Math.round(hrs / 24)}d ago`;
}

export function formatShortDate(dateStr: string): string {
  const clean = dateStr.slice(0, 10);
  const dt = new Date(`${clean}T12:00:00`);
  if (Number.isNaN(dt.getTime())) return clean;
  return dt.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function formatWeekday(dateStr: string): string {
  const dt = new Date(`${dateStr.slice(0, 10)}T12:00:00`);
  if (Number.isNaN(dt.getTime())) return dateStr.slice(5);
  return dt.toLocaleDateString(undefined, { weekday: "short" }).slice(0, 2);
}

export function shortModelLabel(model: string | null | undefined): string {
  if (!model) return "";
  const low = model.toLowerCase();
  const verMatch = low.match(/(\d+)[.-](\d+)/);
  const ver = verMatch ? ` ${verMatch[1]}.${verMatch[2]}` : "";
  if (low.includes("haiku")) return `Fast (Haiku${ver})`;
  if (low.includes("sonnet")) return `Coach (Sonnet${ver})`;
  if (low.includes("opus")) return `Opus${ver}`;
  return model;
}

export function formatCostUsd(cost: number | null | undefined): string {
  if (cost == null || cost <= 0) return "";
  if (cost < 0.001) return "<$0.001";
  if (cost < 0.1) return `$${cost.toFixed(3)}`;
  return `$${cost.toFixed(2)}`;
}

export function formatPaceSeconds(secPerMile: number | null | undefined): string {
  if (secPerMile == null || !Number.isFinite(secPerMile) || secPerMile <= 0) {
    return "—";
  }
  const rounded = Math.round(secPerMile);
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return `${mins}:${secs.toString().padStart(2, "0")} /mi`;
}

export function formatSplitDuration(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return "—";
  const rounded = Math.round(seconds);
  const h = Math.floor(rounded / 3600);
  const m = Math.floor((rounded % 3600) / 60);
  const s = rounded % 60;
  if (h > 0) {
    return `${h}:${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
  }
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export function formatElevationFeet(meters: number | null | undefined): string {
  if (meters == null || !Number.isFinite(meters)) return "—";
  return `${Math.round(meters * 3.28084).toLocaleString()} ft`;
}

export function formatSportLabel(sportType: string | null | undefined): string {
  if (!sportType) return "Activity";
  return sportType
    .replace(/_/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export function formatLongDate(dateStr: string): string {
  const clean = dateStr.slice(0, 10);
  const dt = new Date(`${clean}T12:00:00`);
  if (Number.isNaN(dt.getTime())) return clean;
  return dt.toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}
