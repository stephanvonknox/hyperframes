import { memo, useContext, useEffect, useState, type MouseEvent } from "react";
import { QuickShare } from "./share/QuickShare";
import { Camera } from "../icons/SystemIcons";
import { useStudioShellContext } from "../contexts/StudioContext";
import { usePanelLayoutContext } from "../contexts/PanelLayoutContext";
import { trackStudioEvent } from "../utils/studioTelemetry";
import { Button, buttonBase, buttonSizes, buttonVariants, cn, Menu, MenuItem, Tooltip } from "./ui";
import { Dock } from "./dock/Dock";
import { InspectorIcon } from "./icons/InspectorIcon";
import { OpenInDesktopButton } from "./OpenInDesktopButton";
import { HyperframesLogo } from "./ui/HyperframesLogo";
import { ShowThemeToggle, ThemeToggle } from "./ThemeToggle";
import { studioApiFetch } from "../utils/studioApiFetch";
import { buildProjectHash } from "../utils/projectRouting";

interface ServedProject {
  id: string;
  title?: string;
}

interface StudioHeaderProps {
  captureFrameHref: string;
  captureFrameFilename: string;
  handleCaptureFrameClick: (event: MouseEvent<HTMLAnchorElement>) => void;
  refreshCaptureFrameTime: () => void;
  capturing?: boolean;
  inspectorButtonActive: boolean;
  inspectorPanelActive: boolean;
  beforeShare?: () => Promise<void>;
}

/**
 * Does the header's Inspector button open the panel, or close it?
 *
 * The dock has no separate "railed by window width" state (it shrinks panels,
 * never auto-hides the group), so `rightCollapsed` here is already the state
 * that decides whether the panel is actually showing.
 */
export function shouldOpenInspector(
  rightCollapsed: boolean,
  inspectorPanelActive: boolean,
): boolean {
  return rightCollapsed || !inspectorPanelActive;
}

