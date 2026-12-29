import { Wrench } from "lucide-react";
import type { ToolCallTrace } from "../api/client";

interface ToolBadgeProps {
  tools: ToolCallTrace[];
  runningTool?: string | null;
}

export function ToolBadge({ tools, runningTool }: ToolBadgeProps) {
  if (tools.length === 0 && !runningTool) return null;

  const label = runningTool
    ? `Running ${runningTool}`
    : `Checked ${tools.length} Garmin ${tools.length === 1 ? "tool" : "tools"}`;

  return (
    <details className="tool-disclosure">
      <summary>
        <Wrench size={13} />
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
