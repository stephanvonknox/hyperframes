import { memo } from "react";
import { buildProjectApiPath } from "../../utils/projectRouting";
import { basename, getCategory } from "./assetHelpers";
import type { RenderJob } from "../renders/useRenderQueue";

interface ProjectOverviewProps {
  assets: string[];
  projectId: string;
  jobs: RenderJob[];
  onAddAssetToTimeline?: (path: string) => void;
}

export const ProjectOverview = memo(function ProjectOverview({
  assets,
  projectId,
  jobs,
  onAddAssetToTimeline,
}: ProjectOverviewProps) {
  const videos = assets.filter((path) => getCategory(path) === "video");
  const outputs = [...jobs].reverse();
  return (
    <div className="space-y-5 px-3 py-2">
      <section aria-labelledby="project-input-videos">
        <div className="mb-2 flex items-center justify-between px-1">
          <h3 id="project-input-videos" className="text-xs font-semibold text-panel-text-1">
            Input videos
          </h3>
          <span className="text-[10px] text-panel-text-5">{videos.length}</span>
        </div>
        {videos.length ? (
          <ul className="space-y-1">
            {videos.map((path) => (
              <li key={path}>
                <button
                  type="button"
                  onClick={() => onAddAssetToTimeline?.(path)}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-[11px] text-panel-text-2 hover:bg-panel-input hover:text-panel-text-0"
                  title={`Add ${basename(path)} to the timeline`}
                >
                  <span aria-hidden="true" className="text-accent-ink">
                    ▶
                  </span>
                  <span className="min-w-0 flex-1 truncate">{basename(path)}</span>
                  <span className="text-[9px] text-panel-text-5">Add</span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="rounded-md bg-panel-input px-3 py-2 text-[11px] text-panel-text-4">
            Import a video to start this project.
          </p>
        )}
      </section>

      <section aria-labelledby="project-output-files">
        <div className="mb-2 flex items-center justify-between px-1">
          <h3 id="project-output-files" className="text-xs font-semibold text-panel-text-1">
            Output files
          </h3>
          <span className="text-[10px] text-panel-text-5">
            {outputs.filter((job) => job.status === "complete").length}
          </span>
        </div>
        {outputs.length ? (
          <ul className="space-y-1">
            {outputs.map((job) => {
              const fileUrl = buildProjectApiPath(
                projectId,
                `/renders/file/${encodeURIComponent(job.filename)}`,
              );
              return (
                <li
                  key={job.id}
                  className="flex items-center gap-2 rounded-md bg-panel-input px-2 py-2 text-[11px]"
                >
                  <span
                    aria-hidden="true"
                    className={job.status === "complete" ? "text-emerald-500" : "text-panel-text-5"}
                  >
                    {job.status === "complete" ? "●" : "◌"}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-panel-text-1">{job.filename}</span>
                    <span className="text-[9px] text-panel-text-5">
                      {job.status === "rendering"
                        ? `${Math.round(job.progress)}% rendering`
                        : job.status}
                    </span>
                  </span>
                  {job.status === "complete" && (
                    <a
                      href={fileUrl}
                      download={job.filename}
                      className="rounded px-2 py-1 font-medium text-accent-ink hover:bg-panel-accent/15"
                      aria-label={`Download ${job.filename}`}
                    >
                      Download
                    </a>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="rounded-md bg-panel-input px-3 py-2 text-[11px] text-panel-text-4">
            Render the composition to see its output here.
          </p>
        )}
      </section>
    </div>
  );
});
