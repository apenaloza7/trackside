import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArchiveRestore,
  ArrowUp,
  BookOpen,
  ChevronDown,
  MessageSquare,
  Plus,
  RotateCcw,
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  clearChatHistory,
  createChatThread,
  deleteChatThread,
  fetchChatHistory,
  fetchChatThreads,
  streamChat,
  updateChatThread,
  type ChatMessage,
  type ChatThread,
  type ModelMode,
  type ToolCallTrace,
  type WorkoutItem,
} from "../api/client";
import { CoachMemorySheet } from "../components/CoachMemorySheet";
import { ModelPill } from "../components/ModelPill";
import { ThreadDrawer, formatThreadCost } from "../components/ThreadDrawer";
import { ToolBadge } from "../components/ToolBadge";
import { WorkoutCard } from "../components/WorkoutCard";
import { formatCostUsd, shortModelLabel } from "../utils/format";

interface CoachProps {
  onWorkoutChanged: () => void;
}

const ACTIVE_THREAD_STORAGE_KEY = "garmindash.active_thread_id";

const STARTER_PROMPTS = [
  "How is my recovery looking today based on sleep and HRV?",
  "Build a 5x1km threshold run for Thursday and schedule it for my watch.",
  "Check how many miles are on my running shoes right now.",
];

function readSavedThreadId(): string | null {
  try {
    return window.localStorage.getItem(ACTIVE_THREAD_STORAGE_KEY);
  } catch {
    return null;
  }
}

function saveThreadId(threadId: string) {
  try {
    window.localStorage.setItem(ACTIVE_THREAD_STORAGE_KEY, threadId);
  } catch {
    // ignore storage errors in private mode
  }
}

function usageTooltip(msg: ChatMessage): string | undefined {
  const u = msg.usage;
  if (!u || (!u.input_tokens && !u.output_tokens && !u.cache_read_input_tokens)) {
    return undefined;
  }
  const parts = [
    `In: ${u.input_tokens ?? 0}`,
    `Out: ${u.output_tokens ?? 0}`,
  ];
  if (u.cache_read_input_tokens) parts.push(`Cache hit: ${u.cache_read_input_tokens}`);
  if (u.cache_creation_input_tokens) parts.push(`Cache write: ${u.cache_creation_input_tokens}`);
  return parts.join(" | ");
}

