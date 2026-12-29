export type ModelMode = "auto" | "fast" | "coach";

export interface Activity {
  activity_id: string;
  date: string;
  name: string;
  sport_type: string;
  distance_m: number;
  duration_s: number;
  avg_hr: number | null;
  max_hr: number | null;
  calories: number | null;
  elevation_m: number | null;
}

export interface DailyHealth {
  date: string;
  sleep_score: number | null;
  sleep_seconds: number | null;
  hrv: number | null;
  hrv_status: string | null;
  body_battery: number | null;
  readiness_score: number | null;
  resting_hr: number | null;
  steps: number | null;
}

export interface SyncRun {
  id: number;
  trigger: string;
  status: string;
  items_added: number;
  details: string;
  ran_at: string;
}

export interface DailyVolume {
  date: string;
  distance_m: number;
  duration_s: number;
  activity_count: number;
  readiness_score: number | null;
  sleep_score: number | null;
}

export interface DashboardData {
  latest_health: DailyHealth | null;
  health_trend: DailyHealth[];
  daily_volume: DailyVolume[];
  weekly_summary: {
    activity_count: number;
    distance_m: number;
    duration_s: number;
  };
  activities: Activity[];
  pending_workout_count: number;
  last_sync: SyncRun | null;
  sync_running: boolean;
  has_garmin_tokens: boolean;
  has_anthropic_key: boolean;
  mcp_connected: boolean;
  mcp_tool_count: number;
}

export interface WorkoutItem {
  id: string;
  name: string;
  description: string;
  tool_name: string;
  payload: Record<string, unknown>;
  status: "draft" | "approved" | "pushed" | "rejected" | "failed";
  garmin_id: string | null;
  scheduled_date: string | null;
  error_message: string | null;
  created_at: string;
  updated_at: string;
}

export interface ToolCallTrace {
  name: string;
  is_write_draft?: boolean;
  summary?: string;
}

export interface ChatUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
}

export interface ChatMessage {
  id: number;
  session_id: string;
  role: "user" | "assistant";
  content: string;
  model_used: string | null;
  tool_calls: ToolCallTrace[];
  workout_ids: string[];
  cost_usd?: number;
  usage?: ChatUsage;
  created_at: string;
}

export interface ChatHistoryResponse {
  session_id: string;
  has_anthropic_key: boolean;
  session_cost_usd: number;
  messages: ChatMessage[];
  workouts: Record<string, WorkoutItem>;
}

export type StreamEvent =
  | { type: "meta"; model: string; tier: "fast" | "coach"; mode: ModelMode; reason: string }
  | { type: "tool_start"; name: string; input: Record<string, unknown> }
  | { type: "tool_end"; name: string; is_write_draft: boolean; summary: string }
  | { type: "workout_draft"; workout: WorkoutItem }
  | { type: "delta"; text: string }
  | { type: "done"; message: ChatMessage; session_cost_usd?: number }
  | { type: "error"; message: string };

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    let detail = `Request failed (${res.status})`;
    try {
      const body = await res.json();
      if (body.detail) detail = String(body.detail);
    } catch {
      // ignore non-JSON body
    }
    throw new Error(detail);
  }
  return (await res.json()) as T;
}

export function fetchDashboard(): Promise<DashboardData> {
  return apiJson<DashboardData>("/api/dashboard");
}

export function triggerManualSync(): Promise<SyncRun> {
  return apiJson<SyncRun>("/api/sync?trigger=manual", { method: "POST" });
}

export function fetchChatHistory(): Promise<ChatHistoryResponse> {
  return apiJson<ChatHistoryResponse>("/api/chat/history");
}

export function clearChatHistory(): Promise<{ ok: boolean }> {
  return apiJson<{ ok: boolean }>("/api/chat/history", { method: "DELETE" });
}

export function fetchWorkouts(): Promise<{ workouts: WorkoutItem[] }> {
  return apiJson<{ workouts: WorkoutItem[] }>("/api/workouts");
}

export function updateWorkoutDraft(
  id: string,
  patch: Partial<Pick<WorkoutItem, "name" | "description" | "scheduled_date" | "payload">>
): Promise<{ workout: WorkoutItem }> {
  return apiJson<{ workout: WorkoutItem }>(`/api/workouts/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
}

export function approveWorkout(id: string): Promise<{ workout: WorkoutItem }> {
  return apiJson<{ workout: WorkoutItem }>(`/api/workouts/${id}/approve`, {
    method: "POST",
  });
}

export function rejectWorkout(id: string): Promise<{ workout: WorkoutItem }> {
  return apiJson<{ workout: WorkoutItem }>(`/api/workouts/${id}/reject`, {
    method: "POST",
  });
}

export async function streamChat(
  message: string,
  mode: ModelMode,
  onEvent: (event: StreamEvent) => void
): Promise<void> {
  const res = await fetch("/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message, mode }),
  });

  if (!res.ok || !res.body) {
    throw new Error(`Chat request failed (${res.status})`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const chunks = buffer.split("\n\n");
    buffer = chunks.pop() ?? "";
    for (const chunk of chunks) {
      const line = chunk.trim();
      if (!line.startsWith("data:")) continue;
      const raw = line.slice(5).trim();
      if (!raw) continue;
      try {
        onEvent(JSON.parse(raw) as StreamEvent);
      } catch {
        // skip malformed frame
      }
    }
  }
}
