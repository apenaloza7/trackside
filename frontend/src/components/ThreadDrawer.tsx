import { useEffect, useRef, useState } from "react";
import {
  Archive,
  ArchiveRestore,
  Check,
  ChevronDown,
  ChevronRight,
  MessageSquare,
  Pencil,
  Plus,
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

interface ThreadDrawerProps {
  open: boolean;
  threads: ChatThread[];
  activeThreadId: string;
  busy?: boolean;
  focusCreate?: boolean;
  onClose: () => void;
  onSelect: (threadId: string) => void;
  onCreate: (title: string) => Promise<void>;
  onRename: (threadId: string, title: string) => Promise<void>;
  onArchiveToggle: (threadId: string, archived: boolean) => Promise<void>;
  onDelete: (threadId: string) => Promise<void>;
}

export function ThreadDrawer({
  open,
  threads,
  activeThreadId,
  busy = false,
  focusCreate = false,
  onClose,
  onSelect,
  onCreate,
  onRename,
  onArchiveToggle,
  onDelete,
}: ThreadDrawerProps) {
  const [newTitle, setNewTitle] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [workingId, setWorkingId] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const createInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) {
      setEditingId(null);
      setConfirmDeleteId(null);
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
      if (e.key === "Escape" && !editingId) {
        onClose();
      }
    }
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, editingId, onClose]);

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

  function startRename(thread: ChatThread) {
    setConfirmDeleteId(null);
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

  async function handleArchive(thread: ChatThread) {
    if (workingId || busy) return;
    setWorkingId(thread.id);
    setConfirmDeleteId(null);
    setLocalError(null);
    try {
      await onArchiveToggle(thread.id, !thread.archived);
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
      setConfirmDeleteId(null);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : "Could not delete thread.");
    } finally {
      setWorkingId(null);
    }
  }

  function renderThreadRow(thread: ChatThread) {
    const isActive = thread.id === activeThreadId;
    const isEditing = editingId === thread.id;
    const isConfirmingDelete = confirmDeleteId === thread.id;
    const isRowBusy = workingId === thread.id;
    const updatedIso = thread.last_message_at || thread.updated_at;
    const msgLabel =
      thread.message_count === 1 ? "1 msg" : `${thread.message_count} msgs`;

    return (
      <div
        key={thread.id}
        className={`thread-row ${isActive ? "active" : ""} ${
          thread.archived ? "archived" : ""
        }`}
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
              className="field-input field-input-sm"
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
              className="btn-icon btn-icon-confirm"
              disabled={isRowBusy || !editTitle.trim()}
              aria-label="Save title"
              title="Save"
            >
              <Check size={16} strokeWidth={1.75} />
            </button>
            <button
              type="button"
              className="btn-icon"
              disabled={isRowBusy}
              onClick={() => setEditingId(null)}
              aria-label="Cancel rename"
              title="Cancel"
            >
              <X size={16} strokeWidth={1.75} />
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
                <span>{msgLabel}</span>
                <span>{formatThreadTime(updatedIso)}</span>
                {thread.cost_usd > 0 && (
                  <span className="thread-row-cost num">
                    {formatThreadCost(thread.cost_usd)}
                  </span>
                )}
              </div>
            </button>

            <div className="thread-row-actions">
              <button
                type="button"
                className="btn-icon btn-icon-ghost"
                disabled={isRowBusy || busy}
                onClick={() => startRename(thread)}
                aria-label={`Rename ${thread.title}`}
                title="Rename"
              >
                <Pencil size={14} strokeWidth={1.75} />
              </button>
              <button
                type="button"
                className="btn-icon btn-icon-ghost"
                disabled={isRowBusy || busy}
                onClick={() => handleArchive(thread)}
                aria-label={
                  thread.archived
                    ? `Unarchive ${thread.title}`
                    : `Archive ${thread.title}`
                }
                title={thread.archived ? "Unarchive" : "Archive"}
              >
                {thread.archived ? (
                  <ArchiveRestore size={14} strokeWidth={1.75} />
                ) : (
                  <Archive size={14} strokeWidth={1.75} />
                )}
              </button>
              <button
                type="button"
                className="btn-icon btn-icon-ghost btn-icon-danger"
                disabled={isRowBusy || busy}
                onClick={() =>
                  setConfirmDeleteId(isConfirmingDelete ? null : thread.id)
                }
                aria-label={`Delete ${thread.title}`}
                title="Delete"
              >
                <Trash2 size={14} strokeWidth={1.75} />
              </button>
            </div>
          </div>
        )}

        {isConfirmingDelete && !isEditing && (
          <div className="thread-delete-confirm">
            <span>Delete thread and its messages?</span>
            <div className="thread-delete-confirm-actions">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={isRowBusy}
                onClick={() => setConfirmDeleteId(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-danger btn-sm"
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
        className="sheet-panel"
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
            className="btn-icon"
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
                className="field-input field-input-sm"
                placeholder="New thread title..."
                value={newTitle}
                maxLength={80}
                disabled={Boolean(workingId) || busy}
                onChange={(e) => setNewTitle(e.target.value)}
              />
              <button
                type="submit"
                className="btn btn-primary btn-sm"
                disabled={Boolean(workingId) || busy || !newTitle.trim()}
              >
                <Plus size={14} strokeWidth={1.75} />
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
