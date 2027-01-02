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

export interface ActivitySplit {
  split_number: number;
  distance_m: number | null;
  distance_mi: number | null;
  duration_s: number | null;
  moving_duration_s: number | null;
  pace_s_per_mi: number | null;
  avg_hr: number | null;
  max_hr: number | null;
  elevation_gain_m: number | null;
  elevation_loss_m: number | null;
  avg_cadence: number | null;
  intensity_type: string | null;
}

export interface ActivityHrZone {
  zone: number;
  label: string;
  seconds: number;
  percentage: number;
  low_bpm: number | null;
  high_bpm: number | null;
}

export interface ActivityDetailSummary {
  activity_id: string;
  date: string;
  name: string;
  sport_type: string;
  distance_m: number;
  duration_s: number;
  moving_duration_s: number | null;
  pace_s_per_mi: number | null;
  avg_hr: number | null;
  max_hr: number | null;
  min_hr: number | null;
  calories: number | null;
  elevation_gain_m: number | null;
  elevation_loss_m: number | null;
  avg_cadence: number | null;
  training_effect: number | null;
  anaerobic_training_effect: number | null;
  training_load: number | null;
  description: string | null;
}

export interface ActivityDetailsResponse {
  activity_id: string;
  summary: ActivityDetailSummary;
  splits: ActivitySplit[];
  hr_zones: ActivityHrZone[];
  cached: boolean;
  source: string;
  fetched_at: string | null;
  message: string | null;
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

export interface ReadinessBaseline {
  avg: number;
  range_low: number;
  range_high: number;
  delta: number;
  delta_pct: number;
  sample_days: number;
}

export interface SleepBaseline {
  avg: number;
  delta_minutes: number;
  sample_days: number;
}

export interface NumericBaseline {
  avg: number;
  delta: number;
  sample_days: number;
}

export interface HealthBaselines {
  window_days: number;
  readiness: ReadinessBaseline | null;
  sleep_seconds: SleepBaseline | null;
  hrv: NumericBaseline | null;
  body_battery: NumericBaseline | null;
  resting_hr?: NumericBaseline | null;
}

export interface TrainingStatusSummary {
  vo2_max: number | null;
  status: string | null;
  load_focus: string | null;
  acute_load: number | null;
  chronic_load: number | null;
  load_ratio: number | null;
  acwr_status: string | null;
  updated_at?: string | null;
}

export type RacePredictions = Partial<Record<"5K" | "10K" | "HM" | "M", string>>;

export interface FitnessSummary {
  training_status: TrainingStatusSummary | null;
  race_predictions: RacePredictions | null;
  race_predictions_updated_at?: string | null;
}

export interface ActivitiesPageResponse {
  activities: Activity[];
  total: number;
  offset: number;
  limit: number;
  has_more: boolean;
  sport: "runs" | "all";
}

export interface DashboardData {
  latest_health: DailyHealth | null;
  health_baselines?: HealthBaselines | null;
  health_trend: DailyHealth[];
  daily_volume: DailyVolume[];
  weekly_summary: {
    activity_count: number;
    distance_m: number;
    duration_s: number;
  };
  activities: Activity[];
  activities_total?: number;
  activities_has_more?: boolean;
  all_activities_total?: number;
  upcoming_workouts?: WorkoutItem[];
  fitness?: FitnessSummary | null;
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
  web_search_requests?: number;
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

export interface ChatThread {
  id: string;
  title: string;
  archived: boolean;
  created_at: string;
  updated_at: string;
  message_count: number;
  cost_usd: number;
  last_message_at: string | null;
  last_message_preview: string | null;
}

export interface ChatHistoryResponse {
  session_id: string;
  thread?: ChatThread | null;
  has_anthropic_key: boolean;
  session_cost_usd: number;
  messages: ChatMessage[];
  workouts: Record<string, WorkoutItem>;
}

export type HealthLevel = "ok" | "warn" | "error";

export interface PM2ProcessInfo {
  name: string;
  pm_id: number | null;
  status: string;
  pid: number | null;
  uptime_seconds: number | null;
  restarts: number;
  memory_mb: number | null;
  cpu_percent: number | null;
  cron_restart: string | null;
}

export interface SystemRuntimeInfo {
  started_at: string;
  uptime_seconds: number;
  pid: number;
  hostname: string;
  platform: string;
  tz: string;
  pm2_available: boolean;
  pm2_processes: PM2ProcessInfo[];
  pm2_error: string | null;
}

export interface GarminTokenFile {
  name: string;
  exists: boolean;
  modified_at: string | null;
  age_seconds: number | null;
}

export interface GarminHealthInfo {
  health: "healthy" | "degraded" | "error";
  summary: string;
  tokens_dir: string;
  dir_exists: boolean;
  has_tokens: boolean;
  oauth1_present: boolean;
  oauth2_present: boolean;
  files: GarminTokenFile[];
  last_modified_at: string | null;
  oauth2_expires_at: string | null;
  oauth2_expires_in_seconds: number | null;
  oauth2_expired: boolean | null;
  refresh_expires_at: string | null;
  refresh_expires_in_seconds: number | null;
  refresh_expired: boolean | null;
  mcp_connected: boolean;
  mcp_tool_count: number;
  mcp_error: string | null;
}

export interface ModelSpendItem {
  model: string;
  cost_usd: number;
  request_count: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_creation_tokens: number;
  total_tokens: number;
}

export interface MonthlySpendSummary {
  month: string;
  label: string;
  cost_usd: number;
  request_count: number;
  total_tokens: number;
}

export interface ApiSpendSummary {
  current_month: {
    month: string;
    label: string;
    cost_usd: number;
    request_count: number;
    input_tokens: number;
    output_tokens: number;
    cache_read_tokens: number;
    cache_creation_tokens: number;
    total_tokens: number;
    by_model: ModelSpendItem[];
  };
  previous_months: MonthlySpendSummary[];
  all_time: {
    cost_usd: number;
    request_count: number;
    total_tokens: number;
  };
}

export interface SystemSyncInfo {
  running: boolean;
  schedule: string;
  tz: string;
  last_run: SyncRun | null;
  scheduled_summary: {
    last_scheduled: SyncRun | null;
    last_8am: SyncRun | null;
    last_2pm: SyncRun | null;
    last_10pm: SyncRun | null;
  };
  recent_runs: SyncRun[];
}

export interface SystemClaudeInfo {
  has_anthropic_key: boolean;
  models: {
    fast: string;
    coach: string;
  };
  spend: ApiSpendSummary;
}

export interface SystemStatusData {
  overall_status: HealthLevel;
  checked_at: string;
  runtime: SystemRuntimeInfo;
  garmin: GarminHealthInfo;
  sync: SystemSyncInfo;
  claude: SystemClaudeInfo;
}

export interface CoachMemoryRevision {
  id: number;
  source: "coach" | "user" | "revert" | "initial" | string;
  section: string | null;
  reason: string;
  char_count: number;
  created_at: string;
}

export interface RunningDigestInfo {
  markdown: string;
  char_count: number;
  estimated_tokens: number;
  activity_count: number;
  run_count: number;
  health_days: number;
  span_days: number;
  earliest_activity_date: string | null;
  has_race_predictions: boolean;
  has_training_status: boolean;
  last_sync: string | null;
}

export interface CoachMemoryResponse {
  content: string;
  has_content: boolean;
  char_count: number;
  max_chars: number;
  estimated_tokens: number;
  updated_at: string | null;
  sections: Array<{ key: string; title: string }>;
  revisions: CoachMemoryRevision[];
  digest?: RunningDigestInfo;
  changed?: boolean;
  reverted_to?: number;
}

export type StreamEvent =
  | { type: "meta"; model: string; tier: "fast" | "coach"; mode: ModelMode; reason: string; web_search?: boolean }
  | { type: "tool_start"; name: string; input: Record<string, unknown> }
  | { type: "tool_end"; name: string; is_write_draft: boolean; summary: string }
  | { type: "memory_updated"; section: string; reason: string; revision_id?: number | null }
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

export function fetchActivities(
  sport: "runs" | "all" = "runs",
  offset = 0,
  limit = 15
): Promise<ActivitiesPageResponse> {
  const params = new URLSearchParams({
    sport,
    offset: String(Math.max(0, offset)),
    limit: String(limit),
  });
  return apiJson<ActivitiesPageResponse>(`/api/activities?${params.toString()}`);
}

export function fetchActivityDetails(
  activityId: string,
  refresh = false
): Promise<ActivityDetailsResponse> {
  const qs = refresh ? "?refresh=true" : "";
  return apiJson<ActivityDetailsResponse>(
    `/api/activities/${encodeURIComponent(activityId)}/details${qs}`
  );
}

export function fetchSystemStatus(): Promise<SystemStatusData> {
  return apiJson<SystemStatusData>("/api/system/status");
}

export function triggerManualSync(): Promise<SyncRun> {
  return apiJson<SyncRun>("/api/sync?trigger=manual", { method: "POST" });
}

export function fetchCoachMemory(): Promise<CoachMemoryResponse> {
  return apiJson<CoachMemoryResponse>("/api/memory");
}

export function saveCoachMemory(
  content: string,
  reason = "Manual edit"
): Promise<CoachMemoryResponse> {
  return apiJson<CoachMemoryResponse>("/api/memory", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content, reason }),
  });
}

