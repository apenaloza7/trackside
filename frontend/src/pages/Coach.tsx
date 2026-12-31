import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Activity,
  ArchiveRestore,
  ArrowDown,
  ArrowUp,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Footprints,
  Globe,
  HeartPulse,
  MessageSquare,
  Moon,
  MoreHorizontal,
  Plus,
  RotateCcw,
  Sparkles,
  Square,
  Sun,
  Timer,
} from "lucide-react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  clearChatHistory,
  createChatThread,
  deleteChatThread,
  fetchChatHistory,
  fetchChatThreads,
  streamChat,
  updateChatThread,
  type ChatHistoryResponse,
  type ChatMessage,
  type ChatThread,
  type HealthLevel,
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
import type { Theme } from "../utils/theme";

interface CoachProps {
  isActive?: boolean;
  onWorkoutChanged: () => void;
  theme: Theme;
  onToggleTheme: () => void;
  onOpenStatus: () => void;
  systemHealth: HealthLevel | "muted";
}

const ACTIVE_THREAD_STORAGE_KEY = "garmindash.active_thread_id";
const ACTIVE_THREAD_TITLE_STORAGE_KEY = "garmindash.active_thread_title";
const WEB_SEARCH_STORAGE_KEY = "garmindash.web_search_enabled";

const MARKDOWN_COMPONENTS: Components = {
  a: ({ href, children, ...props }) => (
    <a href={href} target="_blank" rel="noopener noreferrer" {...props}>
      {children}
    </a>
  ),
};

