import { useEffect, useState } from "react";
import { buildProjectHash, parseProjectIdFromHash } from "../utils/projectRouting";
import { useMountEffect } from "./useMountEffect";
import { trackStudioEvent } from "../utils/studioTelemetry";
import { studioApiFetch } from "../utils/studioApiFetch";
import type { ProjectStartupListing } from "./useFileTree";

interface ServerConnectionState {
  projectId: string | null;
  resolving: boolean;
  waitingForServer: boolean;
  startupListing: ProjectStartupListing | null;
}

/**
 * Resolves the active project ID against the server.
 *
 * If the hash contains a project ID the server is still contacted — this
 * ensures a dead server (bookmark-reload case) enters the waiting state
 * rather than mounting the full Studio against a non-responsive API.
 *
 * Polls every 2 s until the server responds, then transitions automatically.
 * Cleans up pending timers on unmount so it is safe under React StrictMode.
 */
/**
 * Whether a hash-supplied project id still names something the server can
 * resolve. Three answers, not two: a failed request must NOT be read as
 * "missing", or one network blip would discard a perfectly good deep link.
 *
 * Resolved through `/api/projects/:id`, which calls the same
 * `adapter.resolveProject` the file routes use. A match against the
 * `/api/projects` list would be wrong twice over: that list omits session ids
 * (which resolve fine) and skips project dirs without an `index.html`.
 */
type ProjectHashVerdict = {
  outcome: "ok" | "missing" | "unknown";
  /** HTTP status when the server answered; absent on a rejected request. */
  status?: number;
  listing?: ProjectStartupListing;
};

async function resolveHashProject(id: string): Promise<ProjectHashVerdict> {
  try {
    const res = await studioApiFetch(`/api/projects/${encodeURIComponent(id)}`);
    if (res.ok) {
      const data = await Promise.resolve()
        .then(() => res.json())
        .catch(() => null);
      const listing =
        data && Array.isArray(data.files) && Array.isArray(data.compositions)
          ? { projectId: id, data }
          : undefined;
      return { outcome: "ok", status: res.status, listing };
    }
    return { outcome: res.status === 404 ? "missing" : "unknown", status: res.status };
  } catch {
    return { outcome: "unknown" };
  }
}

/**
 * What the hash validation decided. Without this, a tab that kept a hash
 * because the check itself failed ("unknown") is indistinguishable from one
 * that never ran the check — the two have different fixes and, until this
 * event, no way to tell them apart in production.
 */
/**
 * Rewrite the project hash WITHOUT pushing a history entry.
 *
 * `location.hash =` pushes. That leaves the dead id as the previous entry, so
 * Back returns to it — and now that hashchange validates, Back would re-run the
 * whole fallback and push again, leaving a trail of dead ids the user cannot
 * escape with the Back button.
 */
function replaceProjectHash(projectId: string): void {
  window.history.replaceState(null, "", buildProjectHash(projectId));
}

/**
 * The first project the server offers, for a hash that resolves to nothing.
 *
 * Fetched here rather than cached from mount: the mount fetch is a snapshot,
 * and the scenario this exists for is exactly the one where the project list
 * changed underneath a long-lived tab.
 */
async function firstProjectId(): Promise<string | null> {
  try {
    const res = await studioApiFetch("/api/projects");
    const data = (await res.json()) as { projects?: Array<{ id?: string }> };
    return data.projects?.[0]?.id ?? null;
  } catch {
    return null;
  }
}

function reportHashVerdict(stage: "mount" | "hashchange", verdict: ProjectHashVerdict): void {
  trackStudioEvent("project_hash_validated", {
    stage,
    outcome: verdict.outcome,
    ...(verdict.status === undefined ? {} : { status: verdict.status }),
  });
}

type StartupResolution = {
  verdict: ProjectHashVerdict | null;
  projectId: string | null;
  listing: ProjectStartupListing | null;
  replaceHash: boolean;
};

async function resolveStartupProject(hashProjectId: string | null): Promise<StartupResolution> {
  const verdict = hashProjectId ? await resolveHashProject(hashProjectId) : null;
  if (verdict?.outcome === "ok") {
    return {
      verdict,
      projectId: hashProjectId,
      listing: verdict.listing ?? null,
      replaceHash: false,
    };
  }

  const response = await studioApiFetch("/api/projects");
  const data = (await response.json()) as { projects?: Array<{ id: string }> };
  const keepHash = verdict?.outcome === "unknown";
  return {
    verdict,
    projectId: keepHash ? hashProjectId : (data.projects?.[0]?.id ?? null),
    listing: null,
    replaceHash: !keepHash,
  };
}

export function useServerConnection(): ServerConnectionState {
  const [projectId, setProjectId] = useState<string | null>(null);
  const [resolving, setResolving] = useState(true);
  const [waitingForServer, setWaitingForServer] = useState(false);
  const [startupListing, setStartupListing] = useState<ProjectStartupListing | null>(null);

  useMountEffect(() => {
    let cancelled = false;
    // Explicitly `number` (the DOM return of window.setTimeout) rather than
    // ReturnType<typeof window.setTimeout> — with @types/node present, that infers
    // NodeJS.Timeout and clashes with the DOM number the call actually returns.
    let retryTimer: number | null = null;

    function scheduleRetry() {
      setWaitingForServer(true);
      retryTimer = window.setTimeout(tryConnect, 2000);
    }

    async function tryConnect() {
      const hashProjectId = parseProjectIdFromHash(window.location.hash);
      try {
        const resolution = await resolveStartupProject(hashProjectId);
        if (cancelled || parseProjectIdFromHash(window.location.hash) !== hashProjectId) return;
        if (resolution.verdict) reportHashVerdict("mount", resolution.verdict);
        if (!resolution.projectId) {
          scheduleRetry();
          return;
        }
        setProjectId(resolution.projectId);
        setStartupListing(resolution.listing);
        setWaitingForServer(false);
        if (resolution.replaceHash) replaceProjectHash(resolution.projectId);
      } catch {
        if (!cancelled) scheduleRetry();
      } finally {
        if (!cancelled) setResolving(false);
      }
    }

    void tryConnect();
    return () => {
      cancelled = true;
      if (retryTimer !== null) clearTimeout(retryTimer);
    };
  });

  // eslint-disable-next-line no-restricted-syntax
  useEffect(() => {
    const onHashChange = () => {
      const next = parseProjectIdFromHash(window.location.hash);
      if (!next || next === projectId) return;
      // Validated, not adopted. The mount path has checked its hash since
      // v0.8.52; this path took any id the URL offered, so changing projects
      // re-armed the same dead-tab failure the mount check exists to prevent.
      void (async () => {
        const verdict = await resolveHashProject(next);
        // Ground truth, not a captured flag. This effect re-registers on every
        // projectId change, so a generation counter in this closure would reset
        // and an in-flight verdict from the previous registration would read as
        // current — adopting a project the user has already navigated away from.
        // The hash itself cannot go stale.
        if (parseProjectIdFromHash(window.location.hash) !== next) return;
        reportHashVerdict("hashchange", verdict);
        if (verdict.outcome !== "missing") {
          setStartupListing(verdict.listing ?? null);
          setProjectId(next);
          return;
        }
        const fallbackId = await firstProjectId();
        if (parseProjectIdFromHash(window.location.hash) !== next) return;
        if (!fallbackId) return;
        setStartupListing(null);
        setProjectId(fallbackId);
        replaceProjectHash(fallbackId);
      })();
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, [projectId]);

  return { projectId, resolving, waitingForServer, startupListing };
}