// fallow-ignore-next-line complexity
export const StudioHeader = memo(function StudioHeader({
  captureFrameHref,
  captureFrameFilename,
  handleCaptureFrameClick,
  refreshCaptureFrameTime,
  capturing,
  inspectorButtonActive,
  inspectorPanelActive,
  beforeShare,
}: StudioHeaderProps) {
  const showThemeToggle = useContext(ShowThemeToggle);
  const { projectId, renderQueue } = useStudioShellContext();
  const { rightCollapsed, setRightCollapsed, setRightPanelTab } = usePanelLayoutContext();
  const isRendering = renderQueue.isRendering;
  const ffmpegMissing = renderQueue.ffmpegMissing;
  const [projects, setProjects] = useState<ServedProject[] | null>(null);
  const [projectsError, setProjectsError] = useState(false);
  const [projectActionError, setProjectActionError] = useState<string | null>(null);

  const runProjectAction = async (
    path: string,
    method: "POST" | "PATCH" | "DELETE",
    body?: unknown,
  ) => {
    setProjectActionError(null);
    const response = await studioApiFetch(path, {
      method,
      ...(body === undefined
        ? {}
        : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    const result: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const message = result && typeof result === "object" ? Reflect.get(result, "error") : null;
      throw new Error(typeof message === "string" ? message : "Project action failed");
    }
    return result;
  };

  useEffect(() => {
    let cancelled = false;
    studioApiFetch("/api/projects")
      .then(async (res) => {
        if (!res.ok) throw new Error("Could not load projects");
        const data: unknown = await res.json();
        const items = data && typeof data === "object" ? Reflect.get(data, "projects") : null;
        if (!Array.isArray(items)) throw new Error("Invalid project list");
        const valid = items.filter(
          (item): item is ServedProject =>
            Boolean(item) &&
            typeof item === "object" &&
            typeof Reflect.get(item, "id") === "string",
        );
        if (!cancelled) setProjects(valid);
      })
      .catch(() => {
        if (!cancelled) setProjectsError(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="flex items-center justify-between h-10 px-3 bg-surface border-b border-border-strong shrink-0">
      {/* Left: logo + project name */}
      <div className="flex items-center gap-2.5">
        <HyperframesLogo />
        <span className="text-step-13 text-text-5 select-none" aria-hidden="true">
          /
        </span>
      </div>
      {/* Right: toolbar buttons */}
      <div className="flex items-center gap-3">
        <div className="flex h-ctl items-center divide-x divide-border-strong overflow-hidden rounded-md border border-border-strong bg-bg-2">
          <Tooltip label={capturing ? "Capturing frame…" : "Capture current frame"} side="bottom">
            {/* A real download link, so it wears Button's recipe rather than being
              one: `download` on an <a> is what saves the frame, and no <button>
              can do that. `enabled:` never matches a link, so the ghost
              variant's hover look is repeated unprefixed here. */}
            <a
              href={captureFrameHref}
              download={captureFrameFilename}
              onClick={(e) => {
                if (capturing) {
                  e.preventDefault();
                  return;
                }
                trackStudioEvent("toolbar_action", { action: "capture_frame" });
                handleCaptureFrameClick(e);
              }}
              onFocus={refreshCaptureFrameTime}
              onPointerDown={refreshCaptureFrameTime}
              aria-disabled={capturing || undefined}
              className={cn(
                buttonBase,
                buttonVariants.ghost,
                buttonSizes.md,
                "h-full rounded-none max-[1000px]:px-2",
                capturing
                  ? "text-text-4 cursor-default"
                  : "hover:bg-hover hover:text-text-0 active:scale-[0.98]",
              )}
              aria-label={capturing ? "Capturing frame" : "Capture current frame"}
            >
              {capturing ? (
                <svg
                  className="animate-spin motion-reduce:animate-none h-3.5 w-3.5"
                  viewBox="0 0 24 24"
                  fill="none"
                  aria-hidden="true"
                >
                  <circle
                    className="opacity-25"
                    cx="12"
                    cy="12"
                    r="10"
                    stroke="currentColor"
                    strokeWidth="4"
                  />
                  <path
                    className="opacity-75"
                    fill="currentColor"
                    d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
                  />
                </svg>
              ) : (
                <Camera size={14} />
              )}
              <span className="max-[1000px]:hidden">{capturing ? "Capturing…" : "Capture"}</span>
            </a>
          </Tooltip>
          <Tooltip label="Inspector" side="bottom">
            <Button
              variant="ghost"
              aria-label="Inspector"
              aria-pressed={inspectorButtonActive}
              className={cn(
                "h-full rounded-none",
                inspectorButtonActive &&
                  "bg-on text-accent-ink enabled:hover:bg-on-hover enabled:hover:text-accent-ink",
              )}
              icon={<InspectorIcon size={16} />}
              onClick={() => {
                if (shouldOpenInspector(rightCollapsed, inspectorPanelActive)) {
                  trackStudioEvent("panel_toggle", { panel: "inspector", collapsed: false });
                  setRightPanelTab("design");
                  setRightCollapsed(false);
                  return;
                }
                trackStudioEvent("panel_toggle", { panel: "inspector", collapsed: true });
                // Keep the current selection when collapsing the Inspector — closing
                // the panel shouldn't deselect the element.
                setRightCollapsed(true);
              }}
            >
              Inspector
            </Button>
          </Tooltip>
        </div>
        {showThemeToggle && <ThemeToggle />}
        <Dock.WindowMenu />
        <OpenInDesktopButton />
        <QuickShare beforeShare={beforeShare} />
        <Tooltip
          label={
            ffmpegMissing
              ? "FFmpeg is not installed. Opens the Renders panel with the install command."
              : isRendering
                ? "A render is already in progress"
                : "Open export settings for this composition"
          }
          side="bottom"
        >
          <Button
            variant="primary"
            data-testid="header-export"
            disabled={isRendering}
            onClick={() => {
              if (isRendering) return;
              setRightPanelTab("renders");
              setRightCollapsed(false);
              // The header opens the settings first. The Renders panel owns the
              // explicit action that starts an encode.
            }}
          >
            {isRendering ? "Rendering…" : "Export…"}
          </Button>
        </Tooltip>
        <Menu
          aria-label="Projects"
          side="bottom"
          align="start"
          trigger={
            <Button variant="ghost" aria-label={`Current project: ${projectId}. Explore projects`}>
              <span className="max-w-48 truncate text-step-12 font-medium">{projectId}</span>
              <span aria-hidden="true" className="text-text-4">
                ⌄
              </span>
            </Button>
          }
        >
          <div className="min-w-60 p-1">
            <div className="px-2 py-1.5 text-step-10 font-semibold uppercase tracking-wide text-text-4">
              Projects
            </div>
            {projects === null && !projectsError && (
              <div className="px-2 py-2 text-text-4">Loading projects…</div>
            )}
            {projectsError && (
              <div role="status" className="px-2 py-2 text-text-4">
                Couldn’t load projects
              </div>
            )}
            {projects?.length === 0 && (
              <div className="px-2 py-2 text-text-4">No projects available</div>
            )}
            {projects?.map((project) => (
              <MenuItem
                key={project.id}
                aria-current={project.id === projectId ? "page" : undefined}
                onClick={() => {
                  if (project.id !== projectId) window.location.hash = buildProjectHash(project.id);
                }}
              >
                <span className="truncate">{project.title || project.id}</span>
                {project.id === projectId && (
                  <span aria-label="Current project" className="text-accent">
                    ✓
                  </span>
                )}
              </MenuItem>
            ))}
            <div className="my-1 border-t border-border-strong" />
            <MenuItem
              onClick={() => {
                const id = window.prompt("New project name");
                if (!id?.trim()) return;
                void runProjectAction("/api/projects", "POST", { id: id.trim() })
                  .then((result) => {
                    const project =
                      result && typeof result === "object" ? Reflect.get(result, "project") : null;
                    const nextId =
                      project && typeof project === "object" ? Reflect.get(project, "id") : null;
                    if (typeof nextId === "string") {
                      setProjects((current) => [...(current ?? []), { id: nextId }]);
                      window.location.hash = buildProjectHash(nextId);
                    }
                  })
                  .catch((error: unknown) =>
                    setProjectActionError(
                      error instanceof Error ? error.message : "Could not create project",
                    ),
                  );
              }}
            >
              <span>＋ New project</span>
            </MenuItem>
            {projects?.some((project) => project.id === projectId) && (
              <>
                <MenuItem
                  onClick={() => {
                    const id = window.prompt("Rename project", projectId);
                    if (!id?.trim() || id.trim() === projectId) return;
                    void runProjectAction(
                      `/api/projects/${encodeURIComponent(projectId)}`,
                      "PATCH",
                      { id: id.trim() },
                    )
                      .then(() => {
                        setProjects(
                          (current) =>
                            current?.map((project) =>
                              project.id === projectId ? { id: id.trim() } : project,
                            ) ?? [],
                        );
                        window.location.hash = buildProjectHash(id.trim());
                      })
                      .catch((error: unknown) =>
                        setProjectActionError(
                          error instanceof Error ? error.message : "Could not rename project",
                        ),
                      );
                  }}
                >
                  Rename current project…
                </MenuItem>
                <MenuItem
                  onClick={() => {
                    if (
                      !window.confirm(
                        `Delete “${projectId}” and all files in it? This cannot be undone.`,
                      )
                    )
                      return;
                    void runProjectAction(
                      `/api/projects/${encodeURIComponent(projectId)}`,
                      "DELETE",
                    )
                      .then(() => {
                        setProjects(
                          (current) => current?.filter((project) => project.id !== projectId) ?? [],
                        );
                        const next = projects?.find((project) => project.id !== projectId);
                        if (next) window.location.hash = buildProjectHash(next.id);
                        else window.location.reload();
                      })
                      .catch((error: unknown) =>
                        setProjectActionError(
                          error instanceof Error ? error.message : "Could not delete project",
                        ),
                      );
                  }}
                >
                  Delete current project…
                </MenuItem>
              </>
            )}
            {projectActionError && (
              <div role="alert" className="max-w-64 px-2 py-2 text-danger-ink">
                {projectActionError}
              </div>
            )}
          </div>
        </Menu>
      </div>
    </div>
  );
});
