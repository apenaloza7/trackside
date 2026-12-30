import { useEffect, useRef, useState } from "react";
import {
  Archive,
  ArchiveRestore,
  Check,
  ChevronDown,
  ChevronRight,
  MessageSquare,
  MoreHorizontal,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import type { ChatThread } from "../api/client";

export const THREAD_PRESETS = [
  "Daily Check-ins",
  "Race Block Planning",
  "Shoe & Gear Tracking",
];

export function formatThreadCost(cost: number | null | undefined): string {
  if (cost == null || cost <= 0) return "$0.00";
  if (cost < 0.01) return `$${cost.toFixed(4)}`;
  if (cost < 1) return `$${cost.toFixed(3)}`;
  return `$${cost.toFixed(2)}`;
}

function formatThreadTime(iso: string | null | undefined): string {
  if (!iso) return "New";
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return "New";
  const diffMin = Math.max(0, Math.round((Date.now() - dt.getTime()) / 60000));
  if (diffMin < 1) return "Just now";
  if (diffMin < 60) return `${diffMin}m ago`;
  const hrs = Math.round(diffMin / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.round(hrs / 24);
  if (days < 7) return `${days}d ago`;
  return dt.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export interface ThreadDrawerProps {
  open: boolean;
  threads: ChatThread[];
  activeThreadId: string;
  busy?: boolean;
  focusCreate?: boolean;
  activeMessageCount?: number;
  onClose: () => void;
  onSelect: (threadId: string) => void;
  onCreate: (title: string) => Promise<void>;
  onRename: (threadId: string, title: string) => Promise<void>;
  onArchiveToggle: (threadId: string, archived: boolean) => Promise<void>;
  onDelete: (threadId: string) => Promise<void>;
  onClearThread?: (threadId: string) => Promise<void>;
}

type PendingConfirm = {
  threadId: string;
  type: "clear" | "delete";
} | null;

export function ThreadDrawer({
  open,
  threads,
  activeThreadId,
  busy = false,
  focusCreate = false,
  activeMessageCount,
  onClose,
  onSelect,
  onCreate,
  onRename,
  onArchiveToggle,
  onDelete,
  onClearThread,
}: ThreadDrawerProps) {
  const [newTitle, setNewTitle] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<PendingConfirm>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [workingId, setWorkingId] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const createInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) {
      setEditingId(null);
      setExpandedId(null);
      setConfirmAction(null);
      setLocalError(null);
      return;
    }
    if (focusCreate) {
      const timer = window.setTimeout(() => createInputRef.current?.focus(), 60);
      return () => window.clearTimeout(timer);
    }
  }, [open, focusCreate]);

  useEffect(() => {
    if (!open) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key !== "Escape" || editingId) return;
      if (confirmAction) {
        setConfirmAction(null);
        return;
      }
      if (expandedId) {
        setExpandedId(null);
        return;
      }
      onClose();
    }
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, editingId, confirmAction, expandedId, onClose]);

  if (!open) return null;

  const activeThreads = threads.filter((t) => !t.archived);
  const archivedThreads = threads.filter((t) => t.archived);
  const totalCost = threads.reduce((sum, t) => sum + (t.cost_usd || 0), 0);

  async function handleCreateSubmit(titleToUse: string) {
    const clean = titleToUse.trim();
    if (!clean || workingId || busy) return;
    setWorkingId("__create__");
    setLocalError(null);
    try {
      await onCreate(clean);
      setNewTitle("");
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : "Could not create thread.");
    } finally {
      setWorkingId(null);
    }
  }

  function toggleRowActions(threadId: string) {
    setLocalError(null);
    setConfirmAction(null);
    setEditingId(null);
    setExpandedId((prev) => (prev === threadId ? null : threadId));
  }

  function startRename(thread: ChatThread) {
    setExpandedId(null);
    setConfirmAction(null);
    setEditingId(thread.id);
    setEditTitle(thread.title);
    setLocalError(null);
  }

  async function commitRename(threadId: string) {
    const clean = editTitle.trim();
    if (!clean || workingId) return;
    setWorkingId(threadId);
    setLocalError(null);
    try {
      await onRename(threadId, clean);
      setEditingId(null);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : "Could not rename thread.");
    } finally {
      setWorkingId(null);
    }
  }

  async function handleClear(threadId: string) {
    if (!onClearThread || workingId || busy) return;
    setWorkingId(threadId);
    setLocalError(null);
    try {
      await onClearThread(threadId);
      setConfirmAction(null);
      setExpandedId(null);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : "Could not clear thread.");
    } finally {
      setWorkingId(null);
    }
  }

  async function handleArchive(thread: ChatThread) {
    if (workingId || busy) return;
    setWorkingId(thread.id);
    setConfirmAction(null);
    setLocalError(null);
    try {
      await onArchiveToggle(thread.id, !thread.archived);
      setExpandedId(null);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : "Could not update thread.");
    } finally {
      setWorkingId(null);
    }
  }

  async function handleDelete(threadId: string) {
    if (workingId || busy) return;
    setWorkingId(threadId);
    setLocalError(null);
    try {
      await onDelete(threadId);
      setConfirmAction(null);
      setExpandedId(null);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : "Could not delete thread.");
    } finally {
      setWorkingId(null);
    }
  }

  function renderThreadRow(thread: ChatThread) {
    const isActive = thread.id === activeThreadId;
    const isEditing = editingId === thread.id;
    const isExpanded = expandedId === thread.id && !isEditing;
    const isConfirmingClear =
      confirmAction?.threadId === thread.id && confirmAction.type === "clear";
    const isConfirmingDelete =
      confirmAction?.threadId === thread.id && confirmAction.type === "delete";
    const isRowBusy = workingId === thread.id;
    const canClear =
      Boolean(onClearThread) &&
      (thread.message_count > 0 || (isActive && (activeMessageCount ?? 0) > 0));
    const updatedIso = thread.last_message_at || thread.updated_at;
    const displayMessageCount =
      isActive && activeMessageCount != null
        ? Math.max(thread.message_count, activeMessageCount)
        : thread.message_count;
    const msgLabel =
      displayMessageCount === 1 ? "1 msg" : `${displayMessageCount} msgs`;

    return (
      <div
        key={thread.id}
        className={`thread-row ${isActive ? "active" : ""} ${
          thread.archived ? "archived" : ""
        } ${isExpanded ? "expanded" : ""}`}
      >
        {isEditing ? (
          <form
            className="thread-rename-form"
            onSubmit={(e) => {
              e.preventDefault();
              commitRename(thread.id);
            }}
          >
            <input
              type="text"
              className="field-input thread-rename-input"
              value={editTitle}
              maxLength={80}
              autoFocus
              disabled={isRowBusy}
              onChange={(e) => setEditTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.stopPropagation();
                  setEditingId(null);
                }
              }}
              aria-label="Rename thread"
            />
            <button
              type="submit"
              className="btn-icon btn-icon-confirm thread-rename-btn"
              disabled={isRowBusy || !editTitle.trim()}
              aria-label="Save title"
              title="Save"
            >
              <Check size={18} strokeWidth={1.75} />
            </button>
            <button
              type="button"
              className="btn-icon thread-rename-btn"
              disabled={isRowBusy}
              onClick={() => setEditingId(null)}
              aria-label="Cancel rename"
              title="Cancel"
            >
              <X size={18} strokeWidth={1.75} />
            </button>
          </form>
        ) : (
          <div className="thread-row-top">
            <button
              type="button"
              className="thread-select-btn"
              disabled={busy}
              onClick={() => {
                onSelect(thread.id);
                onClose();
              }}
            >
              <div className="thread-title-line">
                {isActive && <span className="thread-active-dot" aria-hidden="true" />}
                <span className="thread-row-title">{thread.title}</span>
              </div>
              {thread.last_message_preview && (
                <div className="thread-row-preview">{thread.last_message_preview}</div>
              )}
              <div className="thread-row-meta">
                <span className="num">{msgLabel}</span>
                <span className="thread-meta-sep" aria-hidden="true">
                  ·
                </span>
                <span>{formatThreadTime(updatedIso)}</span>
                {thread.cost_usd > 0 && (
                  <>
                    <span className="thread-meta-sep" aria-hidden="true">
                      ·
                    </span>
                    <span className="thread-row-cost num">
                      {formatThreadCost(thread.cost_usd)}
                    </span>
                  </>
                )}
              </div>
            </button>

            <button
              type="button"
              className={`thread-more-btn ${isExpanded ? "open" : ""}`}
              disabled={isRowBusy || busy}
              onClick={() => toggleRowActions(thread.id)}
              aria-label={`Manage ${thread.title}`}
              aria-expanded={isExpanded}
              aria-controls={`thread-actions-${thread.id}`}
            >
              <MoreHorizontal size={18} strokeWidth={1.75} />
            </button>
          </div>
        )}

        {isExpanded && !isConfirmingClear && !isConfirmingDelete && (
          <div id={`thread-actions-${thread.id}`} className="thread-action-bar">
            <div className="thread-action-group">
              <button
                type="button"
                className="thread-action-btn"
                disabled={isRowBusy || busy}
                onClick={() => startRename(thread)}
              >
                <Pencil size={14} strokeWidth={1.75} />
                <span>Rename</span>
              </button>

              {canClear && (
                <button
                  type="button"
                  className="thread-action-btn"
                  disabled={isRowBusy || busy}
                  onClick={() =>
                    setConfirmAction({ threadId: thread.id, type: "clear" })
                  }
                >
                  <RotateCcw size={14} strokeWidth={1.75} />
                  <span>Clear</span>
                </button>
              )}

              <button
                type="button"
                className="thread-action-btn"
                disabled={isRowBusy || busy}
                onClick={() => handleArchive(thread)}
              >
                {thread.archived ? (
                  <ArchiveRestore size={14} strokeWidth={1.75} />
                ) : (
                  <Archive size={14} strokeWidth={1.75} />
                )}
                <span>{thread.archived ? "Unarchive" : "Archive"}</span>
              </button>
            </div>

            <button
              type="button"
              className="thread-action-btn thread-action-btn-danger"
              disabled={isRowBusy || busy}
              onClick={() =>
                setConfirmAction({ threadId: thread.id, type: "delete" })
              }
            >
              <Trash2 size={14} strokeWidth={1.75} />
              <span>Delete</span>
            </button>
          </div>
        )}

        {isExpanded && isConfirmingClear && (
          <div
            id={`thread-actions-${thread.id}`}
            className="thread-confirm-banner warn"
            role="alert"
          >
            <span>Clear all messages in this thread?</span>
            <div className="thread-confirm-actions">
              <button
                type="button"
                className="btn btn-ghost thread-confirm-btn"
                disabled={isRowBusy}
                onClick={() => setConfirmAction(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn thread-confirm-btn thread-confirm-btn-warn"
                disabled={isRowBusy}
                onClick={() => handleClear(thread.id)}
              >
                Clear
              </button>
            </div>
          </div>
        )}

        {isExpanded && isConfirmingDelete && (
          <div
            id={`thread-actions-${thread.id}`}
            className="thread-confirm-banner"
            role="alert"
          >
            <span>Delete thread and its messages?</span>
            <div className="thread-confirm-actions">
              <button
                type="button"
                className="btn btn-ghost thread-confirm-btn"
                disabled={isRowBusy}
                onClick={() => setConfirmAction(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-danger thread-confirm-btn"
                disabled={isRowBusy}
                onClick={() => handleDelete(thread.id)}
              >
                Delete
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      className="sheet-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="sheet-panel thread-drawer-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="Coach threads"
      >
        <div className="sheet-handle-wrap" aria-hidden="true">
          <span className="sheet-handle" />
        </div>

        <header className="sheet-header">
          <div className="sheet-title-group">
            <MessageSquare size={16} strokeWidth={1.75} />
            <h2 className="sheet-title">Coach threads</h2>
            <span className="pill ok num">{activeThreads.length}</span>
          </div>
          <button
            type="button"
            className="btn-icon thread-close-btn"
            onClick={onClose}
            aria-label="Close threads"
          >
            <X size={18} strokeWidth={1.75} />
          </button>
        </header>

        <div className="sheet-subheader">
          <div className="thread-create-box">
            <form
              className="thread-create-form"
              onSubmit={(e) => {
                e.preventDefault();
                handleCreateSubmit(newTitle);
              }}
            >
              <input
                ref={createInputRef}
                type="text"
                className="field-input thread-create-input"
                placeholder="New thread title..."
                value={newTitle}
                maxLength={80}
                disabled={Boolean(workingId) || busy}
                onChange={(e) => setNewTitle(e.target.value)}
              />
              <button
                type="submit"
                className="btn btn-primary thread-create-btn"
                disabled={Boolean(workingId) || busy || !newTitle.trim()}
              >
                <Plus size={16} strokeWidth={1.75} />
                <span>New</span>
              </button>
            </form>

            <div className="thread-presets">
              {THREAD_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  className="thread-preset-chip"
                  disabled={Boolean(workingId) || busy}
                  onClick={() => handleCreateSubmit(preset)}
                >
                  <Plus size={14} strokeWidth={1.75} />
                  <span>{preset}</span>
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="sheet-body">
          {localError && (
            <div className="notice-banner danger" style={{ marginBottom: 0 }}>
              <span>{localError}</span>
            </div>
          )}

          <div className="thread-list">
            {activeThreads.map((thread) => renderThreadRow(thread))}
          </div>

          {archivedThreads.length > 0 && (
            <div className="thread-list">
              <button
                type="button"
                className="disclosure-toggle"
                onClick={() => setShowArchived((prev) => !prev)}
                aria-expanded={showArchived}
              >
                {showArchived ? (
                  <ChevronDown size={16} strokeWidth={1.75} />
                ) : (
                  <ChevronRight size={16} strokeWidth={1.75} />
                )}
                <span>Archived ({archivedThreads.length})</span>
              </button>

              {showArchived && (
                <div className="thread-list">
                  {archivedThreads.map((thread) => renderThreadRow(thread))}
                </div>
              )}
            </div>
          )}
        </div>

        <footer className="sheet-footer">
          <span>Total across threads</span>
          <span className="num">{formatThreadCost(totalCost)}</span>
        </footer>
      </div>
    </div>
  );
}
