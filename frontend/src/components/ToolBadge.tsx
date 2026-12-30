import { BookOpen, Wrench } from "lucide-react";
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

  const onlyMemory =
    !runningTool &&
    tools.length > 0 &&
    tools.every((t) => t.name === "update_coach_memory");

  let label: string;
  if (runningTool === "update_coach_memory") {
    label = "Updating coach memory...";
  } else if (runningTool) {
    label = `Checking ${humanizeToolName(runningTool)}...`;
  } else if (onlyMemory) {
    label =
      tools.length === 1 && tools[0].summary
        ? `Memory updated: ${tools[0].summary}`
        : `Updated coach memory (${tools.length})`;
  } else {
    label = `Used ${tools.length} ${tools.length === 1 ? "tool" : "tools"}`;
  }

  return (
    <details className={`tool-disclosure ${onlyMemory ? "memory-update" : ""}`}>
      <summary>
        {onlyMemory || runningTool === "update_coach_memory" ? (
          <BookOpen size={14} strokeWidth={1.75} />
        ) : (
          <Wrench size={14} strokeWidth={1.75} />
        )}
        <span>{label}</span>
      </summary>
      {tools.length > 0 && (
        <ul>
          {tools.map((t, i) => (
            <li key={`${t.name}-${i}`}>
              {t.name}
              {t.summary ? ` (${t.summary})` : ""}
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}