export function Coach({ onWorkoutChanged }: CoachProps) {
  const [mode, setMode] = useState<ModelMode>("auto");
  const [hasKey, setHasKey] = useState(true);
  const [threads, setThreads] = useState<ChatThread[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerFocusCreate, setDrawerFocusCreate] = useState(false);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [memoryUpdatedBadge, setMemoryUpdatedBadge] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [sessionCost, setSessionCost] = useState(0);
  const [workouts, setWorkouts] = useState<Record<string, WorkoutItem>>({});
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [streamText, setStreamText] = useState("");
  const [streamModel, setStreamModel] = useState<string | null>(null);
  const [streamTools, setStreamTools] = useState<ToolCallTrace[]>([]);
  const [runningTool, setRunningTool] = useState<string | null>(null);
  const [streamWorkoutIds, setStreamWorkoutIds] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const historyReqRef = useRef(0);

  const selectThread = useCallback((threadId: string) => {
    setActiveThreadId(threadId);
    setConfirmClear(false);
    saveThreadId(threadId);
  }, []);

  const refreshThreads = useCallback(async (): Promise<ChatThread[]> => {
    const res = await fetchChatThreads(true);
    setThreads(res.threads);
    return res.threads;
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetchChatThreads(true)
      .then((res) => {
        if (cancelled) return;
        setThreads(res.threads);
        const saved = readSavedThreadId();
        const savedMatch = saved ? res.threads.find((t) => t.id === saved) : undefined;
        const firstActive = res.threads.find((t) => !t.archived) ?? res.threads[0];
        const chosen = savedMatch?.id ?? firstActive?.id ?? "default";
        selectThread(chosen);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "Could not load threads.");
        selectThread(readSavedThreadId() || "default");
      });
    return () => {
      cancelled = true;
    };
  }, [selectThread]);

  useEffect(() => {
    if (!activeThreadId) return;
    const reqId = ++historyReqRef.current;
    setError(null);
    setConfirmClear(false);

    fetchChatHistory(activeThreadId)
      .then((res) => {
        if (historyReqRef.current !== reqId) return;
        setHasKey(res.has_anthropic_key);
        setMessages(res.messages);
        setSessionCost(res.session_cost_usd ?? 0);
        setWorkouts(res.workouts);
      })
      .catch((err) => {
        if (historyReqRef.current !== reqId) return;
        setError(err instanceof Error ? err.message : "Could not load chat.");
      });
  }, [activeThreadId]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, streamText, streamTools, runningTool]);

  const activeThread = threads.find((t) => t.id === activeThreadId) ?? null;

  async function sendPrompt(text: string) {
    const clean = text.trim();
    const targetSessionId = activeThreadId ?? "default";
    if (!clean || streaming) return;

    setInput("");
    setError(null);
    setConfirmClear(false);
    setStreaming(true);
    setStreamText("");
    setStreamModel(null);
    setStreamTools([]);
    setRunningTool(null);
    setStreamWorkoutIds([]);

    const optimisticUser: ChatMessage = {
      id: Date.now(),
      session_id: targetSessionId,
      role: "user",
      content: clean,
      model_used: null,
      tool_calls: [],
      workout_ids: [],
      created_at: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, optimisticUser]);

    try {
      await streamChat(
        clean,
        mode,
        (event) => {
          if (event.type === "meta") {
            setStreamModel(event.model);
          } else if (event.type === "delta") {
            setStreamText((prev) => prev + event.text);
          } else if (event.type === "tool_start") {
            setRunningTool(event.name);
          } else if (event.type === "tool_end") {
            setRunningTool(null);
            setStreamTools((prev) => [
              ...prev,
              {
                name: event.name,
                is_write_draft: event.is_write_draft,
                summary: event.summary,
              },
            ]);
          } else if (event.type === "memory_updated") {
            setMemoryUpdatedBadge(event.section);
          } else if (event.type === "workout_draft") {
            setWorkouts((prev) => ({ ...prev, [event.workout.id]: event.workout }));
            setStreamWorkoutIds((prev) =>
              prev.includes(event.workout.id) ? prev : [...prev, event.workout.id]
            );
            onWorkoutChanged();
          } else if (event.type === "done") {
            setMessages((prev) => [...prev, event.message]);
            if (typeof event.session_cost_usd === "number") {
              setSessionCost(event.session_cost_usd);
            } else if (event.message.cost_usd) {
              setSessionCost((prev) => prev + (event.message.cost_usd ?? 0));
            }
            setStreamText("");
            setStreamTools([]);
            setStreamWorkoutIds([]);
            setRunningTool(null);
            void refreshThreads();
          } else if (event.type === "error") {
            setError(event.message);
          }
        },
        targetSessionId
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Streaming failed.");
    } finally {
      setStreaming(false);
    }
  }

  async function handleClear() {
    const targetSessionId = activeThreadId ?? "default";
    await clearChatHistory(targetSessionId);
    setMessages([]);
    setSessionCost(0);
    setConfirmClear(false);
    setError(null);
    void refreshThreads();
  }

  async function handleCreateThread(title: string) {
    const { thread } = await createChatThread(title);
    await refreshThreads();
    selectThread(thread.id);
    setMessages([]);
    setSessionCost(0);
    setWorkouts({});
    setDrawerOpen(false);
  }

  async function handleRenameThread(threadId: string, title: string) {
    const { thread } = await updateChatThread(threadId, { title });
    setThreads((prev) => prev.map((t) => (t.id === threadId ? thread : t)));
  }

  async function handleArchiveToggle(threadId: string, archived: boolean) {
    await updateChatThread(threadId, { archived });
    const updatedList = await refreshThreads();
    if (archived && threadId === activeThreadId) {
      const nextActive = updatedList.find((t) => !t.archived) ?? updatedList[0];
      if (nextActive) selectThread(nextActive.id);
    }
  }

  async function handleDeleteThread(threadId: string) {
    await deleteChatThread(threadId);
    const updatedList = await refreshThreads();
    if (threadId === activeThreadId) {
      const nextActive = updatedList.find((t) => !t.archived) ?? updatedList[0];
      if (nextActive) selectThread(nextActive.id);
    }
  }

  function handleWorkoutUpdate(updated: WorkoutItem) {
    setWorkouts((prev) => ({ ...prev, [updated.id]: updated }));
    onWorkoutChanged();
  }

  function openDrawer(focusCreate = false) {
    setDrawerFocusCreate(focusCreate);
    setDrawerOpen(true);
    void refreshThreads();
  }

  return (
    <>
      <div className="chat-subbar">
        <button
          type="button"
          className="thread-trigger"
          disabled={streaming}
          onClick={() => openDrawer(false)}
          aria-label="Switch coach thread"
        >
          <MessageSquare size={14} strokeWidth={1.75} className="thread-trigger-icon" />
          <span className="thread-trigger-title">
            {activeThread?.title ?? "Daily Check-ins"}
          </span>
          {activeThread?.archived && <span className="pill">Archived</span>}
          <ChevronDown size={14} strokeWidth={1.75} className="thread-trigger-caret" />
        </button>

        <div className="chat-subbar-right">
          {sessionCost > 0 && (
            <span
              className="chat-session-cost num"
              title="Estimated API cost for messages in this thread"
            >
              {formatThreadCost(sessionCost)}
            </span>
          )}
          <button
            type="button"
            className={`memory-trigger-btn ${memoryUpdatedBadge ? "updated" : ""}`}
            disabled={streaming}
            onClick={() => {
              setMemoryUpdatedBadge(null);
              setMemoryOpen(true);
            }}
            aria-label="Open Coach Memory and Running Digest"
            title={
              memoryUpdatedBadge
                ? `Memory updated: ${memoryUpdatedBadge}`
                : "Coach Memory & Running Digest"
            }
          >
            <BookOpen size={14} strokeWidth={1.75} />
            <span>Memory</span>
            {memoryUpdatedBadge && <span className="memory-dot" aria-hidden="true" />}
          </button>
          <button
            type="button"
            className="btn-icon"
            disabled={streaming}
            onClick={() => openDrawer(true)}
            aria-label="New coach thread"
            title="New thread"
          >
            <Plus size={16} strokeWidth={1.75} />
          </button>
        </div>
      </div>

      <div className="chat-scroll">
        {!hasKey && (
          <div className="notice-banner danger">
            <span>
              Add <code>ANTHROPIC_API_KEY</code> to <code>.env</code> and restart{" "}
              <code>garmin-web</code> to activate AI Coach.
            </span>
          </div>
        )}

        {activeThread?.archived && (
          <div className="notice-banner">
            <span>This thread is archived.</span>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={streaming}
              onClick={() => handleArchiveToggle(activeThread.id, false)}
            >
              <ArchiveRestore size={14} strokeWidth={1.75} />
              <span>Unarchive</span>
            </button>
          </div>
        )}

        {error && <div className="notice-banner danger">{error}</div>}

        {messages.length === 0 && !streaming && (
          <div className="empty-state left">
            <h3>{activeThread?.title ?? "Ask your Trackside Coach"}</h3>
            <p>
              Auto routes quick stat checks to Haiku and workout design to Sonnet.
              Drafted workouts always wait for your approval before pushing to your
              watch.
            </p>
            <div className="prompt-chips">
              {STARTER_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  className="prompt-chip"
                  disabled={!hasKey}
                  onClick={() => sendPrompt(prompt)}
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((msg) => {
          const msgCost = formatCostUsd(msg.cost_usd);
          return (
            <div key={msg.id} className={`chat-turn ${msg.role}`}>
              <div className={`msg-bubble ${msg.role}`}>
                {msg.role === "assistant" && (msg.model_used || msgCost) && (
                  <div className="msg-meta-row">
                    <span>{shortModelLabel(msg.model_used)}</span>
                    {msgCost && (
                      <span className="msg-cost num" title={usageTooltip(msg)}>
                        {msgCost}
                      </span>
                    )}
                  </div>
                )}
                {msg.role === "assistant" && msg.tool_calls.length > 0 && (
                  <ToolBadge tools={msg.tool_calls} />
                )}
                {msg.role === "assistant" ? (
                  <div className="md-body">
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>
                      {msg.content}
                    </ReactMarkdown>
                  </div>
                ) : (
                  <div>{msg.content}</div>
                )}
              </div>

              {msg.workout_ids.map((wid) => {
                const wk = workouts[wid];
                if (!wk) return null;
                return (
                  <div key={wid} className="chat-workout-wrap">
                    <WorkoutCard workout={wk} onUpdated={handleWorkoutUpdate} />
                  </div>
                );
              })}
            </div>
          );
        })}

        {streaming && (
          <div className="chat-turn assistant">
            <div className="msg-bubble assistant">
              {streamModel && (
                <div className="msg-meta-row">
                  <span>{shortModelLabel(streamModel)}</span>
                </div>
              )}
              <ToolBadge tools={streamTools} runningTool={runningTool} />
              <div className="md-body">
                {streamText ? (
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>
                    {streamText}
                  </ReactMarkdown>
                ) : (
                  <p>{runningTool ? "Checking Garmin data..." : "Thinking..."}</p>
                )}
              </div>
            </div>

            {streamWorkoutIds.map((wid) => {
              const wk = workouts[wid];
              if (!wk) return null;
              return (
                <div key={wid} className="chat-workout-wrap">
                  <WorkoutCard workout={wk} onUpdated={handleWorkoutUpdate} />
                </div>
              );
            })}
          </div>
        )}

        <div ref={endRef} />
      </div>

      <div className="chat-composer">
        <div className="composer-controls">
          <ModelPill value={mode} onChange={setMode} disabled={streaming} />
          {messages.length > 0 &&
            (confirmClear ? (
              <div className="composer-clear-confirm">
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  disabled={streaming}
                  onClick={handleClear}
                >
                  Clear chat
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={streaming}
                  onClick={() => setConfirmClear(false)}
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={streaming}
                onClick={() => setConfirmClear(true)}
                aria-label="Clear chat history"
              >
                <RotateCcw size={14} strokeWidth={1.75} />
                <span>Clear</span>
              </button>
            ))}
        </div>

        <form
          className="composer-form"
          onSubmit={(e) => {
            e.preventDefault();
            sendPrompt(input);
          }}
        >
          <textarea
            className="composer-input"
            rows={1}
            value={input}
            disabled={!hasKey || streaming}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                sendPrompt(input);
              }
            }}
            placeholder={
              hasKey
                ? "Ask about recovery, runs, or build a workout"
                : "Add ANTHROPIC_API_KEY in .env to chat"
            }
          />
          <button
            type="submit"
            className="btn-send"
            disabled={!hasKey || streaming || !input.trim()}
            aria-label="Send message"
          >
            <ArrowUp size={18} strokeWidth={1.75} />
          </button>
        </form>
      </div>

      <ThreadDrawer
        open={drawerOpen}
        threads={threads}
        activeThreadId={activeThreadId ?? "default"}
        busy={streaming}
        focusCreate={drawerFocusCreate}
        onClose={() => setDrawerOpen(false)}
        onSelect={selectThread}
        onCreate={handleCreateThread}
        onRename={handleRenameThread}
        onArchiveToggle={handleArchiveToggle}
        onDelete={handleDeleteThread}
      />

      <CoachMemorySheet
        open={memoryOpen}
        onClose={() => setMemoryOpen(false)}
      />
    </>
  );
}
