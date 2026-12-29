import { useEffect, useRef, useState } from "react";
import { ArrowUp, RotateCcw } from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  clearChatHistory,
  fetchChatHistory,
  streamChat,
  type ChatMessage,
  type ModelMode,
  type ToolCallTrace,
  type WorkoutItem,
} from "../api/client";
import { ModelPill } from "../components/ModelPill";
import { ToolBadge } from "../components/ToolBadge";
import { WorkoutCard } from "../components/WorkoutCard";
import { formatCostUsd, shortModelLabel } from "../utils/format";

interface CoachProps {
  onWorkoutChanged: () => void;
}

const STARTER_PROMPTS = [
  "How is my recovery looking today based on sleep and HRV?",
  "Build a 5x1km threshold run for Thursday and schedule it for my watch.",
  "Check how many miles are on my running shoes right now.",
];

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

  useEffect(() => {
    fetchChatHistory()
      .then((res) => {
        setHasKey(res.has_anthropic_key);
        setMessages(res.messages);
        setSessionCost(res.session_cost_usd ?? 0);
        setWorkouts(res.workouts);
      })
      .catch((err) => setError(err instanceof Error ? err.message : "Could not load chat."));
  }, []);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, streamText, streamTools, runningTool]);

  async function sendPrompt(text: string) {
    const clean = text.trim();
    if (!clean || streaming) return;

    setInput("");
    setError(null);
    setStreaming(true);
    setStreamText("");
    setStreamModel(null);
    setStreamTools([]);
    setRunningTool(null);
    setStreamWorkoutIds([]);

    const optimisticUser: ChatMessage = {
      id: Date.now(),
      session_id: "default",
      role: "user",
      content: clean,
      model_used: null,
      tool_calls: [],
      workout_ids: [],
      created_at: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, optimisticUser]);

    try {
      await streamChat(clean, mode, (event) => {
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
        } else if (event.type === "error") {
          setError(event.message);
        }
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Streaming failed.");
    } finally {
      setStreaming(false);
    }
  }

  async function handleClear() {
    await clearChatHistory();
    setMessages([]);
    setSessionCost(0);
    setError(null);
  }

  function handleWorkoutUpdate(updated: WorkoutItem) {
    setWorkouts((prev) => ({ ...prev, [updated.id]: updated }));
    onWorkoutChanged();
  }

  const formattedSessionCost = formatCostUsd(sessionCost);

  return (
    <>
      {messages.length > 0 && (
        <div className="chat-subbar">
          <span className="chat-subbar-label">Coach session</span>
          <span className="chat-session-cost num" title="Estimated API cost for messages in this chat">
            {formattedSessionCost ? `Est. ${formattedSessionCost}` : "Est. $0.000"}
          </span>
        </div>
      )}

      <div className="chat-scroll">
        {!hasKey && (
          <div className="notice-banner signal">
            Add <code>ANTHROPIC_API_KEY</code> to <code>.env</code> and restart{" "}
            <code>garmin-web</code> to activate AI Coach. Your Dashboard and Garmin
            Sync already work without it.
          </div>
        )}

        {error && <div className="notice-banner signal">{error}</div>}

        {messages.length === 0 && !streaming && (
          <div className="empty-state" style={{ textAlign: "left" }}>
            <h3>Ask your Garmin Coach</h3>
            <p>
              Auto mode routes quick stat checks to Haiku and workout design to
              Sonnet. Any workout created waits for your approval before pushing to
              your watch.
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
            <div
              key={msg.id}
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 8,
                alignItems: msg.role === "user" ? "flex-end" : "flex-start",
              }}
            >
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
                  <div key={wid} style={{ width: "100%" }}>
                    <WorkoutCard workout={wk} onUpdated={handleWorkoutUpdate} />
                  </div>
                );
              })}
            </div>
          );
        })}

        {streaming && (
          <div style={{ display: "flex", flexDirection: "column", gap: 8, alignItems: "flex-start" }}>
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
                <div key={wid} style={{ width: "100%" }}>
                  <WorkoutCard workout={wk} onUpdated={handleWorkoutUpdate} />
                </div>
              );
            })}
          </div>
        )}

        <div ref={endRef} />
      </div>

      {/* Pinned bottom composer with 3-way Auto | Fast | Coach pill */}
      <div className="chat-composer">
        <div className="composer-controls">
          <ModelPill value={mode} onChange={setMode} disabled={streaming} />
          {messages.length > 0 && (
            <button
              type="button"
              className="btn-ghost"
              style={{ padding: "5px 10px", fontSize: "0.78rem" }}
              disabled={streaming}
              onClick={handleClear}
            >
              <RotateCcw size={12} />
              <span>Clear chat</span>
            </button>
          )}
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
            <ArrowUp size={18} />
          </button>
        </form>
      </div>
    </>
  );
}
