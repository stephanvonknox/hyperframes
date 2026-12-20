import { describe, expect, it } from "vitest";
import {
  rollbackChatProject,
  timelineMatchesSnapshot,
  type ChatProjectSnapshot,
  type ChatTransactionTool,
} from "./chatEditTransaction";

const baseline: ChatProjectSnapshot = {
  projectId: "project-a",
  compositionPath: "index.html",
  clips: [{ id: "original", start: 0, duration: 12, trackIndex: 0, src: "original.mp4" }],
};

describe("chat edit transaction recovery", () => {
  it("undoes completed edits and removes the newly imported timeline clip", async () => {
    let current: ChatProjectSnapshot = {
      ...baseline,
      clips: [
        { id: "original", start: 12, duration: 12, trackIndex: 0, src: "original.mp4" },
        {
          id: "source",
          handle: "opaque-source-handle",
          start: 24,
          duration: 600,
          trackIndex: 0,
          src: "source.mp4",
        },
      ],
    };
    const tools: ChatTransactionTool[] = [
      { name: "studio_look", execute: async () => current },
      {
        name: "studio_undo",
        execute: async () => {
          current = {
            ...baseline,
            clips: [
              ...baseline.clips!,
              {
                id: "source",
                handle: "opaque-source-handle",
                start: 12,
                duration: 600,
                trackIndex: 0,
                src: "source.mp4",
              },
            ],
          };
          return { ok: true };
        },
      },
      {
        name: "studio_delete_clip",
        execute: async ({ handle }) => {
          current = {
            ...current,
            clips: current.clips?.filter((clip) => clip.handle !== handle && clip.id !== "source"),
          };
          return { ok: true };
        },
      },
    ];

    const result = await rollbackChatProject(tools, baseline, ["studio_delete_clip"]);

    expect(result.restored).toBe(true);
    expect(timelineMatchesSnapshot(current, baseline)).toBe(true);
  });

  it("refuses an incomplete checkpoint instead of guessing at what to undo", async () => {
    const result = await rollbackChatProject([], { ...baseline, clipsTruncated: true });
    expect(result.restored).toBe(false);
    expect(result.message).toContain("incomplete");
  });
});
