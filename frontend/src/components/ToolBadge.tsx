import { BookOpen, ChevronRight, Globe, Wrench } from "lucide-react";
import type { ToolCallTrace } from "../api/client";

interface ToolBadgeProps {
  tools: ToolCallTrace[];
  runningTool?: string | null;
}

function humanizeToolName(raw: string): string {
  return raw
    .replace(/^(get_|fetch_|list_|read_)/, "")
    .replace(/_/g, " ")
    .trim();
}

export function ToolBadge({ tools, runningTool }: ToolBadgeProps) {
  if (tools.length === 0 && !runningTool) return null;

  const isMemoryRunning = runningTool === "update_coach_memory";
  const isWebRunning = runningTool === "web_search";
  const onlyMemory =
    !runningTool &&
    tools.length > 0 &&
    tools.every((t) => t.name === "update_coach_memory");
  const onlyWeb =
    !runningTool &&
    tools.length > 0 &&
    tools.every((t) => t.name === "web_search");

  let label: string;
  if (isMemoryRunning) {
    label = "Updating coach memory...";
  } else if (isWebRunning) {
    label = "Searching the web...";
  } else if (runningTool) {
    label = `Checking ${humanizeToolName(runningTool)}...`;
  } else if (onlyMemory) {
    label =
      tools.length === 1 && tools[0].summary
        ? `Memory updated: ${tools[0].summary}`
        : `Updated coach memory (${tools.length})`;
  } else if (onlyWeb) {
    label =
      tools.length === 1
        ? "Searched the web"
        : `Searched the web (${tools.length})`;
  } else {
    label = `Used ${tools.length} ${tools.length === 1 ? "tool" : "tools"}`;
  }

  const className = [
    "tool-disclosure",
    onlyMemory || isMemoryRunning ? "memory-update" : "",
    onlyWeb || isWebRunning ? "web-search" : "",
    runningTool ? "running" : "",
  ]
    .filter(Boolean)
    .join(" ");

  if (runningTool && tools.length === 0) {
    return (
      <div className={className} role="status" aria-live="polite">
        <div className="tool-summary-static">
          <span className="tool-pulse-dot" aria-hidden="true" />
          <span>{label}</span>
        </div>
      </div>
    );
  }

  return (
    <details className={className}>
      <summary>
        {runningTool ? (
          <span className="tool-pulse-dot" aria-hidden="true" />
        ) : onlyMemory ? (
          <BookOpen size={13} strokeWidth={1.85} className="tool-icon" />
        ) : onlyWeb ? (
          <Globe size={13} strokeWidth={1.85} className="tool-icon" />
        ) : (
          <Wrench size={13} strokeWidth={1.85} className="tool-icon" />
        )}
        <span className="tool-label">{label}</span>
        {tools.length > 0 && (
          <ChevronRight
            size={13}
            strokeWidth={2}
            className="tool-chevron"
            aria-hidden="true"
          />
        )}
      </summary>
      {tools.length > 0 && (
        <ul>
          {tools.map((t, i) => (
            <li key={`${t.name}-${i}`}>
              <span className="tool-item-name">{t.name}</span>
              {t.summary ? (
                <span className="tool-item-summary"> — {t.summary}</span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}
