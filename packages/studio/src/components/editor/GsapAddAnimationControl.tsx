import { ADD_METHODS, ADD_METHOD_LABELS, METHOD_TOOLTIPS } from "./gsapAnimationConstants";
import type { StudioMotionPreset } from "./studioMotionTypes";

const STYLES = {
  classic: {
    method:
      "rounded-lg border border-neutral-700 bg-neutral-900 px-2.5 py-1.5 text-[11px] font-medium text-neutral-300 transition-colors hover:border-neutral-600 hover:text-text-0",
    cancel: "px-1.5 text-[11px] text-neutral-500 hover:text-neutral-300",
    trigger: "text-[11px] font-medium text-neutral-400 transition-colors hover:text-neutral-200",
  },
  flat: {
    method:
      "rounded-lg border border-panel-border-input bg-panel-input px-2.5 py-1.5 text-[11px] font-medium text-panel-text-2 transition-colors hover:border-panel-text-4 hover:text-panel-text-0",
    cancel: "px-1.5 text-[11px] text-panel-text-3 hover:text-panel-text-1",
    trigger: "text-[11px] font-medium text-panel-text-3 transition-colors hover:text-panel-text-1",
  },
};

const MOTION_PRESETS: ReadonlyArray<{ id: StudioMotionPreset; label: string; detail: string }> = [
  { id: "fade-up", label: "Fade up", detail: "Soft rise" },
  { id: "slide-left", label: "Slide in", detail: "From left" },
  { id: "scale-pop", label: "Scale pop", detail: "Gentle scale" },
  { id: "rotate-in", label: "Rotate in", detail: "Subtle turn" },
];

export function GsapAddAnimationControl({
  open,
  setOpen,
  onAddAnimation,
  onAddMotionPreset,
  duration,
  setDuration,
  stagger,
  setStagger,
  track,
  variant,
}: {
  open: boolean;
  setOpen: (open: boolean) => void;
  onAddAnimation: (method: "to" | "from" | "set" | "fromTo") => void;
  onAddMotionPreset?: (preset: StudioMotionPreset, duration: number, stagger: number) => void;
  duration: number;
  setDuration: (duration: number) => void;
  stagger: number;
  setStagger: (stagger: number) => void;
  track: (control: string, name: string) => void;
  variant: keyof typeof STYLES;
}) {
  const styles = STYLES[variant];

  return (
    <div className="relative pt-1">
      {open ? (
        <div className="rounded-lg border border-neutral-800 bg-neutral-950/70 p-2">
          <div className="mb-1.5 flex items-center justify-between">
            <span className="text-[9px] font-semibold uppercase tracking-[0.12em] text-neutral-500">
              Motion starters
            </span>
            <button type="button" onClick={() => setOpen(false)} className={styles.cancel}>
              Close
            </button>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            {MOTION_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => {
                  track("button", `Add motion preset ${preset.id}`);
                  onAddMotionPreset?.(preset.id, duration, stagger);
                  setOpen(false);
                }}
                className="group rounded-md border border-neutral-800 bg-neutral-900/80 px-2 py-1.5 text-left transition-colors hover:border-accent/50 hover:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
              >
                <span className="block text-[10px] font-medium text-neutral-200 group-hover:text-text-0">
                  {preset.label}
                </span>
                <span className="block text-[8px] text-neutral-500">{preset.detail}</span>
              </button>
            ))}
          </div>
          <div className="mt-2 grid grid-cols-2 gap-1.5 border-t border-neutral-800 pt-2">
            <label className="flex items-center justify-between gap-2 text-[9px] text-neutral-500">
              Duration
              <select
                aria-label="Motion duration"
                value={duration}
                onChange={(event) => setDuration(Number(event.currentTarget.value))}
                className="rounded border border-neutral-800 bg-neutral-900 px-1.5 py-1 text-[9px] text-neutral-200"
              >
                {[0.35, 0.5, 0.6, 0.8, 1].map((value) => (
                  <option key={value} value={value}>
                    {value.toFixed(2)}s
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center justify-between gap-2 text-[9px] text-neutral-500">
              Stagger · class targets
              <select
                aria-label="Motion stagger"
                value={stagger}
                onChange={(event) => setStagger(Number(event.currentTarget.value))}
                className="rounded border border-neutral-800 bg-neutral-900 px-1.5 py-1 text-[9px] text-neutral-200"
              >
                {[0, 0.04, 0.08, 0.12, 0.18].map((value) => (
                  <option key={value} value={value}>
                    {value === 0 ? "Off" : `${value.toFixed(2)}s`}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5 border-t border-neutral-800 pt-2">
            {ADD_METHODS.map((method) => (
              <button
                key={method}
                type="button"
                title={METHOD_TOOLTIPS[method]}
                onClick={() => {
                  track("button", `Add ${method} animation`);
                  onAddAnimation(method);
                  setOpen(false);
                }}
                className={styles.method}
              >
                {ADD_METHOD_LABELS[method] ?? method}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className={styles.trigger}
          title="Add a new animation effect to this element"
        >
          + Add effect
        </button>
      )}
    </div>
  );
}