export function revertCoachMemory(revisionId: number): Promise<CoachMemoryResponse> {
  return apiJson<CoachMemoryResponse>(`/api/memory/revert/${revisionId}`, {
    method: "POST",
  });
}

export function fetchChatThreads(
  includeArchived = true
): Promise<{ threads: ChatThread[] }> {
  const qs = includeArchived ? "?include_archived=true" : "";
  return apiJson<{ threads: ChatThread[] }>(`/api/chat/threads${qs}`);
}

export function createChatThread(title: string): Promise<{ thread: ChatThread }> {
  return apiJson<{ thread: ChatThread }>("/api/chat/threads", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title }),
  });
}

export function updateChatThread(
  threadId: string,
  patch: { title?: string; archived?: boolean }
): Promise<{ thread: ChatThread }> {
  return apiJson<{ thread: ChatThread }>(
    `/api/chat/threads/${encodeURIComponent(threadId)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    }
  );
}

export function deleteChatThread(
  threadId: string
): Promise<{ ok: boolean; deleted_id: string }> {
  return apiJson<{ ok: boolean; deleted_id: string }>(
    `/api/chat/threads/${encodeURIComponent(threadId)}`,
    {
      method: "DELETE",
    }
  );
}

export function fetchChatHistory(
  sessionId = "default"
): Promise<ChatHistoryResponse> {
  return apiJson<ChatHistoryResponse>(
    `/api/chat/history?session_id=${encodeURIComponent(sessionId)}`
  );
}

export function clearChatHistory(
  sessionId = "default"
): Promise<{ ok: boolean; session_id?: string }> {
  return apiJson<{ ok: boolean; session_id?: string }>(
    `/api/chat/history?session_id=${encodeURIComponent(sessionId)}`,
    { method: "DELETE" }
  );
}

export function fetchWorkouts(): Promise<{ workouts: WorkoutItem[] }> {
  return apiJson<{ workouts: WorkoutItem[] }>("/api/workouts");
}

export function updateWorkoutDraft(
  id: string,
  patch: Partial<Pick<WorkoutItem, "name" | "description" | "scheduled_date" | "payload">>
): Promise<{ workout: WorkoutItem }> {
  return apiJson<{ workout: WorkoutItem }>(`/api/workouts/${id}`, {
    method: "PATCH",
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
  onEvent: (event: StreamEvent) => void,
  sessionId = "default",
  signal?: AbortSignal,
  webSearch = false
): Promise<void> {
  const res = await fetch("/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      message,
      mode,
      session_id: sessionId,
      web_search: webSearch,
    }),
    signal,
  });

  if (!res.ok || !res.body) {
    throw new Error(`Chat request failed (${res.status})`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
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
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore if already released
    }
  }
}
