import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Download,
  History,
  RefreshCw,
  RotateCcw,
  X,
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  fetchCoachMemory,
  revertCoachMemory,
  saveCoachMemory,
  triggerBackfillSync,
  type CoachMemoryResponse,
  type CoachMemoryRevision,
} from "../api/client";
import { formatRelativeTime } from "../utils/format";

type MemoryTab = "memory" | "digest";

interface CoachMemorySheetProps {
  open: boolean;
  onClose: () => void;
  onSynced?: () => void;
}

function sourceLabel(source: string): string {
  if (source === "coach") return "Coach";
  if (source === "user") return "Manual";
  if (source === "revert") return "Undo";
  if (source === "initial") return "Initial";
  return source;
}

export function CoachMemorySheet({
  open,
  onClose,
  onSynced,
}: CoachMemorySheetProps) {
  const [tab, setTab] = useState<MemoryTab>("memory");
  const [data, setData] = useState<CoachMemoryResponse | null>(null);
  const [draft, setDraft] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [revertingId, setRevertingId] = useState<number | null>(null);
  const [backfilling, setBackfilling] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadMemory = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchCoachMemory();
      setData(res);
      setDraft(res.content);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load coach memory.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) {
      setNotice(null);
      setError(null);
      return;
    }
    void loadMemory();
  }, [open, loadMemory]);

  useEffect(() => {
    if (!open) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const maxChars = data?.max_chars ?? 6000;
  const isDirty = data !== null && draft !== data.content;
  const overLimit = draft.length > maxChars;
  const approxTokens = draft.trim() ? Math.max(1, Math.round(draft.length / 4)) : 0;
  const revisions = data?.revisions ?? [];
  const previousRev: CoachMemoryRevision | null =
    revisions.length >= 2 ? revisions[1] : null;
  const digest = data?.digest;

  async function handleSave() {
    if (!isDirty || overLimit || saving) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await saveCoachMemory(draft, "Manual edit");
      setData((prev) => ({
        ...updated,
        digest: prev?.digest,
      }));
      setDraft(updated.content);
      setNotice("Saved to coach_memory.md");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save memory.");
    } finally {
      setSaving(false);
    }
  }

  async function handleRevert(revId: number) {
    if (revertingId !== null || saving) return;
    setRevertingId(revId);
    setError(null);
    setNotice(null);
    try {
      const updated = await revertCoachMemory(revId);
      setData((prev) => ({
        ...updated,
        digest: prev?.digest,
      }));
      setDraft(updated.content);
      setNotice(`Restored revision #${revId}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not revert memory.");
    } finally {
      setRevertingId(null);
    }
  }

  async function handleBackfill() {
    if (backfilling) return;
    setBackfilling(true);
    setError(null);
    setNotice(null);
    try {
      const run = await triggerBackfillSync(56, 28);
      if (run.status === "error") {
        setError(run.details || "Backfill failed.");
      } else {
        setNotice(run.details || `Backfill complete (${run.items_added} new).`);
        await loadMemory();
        onSynced?.();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Backfill sync failed.");
    } finally {
      setBackfilling(false);
    }
  }

  return (
    <div
      className="thread-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="thread-sheet memory-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="Coach Memory and Running Digest"
      >
        <div className="thread-sheet-head">
          <div className="thread-sheet-title-group">
            <BookOpen size={16} />
            <h2>Coach Memory</h2>
            {data?.updated_at && (
              <span className="memory-updated-stamp">
                {formatRelativeTime(data.updated_at)}
              </span>
            )}
          </div>
          <button
            type="button"
            className="thread-icon-btn"
            onClick={onClose}
            aria-label="Close coach memory"
          >
            <X size={18} />
          </button>
        </div>

        <div className="memory-tabs">
          <button
            type="button"
            className={`memory-tab ${tab === "memory" ? "active" : ""}`}
            onClick={() => setTab("memory")}
          >
            <BookOpen size={14} />
            <span>Memory</span>
          </button>
          <button
            type="button"
            className={`memory-tab ${tab === "digest" ? "active" : ""}`}
            onClick={() => setTab("digest")}
          >
            <Activity size={14} />
            <span>Running Digest</span>
            {digest && (
              <span className="thread-count-pill num">{digest.run_count} runs</span>
            )}
          </button>
        </div>

        {error && (
          <div className="notice-banner signal memory-sheet-banner">{error}</div>
        )}
        {notice && (
          <div className="notice-banner pine memory-sheet-banner">{notice}</div>
        )}

        <div className="memory-sheet-body">
          {loading && !data ? (
            <div className="memory-loading">Loading coach memory...</div>
          ) : tab === "memory" ? (
            <>
              <p className="memory-help">
                Persistent notes cached across all threads. Add goals, paces, schedule,
                or niggles here — or tell Coach in chat and it will update sections
                automatically.
              </p>

              <textarea
                className={`memory-editor ${overLimit ? "over-limit" : ""}`}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                spellCheck={false}
                placeholder="# Athlete & Coach Memory"
                aria-label="Coach memory markdown"
              />

              <div className="memory-editor-meta">
                <span className={`num ${overLimit ? "text-signal" : ""}`}>
                  {draft.length.toLocaleString()} / {maxChars.toLocaleString()} chars · ~
                  {approxTokens} tok
                </span>
                {isDirty && <span className="memory-unsaved-tag">Unsaved changes</span>}
              </div>

              <div className="memory-actions-row">
                <div className="memory-actions-left">
                  <button
                    type="button"
                    className="btn-primary memory-btn"
                    disabled={!isDirty || overLimit || saving}
                    onClick={handleSave}
                  >
                    <Check size={14} />
                    <span>{saving ? "Saving..." : "Save"}</span>
                  </button>
                  {isDirty && (
                    <button
                      type="button"
                      className="btn-ghost memory-btn"
                      disabled={saving}
                      onClick={() => {
                        if (data) setDraft(data.content);
                        setNotice(null);
                      }}
                    >
                      Discard
                    </button>
                  )}
                </div>

                {previousRev && (
                  <button
                    type="button"
                    className="btn-ghost memory-btn"
                    disabled={saving || revertingId !== null}
                    onClick={() => handleRevert(previousRev.id)}
                    title={`Undo last change (${previousRev.reason || "previous snapshot"})`}
                  >
                    <RotateCcw size={13} />
                    <span>Undo last</span>
                  </button>
                )}
              </div>

              {revisions.length > 0 && (
                <div className="memory-history-box">
                  <button
                    type="button"
                    className="thread-archived-toggle"
                    onClick={() => setShowHistory((v) => !v)}
                    aria-expanded={showHistory}
                  >
                    {showHistory ? (
                      <ChevronDown size={15} />
                    ) : (
                      <ChevronRight size={15} />
                    )}
                    <History size={13} />
                    <span>Edit history ({revisions.length})</span>
                  </button>

                  {showHistory && (
                    <div className="memory-rev-list">
                      {revisions.map((rev, idx) => (
                        <div key={rev.id} className="memory-rev-row">
                          <div className="memory-rev-info">
                            <div className="memory-rev-top">
                              <span className={`memory-src-pill ${rev.source}`}>
                                {sourceLabel(rev.source)}
                              </span>
                              {rev.section && (
                                <span className="memory-rev-section">
                                  {rev.section}
                                </span>
                              )}
                              <span className="memory-rev-time">
                                {formatRelativeTime(rev.created_at)}
                              </span>
                            </div>
                            {rev.reason && (
                              <div className="memory-rev-reason">{rev.reason}</div>
                            )}
                          </div>
                          {idx === 0 ? (
                            <span className="memory-current-tag">Current</span>
                          ) : (
                            <button
                              type="button"
                              className="btn-ghost thread-mini-btn"
                              disabled={revertingId !== null || saving}
                              onClick={() => handleRevert(rev.id)}
                            >
                              {revertingId === rev.id ? "..." : "Restore"}
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </>
          ) : (
            <>
              <div className="digest-stats-strip">
                <div className="digest-stat-chip">
                  <span className="digest-stat-label">Local window</span>
                  <span className="digest-stat-val num">
                    {digest?.span_days ? `${digest.span_days}d` : "—"}
                  </span>
                </div>
                <div className="digest-stat-chip">
                  <span className="digest-stat-label">Runs</span>
                  <span className="digest-stat-val num">
                    {digest?.run_count ?? 0}
                  </span>
                </div>
                <div className="digest-stat-chip">
                  <span className="digest-stat-label">Cached size</span>
                  <span className="digest-stat-val num">
                    ~{digest?.estimated_tokens ?? 0} tok
                  </span>
                </div>
                <div className="digest-stat-chip">
                  <span className="digest-stat-label">Predictions</span>
                  <span className="digest-stat-val">
                    {digest?.has_race_predictions ? "Synced" : "Pending"}
                  </span>
                </div>
              </div>

              <div className="digest-preview-card md-body">
                {digest?.markdown ? (
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>
                    {digest.markdown}
                  </ReactMarkdown>
                ) : (
                  <p>No running digest computed yet. Run a Garmin sync first.</p>
                )}
              </div>

              <div className="digest-actions-row">
                <button
                  type="button"
                  className="btn-ghost memory-btn"
                  disabled={loading || backfilling}
                  onClick={() => void loadMemory()}
                >
                  <RefreshCw size={13} className={loading ? "spin" : ""} />
                  <span>Refresh</span>
                </button>
                <button
                  type="button"
                  className="btn-primary memory-btn"
                  disabled={backfilling || loading}
                  onClick={handleBackfill}
                  title="Pull up to 8 weeks of activities, 28 days of health, race predictions, and training status into SQLite"
                >
                  <Download size={13} className={backfilling ? "spin" : ""} />
                  <span>
                    {backfilling ? "Backfilling..." : "Backfill 8 weeks"}
                  </span>
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
