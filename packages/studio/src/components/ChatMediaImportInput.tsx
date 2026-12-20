import { reviewSelectedVideo, type SourceVideoReview } from "./chatVideoReview";
import type { ChatProjectSnapshot } from "./chatEditTransaction";

export interface ChatMediaImportOutcome {
  uploaded: string[];
  sourceReview?: SourceVideoReview;
  sourceReviewError?: string;
  uploadError?: string;
  projectBaseline?: ChatProjectSnapshot;
}

interface ChatMediaImportInputProps {
  addToTimeline: boolean;
  disabled: boolean;
  originalInstruction: string;
  onStart: () => void;
  onStatus: (status: string) => void;
  onComplete: (outcome: ChatMediaImportOutcome) => Promise<void>;
  onFinish: () => void;
}

declare global {
  interface Window {
    __hyperframesImportMedia?: (files: File[], addToTimeline?: boolean) => Promise<string[]>;
  }
}

function isVideo(file: File): boolean {
  return file.type.startsWith("video/") || /\.(mp4|mov|m4v|webm|mkv|avi)$/i.test(file.name);
}

export function ChatMediaImportInput({
  addToTimeline,
  disabled,
  originalInstruction,
  onStart,
  onStatus,
  onComplete,
  onFinish,
}: ChatMediaImportInputProps) {
  return (
    <input
      type="file"
      accept="video/*,audio/*,image/*"
      multiple
      disabled={disabled}
      aria-label="Choose media to import"
      className="mx-3 mb-3 text-xs"
      onChange={async (event) => {
        const files = Array.from(event.currentTarget.files ?? []);
        if (!files.length) return;
        event.currentTarget.value = "";
        onStart();
        let sourceReview: SourceVideoReview | undefined;
        let sourceReviewError: string | undefined;
        let projectBaseline: ChatProjectSnapshot | undefined;
        try {
          if (addToTimeline) {
            const look = window.__hyperframesStudioTools?.find(
              (tool) => tool.name === "studio_look",
            );
            if (!look)
              throw new Error("Project checkpoint is unavailable; media was not imported.");
            const snapshot = (await look.execute({ limit: 200 })) as ChatProjectSnapshot & {
              ok?: boolean;
              reason?: string;
            };
            if (
              snapshot.ok === false ||
              snapshot.clipsTruncated ||
              !Array.isArray(snapshot.clips)
            ) {
              throw new Error(
                snapshot.reason ||
                  "The complete timeline could not be checkpointed; media was not imported.",
              );
            }
            projectBaseline = snapshot;
          }
          onStatus(
            addToTimeline
              ? `Adding ${files.length} file${files.length === 1 ? "" : "s"} to the timeline…`
              : `Uploading ${files.length} file${files.length === 1 ? "" : "s"}…`,
          );
          const uploader = window.__hyperframesImportMedia;
          if (!uploader) {
            await onComplete({
              uploaded: [],
              uploadError: "Media upload is unavailable in this Studio session.",
            });
            return;
          }
          const uploaded = await uploader(files, addToTimeline);
          const video = addToTimeline ? files.find(isVideo) : undefined;
          if (video && originalInstruction.trim()) {
            onStatus("Preparing a full-duration visual survey on the server…");
            try {
              sourceReview = await reviewSelectedVideo(video, originalInstruction);
            } catch (error) {
              sourceReviewError =
                error instanceof Error ? error.message : "Visual source review failed.";
            }
          }
          await onComplete({ uploaded, sourceReview, sourceReviewError, projectBaseline });
        } catch (error) {
          await onComplete({
            uploaded: [],
            sourceReview,
            sourceReviewError,
            uploadError: error instanceof Error ? error.message : "Media upload failed.",
            projectBaseline,
          });
        } finally {
          onFinish();
        }
      }}
    />
  );
}
