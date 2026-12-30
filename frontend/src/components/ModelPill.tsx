import { useEffect, useRef, useState } from "react";
import { Check, ChevronUp, SlidersHorizontal, Sparkles, Zap } from "lucide-react";
import type { ModelMode } from "../api/client";

interface ModelPillProps {
  value: ModelMode;
  onChange: (mode: ModelMode) => void;
  disabled?: boolean;
  align?: "left" | "right";
}

interface ModeOption {
  id: ModelMode;
  label: string;
  description: string;
  Icon: typeof Sparkles;
}

const OPTIONS: ModeOption[] = [
  {
    id: "auto",
    label: "Auto",
    description: "Smart routing (Haiku for checks, Sonnet for plans)",
    Icon: Sparkles,
  },
  {
    id: "fast",
    label: "Fast",
    description: "Quick stat & recovery check-ins",
    Icon: Zap,
  },
  {
    id: "coach",
    label: "Coach",
    description: "Deep training & workout design",
    Icon: SlidersHorizontal,
  },
];

export function ModelPill({
  value,
  onChange,
  disabled,
  align = "right",
}: ModelPillProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const current = OPTIONS.find((opt) => opt.id === value) ?? OPTIONS[0];
  const CurrentIcon = current.Icon;

  useEffect(() => {
    if (disabled && open) {
      setOpen(false);
    }
  }, [disabled, open]);

  useEffect(() => {
    if (!open) return;

    function handlePointerDown(e: PointerEvent) {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    }

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    }

    document.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  return (
    <div className="model-picker" ref={containerRef}>
      <button
        ref={triggerRef}
        type="button"
        className={`model-trigger ${value === "coach" ? "telemetry" : ""} ${
          open ? "open" : ""
        }`.trim()}
        disabled={disabled}
        aria-label="Coach model mode"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        <CurrentIcon size={14} strokeWidth={1.85} className="model-trigger-icon" />
        <span className="model-trigger-label">{current.label}</span>
        <ChevronUp size={13} strokeWidth={2} className="model-trigger-caret" />
      </button>

      {open && (
        <div
          className={`model-popover align-${align}`}
          role="menu"
          aria-label="Coach model mode"
        >
          {OPTIONS.map((opt) => {
            const active = value === opt.id;
            const OptIcon = opt.Icon;
            return (
              <button
                key={opt.id}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                className={`model-option ${active ? "active" : ""} ${
                  opt.id === "coach" ? "telemetry" : ""
                }`.trim()}
                onClick={() => {
                  onChange(opt.id);
                  setOpen(false);
                }}
              >
                <span className="model-option-icon" aria-hidden="true">
                  <OptIcon size={15} strokeWidth={1.85} />
                </span>
                <span className="model-option-copy">
                  <span className="model-option-title">{opt.label}</span>
                  <span className="model-option-desc">{opt.description}</span>
                </span>
                {active && (
                  <Check
                    size={15}
                    strokeWidth={2.25}
                    className="model-option-check"
                    aria-hidden="true"
                  />
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