const STARTER_PROMPTS = [
  {
    text: "How is my recovery looking today based on sleep and HRV?",
    Icon: HeartPulse,
  },
  {
    text: "Build a 5x1km threshold run for Thursday and schedule it for my watch.",
    Icon: Timer,
  },
  {
    text: "Check how many miles are on my running shoes right now.",
    Icon: Footprints,
  },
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

function readSavedThreadTitle(): string | null {
  try {
    return window.localStorage.getItem(ACTIVE_THREAD_TITLE_STORAGE_KEY);
  } catch {
    return null;
  }
}

function saveThreadTitle(title: string) {
  try {
    window.localStorage.setItem(ACTIVE_THREAD_TITLE_STORAGE_KEY, title);
  } catch {
    // ignore storage errors in private mode
  }
}

function readSavedWebSearch(): boolean {
  try {
    return window.localStorage.getItem(WEB_SEARCH_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

function saveWebSearch(enabled: boolean) {
  try {
    window.localStorage.setItem(WEB_SEARCH_STORAGE_KEY, enabled ? "true" : "false");
  } catch {
    // ignore storage errors in private mode
  }
}

function usageTooltip(msg: ChatMessage): string | undefined {
  const u = msg.usage;
  if (
    !u ||
    (!u.input_tokens &&
      !u.output_tokens &&
      !u.cache_read_input_tokens &&
      !u.web_search_requests)
  ) {
    return undefined;
  }
  const parts = [
    `In: ${u.input_tokens ?? 0}`,
    `Out: ${u.output_tokens ?? 0}`,
  ];
  if (u.cache_read_input_tokens) parts.push(`Cache hit: ${u.cache_read_input_tokens}`);
  if (u.cache_creation_input_tokens) parts.push(`Cache write: ${u.cache_creation_input_tokens}`);
  if (u.web_search_requests) parts.push(`Web: ${u.web_search_requests}`);
  return parts.join(" | ");
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to textarea copy fallback
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    area.style.pointerEvents = "none";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

export function Coach({
  isActive = true,
  onWorkoutChanged,
  theme,
  onToggleTheme,
  onOpenStatus,
  systemHealth,
}: CoachProps) {
  const [mode, setMode] = useState<ModelMode>("auto");
  const [webSearch, setWebSearch] = useState<boolean>(() => readSavedWebSearch());
  const [hasKey, setHasKey] = useState(true);
  const [threads, setThreads] = useState<ChatThread[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string>(
    () => readSavedThreadId() || "default"
  );
  const [fallbackThreadTitle, setFallbackThreadTitle] = useState<string>(
    () => readSavedThreadTitle() || "Daily Check-ins"
  );
  const [loadedThreadId, setLoadedThreadId] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerFocusCreate, setDrawerFocusCreate] = useState(false);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [memoryUpdatedBadge, setMemoryUpdatedBadge] = useState<string | null>(null);
  const [overflowOpen, setOverflowOpen] = useState(false);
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
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [copiedMsgId, setCopiedMsgId] = useState<number | null>(null);
  const [quickMenuOpen, setQuickMenuOpen] = useState(false);
  const [composerHeight, setComposerHeight] = useState(84);

  const endRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const quickMenuRef = useRef<HTMLDivElement>(null);
  const overflowRef = useRef<HTMLDivElement>(null);
  const historyReqRef = useRef(0);
  const historyCacheRef = useRef<Map<string, ChatHistoryResponse>>(new Map());
  const activeThreadIdRef = useRef(activeThreadId);
  activeThreadIdRef.current = activeThreadId;
  const isActiveRef = useRef(isActive);
  isActiveRef.current = isActive;
  const wasActiveRef = useRef(isActive);
  const prevActiveForRevalidateRef = useRef(isActive);
  const savedScrollYRef = useRef(0);
  const wasNearBottomRef = useRef(true);
  const jumpToBottomRef = useRef(false);
  const forceSmoothScrollRef = useRef(false);
  const copyTimerRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const streamTextRef = useRef("");
  const streamModelRef = useRef<string | null>(null);
  const streamToolsRef = useRef<ToolCallTrace[]>([]);
  const streamWorkoutIdsRef = useRef<string[]>([]);

  const applyHistoryResponse = useCallback(
    (
      threadId: string,
      res: ChatHistoryResponse,
      options: { scrollOnLoad: boolean }
    ) => {
      historyCacheRef.current.set(threadId, res);
      setHasKey(res.has_anthropic_key);
      if (res.thread?.title) {
        setFallbackThreadTitle(res.thread.title);
        saveThreadTitle(res.thread.title);
      }
      if (options.scrollOnLoad) {
        if (res.messages.length === 0) {
          jumpToBottomRef.current = false;
          savedScrollYRef.current = 0;
          wasNearBottomRef.current = true;
          setMessages([]);
          if (isActiveRef.current) {
            window.scrollTo(0, 0);
          }
        } else {
          jumpToBottomRef.current = true;
          setMessages(res.messages);
        }
      } else {
        setMessages((prev) => {
          const prevLast = prev[prev.length - 1];
          const nextLast = res.messages[res.messages.length - 1];
          if (
            prev.length === res.messages.length &&
            prevLast?.id === nextLast?.id &&
            prevLast?.content === nextLast?.content
          ) {
            return prev;
          }
          return res.messages;
        });
      }
      setSessionCost(res.session_cost_usd ?? 0);
      setWorkouts(res.workouts);
      setLoadedThreadId(threadId);
    },
    []
  );

  const selectThread = useCallback(
    (threadId: string, knownTitle?: string) => {
      setActiveThreadId(threadId);
      setConfirmClear(false);
      setOverflowOpen(false);
      saveThreadId(threadId);
      if (knownTitle) {
        setFallbackThreadTitle(knownTitle);
        saveThreadTitle(knownTitle);
      }
    },
    []
  );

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
        const currentId = activeThreadIdRef.current;
        const currentMatch = res.threads.find((t) => t.id === currentId);
        if (currentMatch) {
          setFallbackThreadTitle(currentMatch.title);
          saveThreadTitle(currentMatch.title);
          return;
        }
        const firstActive = res.threads.find((t) => !t.archived) ?? res.threads[0];
        const chosen = firstActive?.id ?? "default";
        selectThread(chosen, firstActive?.title);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "Could not load threads.");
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

    const cached = historyCacheRef.current.get(activeThreadId);
    if (cached) {
      applyHistoryResponse(activeThreadId, cached, { scrollOnLoad: true });
    } else {
      setMessages([]);
      setSessionCost(0);
      setWorkouts({});
    }

    fetchChatHistory(activeThreadId)
      .then((res) => {
        if (historyReqRef.current !== reqId) return;
        // If a saved non-default thread no longer exists on the server, wait for
        // the threads list fetch to redirect to a valid thread instead of flashing empty.
        if (res.thread === null && activeThreadId !== "default") {
          return;
        }
        applyHistoryResponse(activeThreadId, res, { scrollOnLoad: !cached });
      })
      .catch((err) => {
        if (historyReqRef.current !== reqId) return;
        setError(err instanceof Error ? err.message : "Could not load chat.");
      });
  }, [activeThreadId, applyHistoryResponse]);

  // Dismiss transient menus when switching away from Coach
  useEffect(() => {
    if (!isActive) {
      setOverflowOpen(false);
      setConfirmClear(false);
      setQuickMenuOpen(false);
    }
  }, [isActive]);

  // Restore Coach scroll position before paint when returning from another tab
  useLayoutEffect(() => {
    const wasActive = wasActiveRef.current;
    wasActiveRef.current = isActive;

    if (!isActive || wasActive) return;

    if (messages.length === 0 && !streaming) {
      window.scrollTo(0, 0);
      savedScrollYRef.current = 0;
      wasNearBottomRef.current = true;
      return;
    }

    if (wasNearBottomRef.current || forceSmoothScrollRef.current || jumpToBottomRef.current) {
      jumpToBottomRef.current = false;
      forceSmoothScrollRef.current = false;
      endRef.current?.scrollIntoView({ behavior: "auto" });
      savedScrollYRef.current = window.scrollY;
      wasNearBottomRef.current = true;
    } else {
      window.scrollTo(0, savedScrollYRef.current);
    }
  }, [isActive, messages.length, streaming]);

  // Silently revalidate threads & inline workout statuses when returning to Coach from another tab
  useEffect(() => {
    const wasActive = prevActiveForRevalidateRef.current;
    prevActiveForRevalidateRef.current = isActive;

    if (!isActive || wasActive || streaming || loadedThreadId !== activeThreadId) {
      return;
    }
    let cancelled = false;
    const targetId = activeThreadId;

    void fetchChatHistory(targetId)
      .then((res) => {
        if (cancelled || activeThreadIdRef.current !== targetId) return;
        if (res.thread === null && targetId !== "default") return;
        setHasKey(res.has_anthropic_key);
        setWorkouts(res.workouts);
        if (typeof res.session_cost_usd === "number") {
          setSessionCost(res.session_cost_usd);
        }
        // Only adopt server messages if strictly ahead (e.g. another device),
        // so we never clobber a locally-preserved partial reply after Stop.
        setMessages((prev) =>
          res.messages.length > prev.length ? res.messages : prev
        );
        historyCacheRef.current.set(targetId, res);
      })
      .catch(() => {
        // ignore silent background refresh failures
      });

    void fetchChatThreads(true)
      .then((res) => {
        if (cancelled) return;
        setThreads(res.threads);
      })
      .catch(() => {
        // ignore silent background refresh failures
      });

    return () => {
      cancelled = true;
    };
  }, [isActive, streaming, activeThreadId, loadedThreadId, applyHistoryResponse]);

  // Auto-grow full-width composer textarea cleanly up to 144px (~6 lines)
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    const nextHeight = Math.min(el.scrollHeight, 144);
    el.style.height = `${nextHeight}px`;
    el.style.overflowY = el.scrollHeight > 144 ? "auto" : "hidden";
  }, [input]);

  // Track live composer height so scroll-to-bottom pill rides cleanly above it
  useEffect(() => {
    const el = composerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const h = entries[0]?.borderBoxSize?.[0]?.blockSize ?? el.offsetHeight;
      if (h > 0) setComposerHeight(Math.round(h));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Close composer "+" quick actions menu on outside click or Escape
  useEffect(() => {
    if (!quickMenuOpen) return;

    function handlePointerDown(e: PointerEvent) {
      if (quickMenuRef.current && !quickMenuRef.current.contains(e.target as Node)) {
        setQuickMenuOpen(false);
      }
    }

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setQuickMenuOpen(false);
      }
    }

    document.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [quickMenuOpen]);

  // Position initial/switched thread at the latest message BEFORE paint (no scrollY=0 flash)
  useLayoutEffect(() => {
    if (!isActive) return;
    if (messages.length === 0 && !streaming) {
      jumpToBottomRef.current = false;
      return;
    }

    if (jumpToBottomRef.current) {
      jumpToBottomRef.current = false;
      endRef.current?.scrollIntoView({ behavior: "auto" });
      savedScrollYRef.current = window.scrollY;
      wasNearBottomRef.current = true;
    }
  }, [isActive, messages, streaming]);

  // Smooth scroll management for newly sent messages and live streaming
  useEffect(() => {
    if (!isActive) return;
    if (messages.length === 0 && !streaming) return;
    if (jumpToBottomRef.current) return;

    if (forceSmoothScrollRef.current) {
      forceSmoothScrollRef.current = false;
      endRef.current?.scrollIntoView({ behavior: "smooth" });
      return;
    }

    const doc = document.documentElement;
    const distanceFromBottom = doc.scrollHeight - (window.scrollY + window.innerHeight);
    if (distanceFromBottom < 260) {
      endRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [isActive, messages, streamText, streamTools, runningTool, streaming]);

  // Track scroll position for floating scroll-to-bottom button & tab-switch restore
  useEffect(() => {
    if (!isActive) {
      setShowScrollBottom(false);
      return;
    }

    function updateScrollButton() {
      if (messages.length === 0 && !streaming) {
        setShowScrollBottom(false);
        savedScrollYRef.current = 0;
        wasNearBottomRef.current = true;
        return;
      }
      const doc = document.documentElement;
      const distanceFromBottom = doc.scrollHeight - (window.scrollY + window.innerHeight);
      savedScrollYRef.current = window.scrollY;
      wasNearBottomRef.current = distanceFromBottom < 120;
      setShowScrollBottom(distanceFromBottom > 160);
    }

    updateScrollButton();
    window.addEventListener("scroll", updateScrollButton, { passive: true });
    window.addEventListener("resize", updateScrollButton, { passive: true });
    return () => {
      window.removeEventListener("scroll", updateScrollButton);
      window.removeEventListener("resize", updateScrollButton);
    };
  }, [isActive, messages.length, streaming, streamText]);

  // Close overflow menu on outside click or Escape
  useEffect(() => {
    if (!overflowOpen) return;

    function handlePointerDown(e: PointerEvent) {
      if (overflowRef.current && !overflowRef.current.contains(e.target as Node)) {
        setOverflowOpen(false);
        setConfirmClear(false);
      }
    }

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setOverflowOpen(false);
        setConfirmClear(false);
      }
    }

    document.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [overflowOpen]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      if (copyTimerRef.current) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const activeThread = threads.find((t) => t.id === activeThreadId) ?? null;

  function focusComposerAtEnd() {
    window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      const len = el.value.length;
      el.setSelectionRange(len, len);
    });
  }

  function insertPromptDraft(draft: string) {
    setQuickMenuOpen(false);
    setInput(draft);
    focusComposerAtEnd();
  }

  function handleStopStreaming() {
    abortRef.current?.abort();
  }

  async function sendPrompt(text: string) {
    const clean = text.trim();
    const targetSessionId = activeThreadId ?? "default";
    if (!clean || streaming) return;

    setInput("");
    setError(null);
    setConfirmClear(false);
    setOverflowOpen(false);
    setQuickMenuOpen(false);
    setStreaming(true);
    setStreamText("");
    setStreamModel(null);
    setStreamTools([]);
    setRunningTool(null);
    setStreamWorkoutIds([]);

    streamTextRef.current = "";
    streamModelRef.current = null;
    streamToolsRef.current = [];
    streamWorkoutIdsRef.current = [];

    const controller = new AbortController();
    abortRef.current = controller;

    wasNearBottomRef.current = true;
    forceSmoothScrollRef.current = true;
    historyCacheRef.current.delete(targetSessionId);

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
            streamModelRef.current = event.model;
            setStreamModel(event.model);
          } else if (event.type === "delta") {
            streamTextRef.current += event.text;
            setStreamText((prev) => prev + event.text);
          } else if (event.type === "tool_start") {
            setRunningTool(event.name);
          } else if (event.type === "tool_end") {
            setRunningTool(null);
            const trace: ToolCallTrace = {
              name: event.name,
              is_write_draft: event.is_write_draft,
              summary: event.summary,
            };
            streamToolsRef.current = [...streamToolsRef.current, trace];
            setStreamTools((prev) => [...prev, trace]);
          } else if (event.type === "memory_updated") {
            setMemoryUpdatedBadge(event.section);
          } else if (event.type === "workout_draft") {
            setWorkouts((prev) => ({ ...prev, [event.workout.id]: event.workout }));
            if (!streamWorkoutIdsRef.current.includes(event.workout.id)) {
              streamWorkoutIdsRef.current = [
                ...streamWorkoutIdsRef.current,
                event.workout.id,
              ];
            }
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
            streamTextRef.current = "";
            streamToolsRef.current = [];
            streamWorkoutIdsRef.current = [];
            setStreamText("");
            setStreamTools([]);
            setStreamWorkoutIds([]);
            setRunningTool(null);
            historyCacheRef.current.delete(targetSessionId);
            void refreshThreads();
          } else if (event.type === "error") {
            setError(event.message);
          }
        },
        targetSessionId,
        controller.signal,
        webSearch
      );
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        // User tapped Stop — preserve any partial streamed content cleanly
        if (streamTextRef.current.trim() || streamWorkoutIdsRef.current.length > 0) {
          const partialMsg: ChatMessage = {
            id: Date.now() + 1,
            session_id: targetSessionId,
            role: "assistant",
            content: streamTextRef.current,
            model_used: streamModelRef.current,
            tool_calls: streamToolsRef.current,
            workout_ids: streamWorkoutIdsRef.current,
            created_at: new Date().toISOString(),
          };
          setMessages((prev) => [...prev, partialMsg]);
        }
        streamTextRef.current = "";
        streamToolsRef.current = [];
        streamWorkoutIdsRef.current = [];
        setStreamText("");
        setStreamTools([]);
        setStreamWorkoutIds([]);
        setRunningTool(null);
      } else {
        setError(err instanceof Error ? err.message : "Streaming failed.");
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      setStreaming(false);
    }
  }

  async function handleClearThread(threadId: string) {
    await clearChatHistory(threadId);
    historyCacheRef.current.delete(threadId);
    if (threadId === activeThreadId) {
      setMessages([]);
      setSessionCost(0);
      setLoadedThreadId(threadId);
      setConfirmClear(false);
      setOverflowOpen(false);
      setError(null);
      savedScrollYRef.current = 0;
      wasNearBottomRef.current = true;
      window.scrollTo(0, 0);
    }
    void refreshThreads();
  }

  async function handleClear() {
    await handleClearThread(activeThreadId);
  }

  async function handleCreateThread(title: string) {
    const { thread } = await createChatThread(title);
    await refreshThreads();
    historyCacheRef.current.set(thread.id, {
      session_id: thread.id,
      thread,
      has_anthropic_key: hasKey,
      session_cost_usd: 0,
      messages: [],
      workouts: {},
    });
    selectThread(thread.id, thread.title);
    setMessages([]);
    setSessionCost(0);
    setWorkouts({});
    setLoadedThreadId(thread.id);
    setDrawerOpen(false);
    savedScrollYRef.current = 0;
    wasNearBottomRef.current = true;
    window.scrollTo(0, 0);
  }

  async function handleRenameThread(threadId: string, title: string) {
    const { thread } = await updateChatThread(threadId, { title });
    setThreads((prev) => prev.map((t) => (t.id === threadId ? thread : t)));
    const cached = historyCacheRef.current.get(threadId);
    if (cached) {
      historyCacheRef.current.set(threadId, { ...cached, thread });
    }
    if (threadId === activeThreadId) {
      setFallbackThreadTitle(thread.title);
      saveThreadTitle(thread.title);
    }
  }

  async function handleArchiveToggle(threadId: string, archived: boolean) {
    await updateChatThread(threadId, { archived });
    const updatedList = await refreshThreads();
    if (archived && threadId === activeThreadId) {
      const nextActive = updatedList.find((t) => !t.archived) ?? updatedList[0];
      if (nextActive) selectThread(nextActive.id, nextActive.title);
    }
  }

  async function handleDeleteThread(threadId: string) {
    await deleteChatThread(threadId);
    historyCacheRef.current.delete(threadId);
    const updatedList = await refreshThreads();
    if (threadId === activeThreadId) {
      const nextActive = updatedList.find((t) => !t.archived) ?? updatedList[0];
      if (nextActive) selectThread(nextActive.id, nextActive.title);
    }
  }

  function handleWorkoutUpdate(updated: WorkoutItem) {
    historyCacheRef.current.delete(activeThreadId);
    setWorkouts((prev) => ({ ...prev, [updated.id]: updated }));
    onWorkoutChanged();
  }

  function openDrawer(focusCreate = false) {
    setOverflowOpen(false);
    setConfirmClear(false);
    setDrawerFocusCreate(focusCreate);
    setDrawerOpen(true);
    void refreshThreads();
  }

  async function handleCopyMessage(msgId: number, content: string) {
    const ok = await copyTextToClipboard(content);
    if (!ok) return;
    setCopiedMsgId(msgId);
    if (copyTimerRef.current) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedMsgId((prev) => (prev === msgId ? null : prev));
    }, 1800);
  }

  const isHistoryReady = loadedThreadId === activeThreadId;
  const displayThreadTitle = activeThread?.title ?? fallbackThreadTitle;
  const hasOverflowTopSection = sessionCost > 0 || messages.length > 0;

  return (
    <>
      <header className="chat-subbar">
        <div className="chat-subbar-left">
          <button
            type="button"
            className="thread-trigger"
            disabled={streaming}
            onClick={() => openDrawer(false)}
            aria-label="Switch coach thread"
          >
            <MessageSquare
              size={15}
              strokeWidth={1.85}
              className="thread-trigger-icon"
            />
            <span className="thread-trigger-title">
              {displayThreadTitle}
            </span>
            {activeThread?.archived && <span className="pill">Archived</span>}
            <ChevronDown
              size={14}
              strokeWidth={1.85}
              className="thread-trigger-caret"
            />
          </button>
        </div>

        <div className="chat-subbar-right">
          <button
            type="button"
            className={`memory-trigger-btn ${memoryUpdatedBadge ? "updated" : ""}`}
            disabled={streaming}
            onClick={() => {
              setOverflowOpen(false);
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
            <BookOpen size={14} strokeWidth={1.85} />
            <span>Memory</span>
            {memoryUpdatedBadge && (
              <span className="memory-dot" aria-hidden="true" />
            )}
          </button>

          <button
            type="button"
            className="btn-icon coach-header-icon"
            disabled={streaming}
            onClick={() => openDrawer(true)}
            aria-label="New coach thread"
            title="New thread"
          >
            <Plus size={17} strokeWidth={1.85} />
          </button>

          <div className="coach-overflow-wrap" ref={overflowRef}>
            <button
              type="button"
              className={`btn-icon coach-header-icon ${overflowOpen ? "open" : ""}`}
              aria-label="Coach options"
              aria-haspopup="menu"
              aria-expanded={overflowOpen}
              title="Coach options"
              onClick={() => {
                setOverflowOpen((prev) => {
                  const next = !prev;
                  if (!next) setConfirmClear(false);
                  return next;
                });
              }}
            >
              <MoreHorizontal size={17} strokeWidth={1.85} />
            </button>

            {overflowOpen && (
              <div
                className="coach-overflow-menu"
                role="menu"
                aria-label="Coach options"
              >
                {sessionCost > 0 && (
                  <div className="coach-menu-info">
                    <span>Thread spend</span>
                    <span className="coach-menu-spend num mono">
                      {formatThreadCost(sessionCost)}
                    </span>
                  </div>
                )}

                {messages.length > 0 &&
                  (confirmClear ? (
                    <div className="coach-menu-confirm">
                      <span className="coach-menu-confirm-label">
                        Clear conversation?
                      </span>
                      <div className="coach-menu-confirm-actions">
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          disabled={streaming}
                          onClick={handleClear}
                        >
                          Confirm clear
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
                    </div>
                  ) : (
                    <button
                      type="button"
                      role="menuitem"
                      className="coach-menu-item danger"
                      disabled={streaming}
                      onClick={() => setConfirmClear(true)}
                    >
                      <RotateCcw size={15} strokeWidth={1.85} />
                      <span>Clear conversation</span>
                    </button>
                  ))}

                {hasOverflowTopSection && (
                  <div className="coach-menu-divider" role="separator" />
                )}

                <button
                  type="button"
                  role="menuitem"
                  className="coach-menu-item"
                  onClick={() => {
                    setOverflowOpen(false);
                    setConfirmClear(false);
                    onOpenStatus();
                  }}
                >
                  <span className="coach-menu-icon-slot" aria-hidden="true">
                    <span className={`status-dot ${systemHealth}`} />
                  </span>
                  <span>System status</span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  className="coach-menu-item"
                  onClick={() => {
                    onToggleTheme();
                    setOverflowOpen(false);
                    setConfirmClear(false);
                  }}
                >
                  {theme === "dark" ? (
                    <Sun size={15} strokeWidth={1.85} />
                  ) : (
                    <Moon size={15} strokeWidth={1.85} />
                  )}
                  <span>{theme === "dark" ? "Light mode" : "Dark mode"}</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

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

        {isHistoryReady && messages.length === 0 && !streaming && (
          <section className="coach-empty" aria-label="Coach welcome">
            <div className="coach-empty-badge" aria-hidden="true">
              <Sparkles size={20} strokeWidth={1.85} />
            </div>
            <h1 className="coach-empty-title">
              {activeThread?.title ?? "Trackside Coach"}
            </h1>
            <p className="coach-empty-sub">
              Ask about recovery, review recent runs, or draft watch-ready workouts
              for your approval.
            </p>
            <div className="coach-prompt-list">
              {STARTER_PROMPTS.map(({ text, Icon }) => (
                <button
                  key={text}
                  type="button"
                  className="coach-prompt-card"
                  disabled={!hasKey}
                  onClick={() => sendPrompt(text)}
                >
                  <span className="coach-prompt-icon" aria-hidden="true">
                    <Icon size={16} strokeWidth={1.85} />
                  </span>
                  <span className="coach-prompt-text">{text}</span>
                  <ChevronRight
                    size={16}
                    strokeWidth={1.85}
                    className="coach-prompt-arrow"
                    aria-hidden="true"
                  />
                </button>
              ))}
            </div>
          </section>
        )}

        {messages.map((msg) => {
          const msgCost = formatCostUsd(msg.cost_usd);
          const modelLabel = shortModelLabel(msg.model_used);
          const isCopied = copiedMsgId === msg.id;

          return (
            <div key={msg.id} className={`chat-turn ${msg.role}`}>
              <div className={`msg-bubble ${msg.role}`}>
                {msg.role === "assistant" && msg.tool_calls.length > 0 && (
                  <ToolBadge tools={msg.tool_calls} />
                )}
                {msg.role === "assistant" ? (
                  <>
                    <div className="md-body">
                      <ReactMarkdown
                        remarkPlugins={[remarkGfm]}
                        components={MARKDOWN_COMPONENTS}
                      >
                        {msg.content}
                      </ReactMarkdown>
                    </div>
                    <div className="msg-footer-row">
                      <button
                        type="button"
                        className={`msg-copy-btn ${isCopied ? "copied" : ""}`}
                        onClick={() => handleCopyMessage(msg.id, msg.content)}
                        aria-label={isCopied ? "Copied message" : "Copy message"}
                      >
                        {isCopied ? (
                          <>
                            <Check size={13} strokeWidth={2.2} />
                            <span>Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy size={13} strokeWidth={1.85} />
                            <span>Copy</span>
                          </>
                        )}
                      </button>

                      {(modelLabel || msgCost) && (
                        <div className="msg-footer-meta" title={usageTooltip(msg)}>
                          {modelLabel && <span>{modelLabel}</span>}
                          {modelLabel && msgCost && (
                            <span className="msg-meta-sep" aria-hidden="true">
                              ·
                            </span>
                          )}
                          {msgCost && <span className="msg-cost num">{msgCost}</span>}
                        </div>
                      )}
                    </div>
                  </>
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
              <ToolBadge tools={streamTools} runningTool={runningTool} />
              {streamText ? (
                <div className="md-body">
                  <ReactMarkdown
                    remarkPlugins={[remarkGfm]}
                    components={MARKDOWN_COMPONENTS}
                  >
                    {streamText}
                  </ReactMarkdown>
                </div>
              ) : (
                <div className="coach-thinking" role="status" aria-live="polite">
                  <span className="thinking-dots" aria-hidden="true">
                    <span />
                    <span />
                    <span />
                  </span>
                  <span>
                    {runningTool === "web_search"
                      ? "Searching the web..."
                      : runningTool === "update_coach_memory"
                        ? "Updating coach memory..."
                        : runningTool
                          ? "Checking Garmin data..."
                          : "Thinking..."}
                  </span>
                </div>
              )}
              {streamModel && (
                <div className="msg-footer-row streaming">
                  <span className="msg-footer-meta">
                    {shortModelLabel(streamModel)}
                  </span>
                </div>
              )}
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

      {showScrollBottom && (
        <button
          type="button"
          className="scroll-bottom-btn"
          style={{
            bottom: `calc(var(--nav-h) + var(--nav-bottom) + 10px + ${composerHeight}px + 12px)`,
          }}
          aria-label="Scroll to latest message"
          title="Scroll to bottom"
          onClick={() => endRef.current?.scrollIntoView({ behavior: "smooth" })}
        >
          <ArrowDown size={17} strokeWidth={2} />
        </button>
      )}

      <div className="coach-bottom-scrim" aria-hidden="true" />

      <div
        ref={composerRef}
        className={`chat-composer ${input.trim() ? "has-text" : ""} ${
          streaming ? "is-streaming" : ""
        }`.trim()}
        onClick={(e) => {
          const target = e.target as HTMLElement;
          if (
            target.closest(
              "button, [role='menu'], [role='menuitem'], [role='menuitemradio']"
            )
          ) {
            return;
          }
          textareaRef.current?.focus();
        }}
      >
        <form
          className="composer-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!streaming) sendPrompt(input);
          }}
        >
          <textarea
            ref={textareaRef}
            className="composer-input"
            rows={1}
            value={input}
            disabled={!hasKey}
            enterKeyHint="enter"
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                const isTouch =
                  typeof window !== "undefined" &&
                  window.matchMedia?.("(pointer: coarse)").matches;
                if (isTouch) return;
                e.preventDefault();
                if (!streaming) sendPrompt(input);
              }
            }}
            placeholder={
              hasKey ? "Ask your coach..." : "Add ANTHROPIC_API_KEY in .env"
            }
          />

          <div className="composer-toolbar">
            <div className="composer-toolbar-left">
              <div className="composer-quick-wrap" ref={quickMenuRef}>
                <button
                  type="button"
                  className={`composer-plus-btn ${quickMenuOpen ? "open" : ""}`}
                  disabled={!hasKey || streaming}
                  aria-label="Quick coach actions"
                  aria-haspopup="menu"
                  aria-expanded={quickMenuOpen}
                  title="Quick actions"
                  onClick={() => setQuickMenuOpen((prev) => !prev)}
                >
                  <Plus size={18} strokeWidth={2} />
                </button>

                {quickMenuOpen && (
                  <div
                    className="composer-quick-menu"
                    role="menu"
                    aria-label="Quick coach actions"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      className="composer-quick-item"
                      onClick={() =>
                        insertPromptDraft("Build a watch workout for ")
                      }
                    >
                      <span className="composer-quick-icon" aria-hidden="true">
                        <Timer size={15} strokeWidth={1.85} />
                      </span>
                      <span className="composer-quick-copy">
                        <span className="composer-quick-title">Draft workout</span>
                        <span className="composer-quick-desc">
                          Structured intervals ready for Garmin
                        </span>
                      </span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      className="composer-quick-item"
                      onClick={() => {
                        setQuickMenuOpen(false);
                        sendPrompt(
                          "How is my recovery looking today based on sleep and HRV?"
                        );
                      }}
                    >
                      <span className="composer-quick-icon" aria-hidden="true">
                        <HeartPulse size={15} strokeWidth={1.85} />
                      </span>
                      <span className="composer-quick-copy">
                        <span className="composer-quick-title">
                          Recovery check
                        </span>
                        <span className="composer-quick-desc">
                          Sleep, HRV &amp; readiness guidance
                        </span>
                      </span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      className="composer-quick-item"
                      onClick={() => {
                        setQuickMenuOpen(false);
                        sendPrompt(
                          "Review my most recent run, pacing splits, and heart rate drift."
                        );
                      }}
                    >
                      <span className="composer-quick-icon" aria-hidden="true">
                        <Activity size={15} strokeWidth={1.85} />
                      </span>
                      <span className="composer-quick-copy">
                        <span className="composer-quick-title">
                          Review last run
                        </span>
                        <span className="composer-quick-desc">
                          Pacing splits &amp; HR efficiency
                        </span>
                      </span>
                    </button>

                    <div className="coach-menu-divider" role="separator" />

                    <button
                      type="button"
                      role="menuitem"
                      className="composer-quick-item"
                      onClick={() => {
                        setQuickMenuOpen(false);
                        setMemoryUpdatedBadge(null);
                        setMemoryOpen(true);
                      }}
                    >
                      <span className="composer-quick-icon" aria-hidden="true">
                        <BookOpen size={15} strokeWidth={1.85} />
                      </span>
                      <span className="composer-quick-copy">
                        <span className="composer-quick-title">Coach memory</span>
                        <span className="composer-quick-desc">
                          Goals, paces &amp; running digest
                        </span>
                      </span>
                    </button>
                  </div>
                )}
              </div>

              <button
                type="button"
                className={`composer-web-toggle ${webSearch ? "active" : ""}`}
                disabled={!hasKey || streaming}
                aria-pressed={webSearch}
                aria-label={webSearch ? "Disable web search" : "Enable web search"}
                title={
                  webSearch
                    ? "Web search on ($0.01/search when used)"
                    : "Enable web search"
                }
                onClick={() => {
                  setWebSearch((prev) => {
                    const next = !prev;
                    saveWebSearch(next);
                    return next;
                  });
                }}
              >
                <Globe size={14} strokeWidth={1.85} />
                <span>Web</span>
              </button>
            </div>

            <div className="composer-toolbar-right">
              <ModelPill
                value={mode}
                onChange={setMode}
                disabled={streaming}
                align="right"
              />

              {streaming ? (
                <button
                  type="button"
                  className="btn-send btn-stop"
                  onClick={handleStopStreaming}
                  aria-label="Stop response"
                  title="Stop generating"
                >
                  <Square size={13} fill="currentColor" strokeWidth={0} />
                </button>
              ) : (
                <button
                  type="submit"
                  className="btn-send"
                  disabled={!hasKey || !input.trim()}
                  aria-label="Send message"
                >
                  <ArrowUp size={18} strokeWidth={2.2} />
                </button>
              )}
            </div>
          </div>
        </form>
      </div>

      <ThreadDrawer
        open={drawerOpen}
        threads={threads}
        activeThreadId={activeThreadId}
        activeMessageCount={messages.length}
        busy={streaming}
        focusCreate={drawerFocusCreate}
        onClose={() => setDrawerOpen(false)}
        onSelect={(threadId) => {
          const match = threads.find((t) => t.id === threadId);
          selectThread(threadId, match?.title);
        }}
        onCreate={handleCreateThread}
        onRename={handleRenameThread}
        onArchiveToggle={handleArchiveToggle}
        onClearThread={handleClearThread}
        onDelete={handleDeleteThread}
      />

      <CoachMemorySheet
        open={memoryOpen}
        onClose={() => setMemoryOpen(false)}
      />
    </>
  );
}
