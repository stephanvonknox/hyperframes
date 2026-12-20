import { useState } from "react";
import { useDockLayoutStore } from "./dock/dockLayoutStore";

const SEEN_KEY = "hf-studio-quick-start-seen:v1";

/** A short, dismissible first-session map to the editor's three main areas. */
export function StudioQuickStart() {
  const [open, setOpen] = useState(() => {
    try {
      return window.localStorage.getItem(SEEN_KEY) !== "1";
    } catch {
      return false;
    }
  });

  const dismiss = () => {
    try {
      window.localStorage.setItem(SEEN_KEY, "1");
    } catch {
      // Storage can be disabled; the user can still dismiss this session.
    }
    setOpen(false);
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[110] flex items-center justify-center bg-black/55 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="quick-start-title"
    >
      <section className="w-full max-w-lg rounded-2xl border border-border-strong bg-surface p-6 text-text-1 shadow-2xl">
        <p className="text-xs font-semibold uppercase tracking-wider text-accent">
          Studio quick start
        </p>
        <h1 id="quick-start-title" className="mt-2 text-xl font-semibold">
          Make your first edit
        </h1>
        <ol className="mt-4 space-y-3 text-sm leading-6 text-text-3">
          <li>
            <strong className="text-text-1">1. Choose a composition.</strong> The left panel lists
            the pages and scenes in this project.
          </li>
          <li>
            <strong className="text-text-1">2. Preview and edit.</strong> Select an item in the
            canvas or timeline; its settings appear in the Inspector.
          </li>
          <li>
            <strong className="text-text-1">3. Export when ready.</strong> Export opens format
            settings. The Renders panel starts the encode and shows its progress.
          </li>
        </ol>
        <div className="mt-6 flex flex-wrap justify-end gap-2">
          <button
            type="button"
            className="rounded-lg px-4 py-2 text-sm text-text-3 hover:bg-hover"
            onClick={dismiss}
          >
            Close
          </button>
          <button
            type="button"
            className="rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-accent-ink hover:brightness-110"
            onClick={() => {
              useDockLayoutStore.getState().activatePanel("compositions");
              dismiss();
            }}
          >
            Show compositions
          </button>
        </div>
      </section>
    </div>
  );
}
