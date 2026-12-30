import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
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
  type CoachMemoryResponse,
  type CoachMemoryRevision,
} from "../api/client";
import { formatRelativeTime } from "../utils/format";

type MemoryTab = "memory" | "digest";

interface CoachMemorySheetProps {
  open: boolean;
  onClose: () => void;
}

function sourceMeta(source: string): { label: string; tone: string } {
  if (source === "coach") return { label: "Coach", tone: "ok" };
  if (source === "user") return { label: "Manual", tone: "" };
  if (source === "revert") return { label: "Undo", tone: "warn" };
  if (source === "initial") return { label: "Initial", tone: "" };
  return { label: source, tone: "" };
}

function formatDigestMarkdown(markdown: string): string {
  return markdown
    .replace(/\s*\(Auto-Computed from Local Garmin SQLite\)/i, "")
    .replace(/\s*\[id:[^\]]+\]/g, "")
    .replace(/\bin local SQLite\b/gi, "locally");
}

export function CoachMemorySheet({ open, onClose }: CoachMemorySheetProps) {
  const [tab, setTab] = useState<MemoryTab>("memory");
  const [data, setData] = useState<CoachMemoryResponse | null>(null);
  const [draft, setDraft] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [revertingId, setRevertingId] = useState<number | null>(null);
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
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", handleKeyDown);
    };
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
      setNotice("Coach memory saved");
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

  return (
    <div
      className="sheet-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="sheet-panel memory-sheet-panel"
        role="dialog"
        aria-modal="true"
        aria-label="Coach Memory and Running Digest"
      >
        <div className="sheet-handle-wrap" aria-hidden="true">
          <span className="sheet-handle" />
        </div>

        <header className="sheet-header">
          <div className="sheet-title-group">
            <BookOpen size={16} strokeWidth={1.75} />
            <div className="sheet-title-stack">
              <h2 className="sheet-title">Coach memory</h2>
              {data?.updated_at && (
                <span className="sheet-subtitle">
                  {formatRelativeTime(data.updated_at).replace(/^Synced /, "Updated ")}
                </span>
              )}
            </div>
          </div>
          <button
            type="button"
            className="btn-icon"
            onClick={onClose}
            aria-label="Close coach memory"
          >
            <X size={18} strokeWidth={1.75} />
          </button>
        </header>

        <div className="sheet-subheader">
          <div
            className="segmented block memory-tabs"
            role="tablist"
            aria-label="Memory view"
          >
            <button
              type="button"
              id="memory-tab-notes"
              role="tab"
              aria-selected={tab === "memory"}
              aria-controls="memory-panel-notes"
              className={tab === "memory" ? "active" : ""}
              onClick={() => setTab("memory")}
            >
              <BookOpen size={14} strokeWidth={1.75} />
              <span>Notes</span>
            </button>
            <button
              type="button"
              id="memory-tab-digest"
              role="tab"
              aria-selected={tab === "digest"}
              aria-controls="memory-panel-digest"
              className={tab === "digest" ? "active" : ""}
              onClick={() => setTab("digest")}
            >
              <Activity size={14} strokeWidth={1.75} />
              <span>Digest</span>
              {digest && (
                <span className="pill ok num memory-tab-badge">
                  {digest.run_count}
                </span>
              )}
            </button>
          </div>
        </div>

        <div className="sheet-body">
          {error && (
            <div className="notice-banner danger" style={{ marginBottom: 0 }}>
              <span>{error}</span>
            </div>
          )}
          {notice && (
            <div className="notice-banner ok" style={{ marginBottom: 0 }}>
              <span>{notice}</span>
            </div>
          )}

          {loading && !data ? (
            <div className="sheet-loading">Loading coach memory...</div>
          ) : tab === "memory" ? (
            <div
              id="memory-panel-notes"
              role="tabpanel"
              aria-labelledby="memory-tab-notes"
              className="memory-tabpanel"
            >
              <p className="memory-help">
                Shared across every coaching thread. Edit goals, paces, or niggles
                here, or mention them in chat to update automatically.
              </p>

              <textarea
                className={`memory-editor ${overLimit ? "over-limit" : ""}`}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                spellCheck={false}
                placeholder="# Goals, target paces, and training notes"
                aria-label="Coach memory notes"
              />

              <div className="memory-editor-meta">
                <span className={`num ${overLimit ? "text-danger" : ""}`}>
                  {draft.length.toLocaleString()} / {maxChars.toLocaleString()} chars · ~
                  {approxTokens.toLocaleString()} tokens
                </span>
                {isDirty && <span className="memory-unsaved-tag">Unsaved changes</span>}
              </div>

              <div className="memory-actions-row">
                <div className="memory-actions-left">
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={!isDirty || overLimit || saving}
                    onClick={handleSave}
                  >
                    <Check size={15} strokeWidth={2} />
                    <span>{saving ? "Saving..." : "Save"}</span>
                  </button>
                  {isDirty && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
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
                    className="btn btn-secondary btn-sm"
                    disabled={saving || revertingId !== null}
                    onClick={() => handleRevert(previousRev.id)}
                    title={`Undo last change (${previousRev.reason || "previous snapshot"})`}
                  >
                    <RotateCcw size={14} strokeWidth={1.75} />
                    <span>Undo last</span>
                  </button>
                )}
              </div>

              {revisions.length > 0 && (
                <div className="memory-history-box">
                  <button
                    type="button"
                    className="disclosure-toggle"
                    onClick={() => setShowHistory((v) => !v)}
                    aria-expanded={showHistory}
                  >
                    {showHistory ? (
                      <ChevronDown size={16} strokeWidth={1.75} />
                    ) : (
                      <ChevronRight size={16} strokeWidth={1.75} />
                    )}
                    <History size={14} strokeWidth={1.75} />
                    <span>Edit history ({revisions.length})</span>
                  </button>

                  {showHistory && (
                    <div className="memory-rev-list">
                      {revisions.map((rev, idx) => {
                        const src = sourceMeta(rev.source);
                        return (
                          <div key={rev.id} className="memory-rev-row">
                            <div className="memory-rev-info">
                              <div className="memory-rev-top">
                                <span className={`pill ${src.tone}`.trim()}>
                                  {src.label}
                                </span>
                                {rev.section && (
                                  <span className="memory-rev-section">
                                    {rev.section}
                                  </span>
                                )}
                                <span className="memory-rev-time">
                                  {formatRelativeTime(rev.created_at).replace(/^Synced /, "")}
                                </span>
                              </div>
                              {rev.reason && (
                                <div className="memory-rev-reason">{rev.reason}</div>
                              )}
                            </div>
                            {idx === 0 ? (
                              <span className="pill ok">Current</span>
                            ) : (
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                disabled={revertingId !== null || saving}
                                onClick={() => handleRevert(rev.id)}
                              >
                                {revertingId === rev.id ? "..." : "Restore"}
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div
              id="memory-panel-digest"
              role="tabpanel"
              aria-labelledby="memory-tab-digest"
              className="memory-tabpanel"
            >
              <div className="digest-stats-strip">
                <div className="digest-stat-chip">
                  <span className="digest-stat-label">Window</span>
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
                  <span className="digest-stat-label">Predictions</span>
                  <span
                    className={`digest-stat-val ${
                      digest?.has_race_predictions ? "is-synced" : "is-pending"
                    }`}
                  >
                    {digest?.has_race_predictions ? "Synced" : "Pending"}
                  </span>
                </div>
              </div>

              <div className="digest-preview-card md-body">
                {digest?.markdown ? (
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>
                    {formatDigestMarkdown(digest.markdown)}
                  </ReactMarkdown>
                ) : (
                  <p>No running digest computed yet. Run a Garmin sync first.</p>
                )}
              </div>

              <div className="digest-footer-row">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={loading}
                  onClick={() => void loadMemory()}
                >
                  <RefreshCw size={14} strokeWidth={1.75} className={loading ? "spin" : ""} />
                  <span>Refresh</span>
                </button>
                {digest && (
                  <span className="digest-context-note num">
                    Context footprint: ~{digest.estimated_tokens.toLocaleString()} tokens
                  </span>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
