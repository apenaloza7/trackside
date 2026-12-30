import type { ModelMode } from "../api/client";

interface ModelPillProps {
  value: ModelMode;
  onChange: (mode: ModelMode) => void;
  disabled?: boolean;
}

const OPTIONS: { id: ModelMode; label: string }[] = [
  { id: "auto", label: "Auto" },
  { id: "fast", label: "Fast" },
  { id: "coach", label: "Coach" },
];

export function ModelPill({ value, onChange, disabled }: ModelPillProps) {
  return (
    <div className="segmented" role="radiogroup" aria-label="Coach model mode">
      {OPTIONS.map((opt) => {
        const active = value === opt.id;
        return (
          <button
            key={opt.id}
            type="button"
            role="radio"
            aria-checked={active}
            disabled={disabled}
            className={`${active ? "active" : ""} ${opt.id === "coach" ? "telemetry" : ""}`.trim()}
            onClick={() => onChange(opt.id)}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}
