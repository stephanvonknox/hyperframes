export interface ChatTimelineClip {
  id?: string;
  start?: number;
  duration?: number;
  trackIndex?: number;
  src?: string | null;
  sourceFile?: string | null;
  handle?: string | null;
}

export interface ChatProjectSnapshot {
  projectId?: string | null;
  compositionPath?: string | null;
  clipsTruncated?: boolean;
  duration?: number;
  clips?: ChatTimelineClip[];
}

export interface ChatTransactionTool {
  name: string;
  execute: (input: object) => Promise<unknown>;
}

declare global {
  interface Window {
    __hyperframesStudioTools?: ChatTransactionTool[];
  }
}

function timelineSignature(snapshot: ChatProjectSnapshot): string | null {
  if (snapshot.clipsTruncated || !Array.isArray(snapshot.clips)) return null;
  return JSON.stringify(
    snapshot.clips
      .map((clip) => [
        clip.id ?? null,
        clip.start ?? null,
        clip.duration ?? null,
        clip.trackIndex ?? null,
        clip.src ?? null,
        clip.sourceFile ?? null,
      ])
      .sort((left, right) => String(left[0]).localeCompare(String(right[0]))),
  );
}

export function changedTimelineClips(
  checkpoint: ChatProjectSnapshot | undefined,
  current: ChatProjectSnapshot,
): ChatTimelineClip[] {
  if (!checkpoint?.clips || checkpoint.clipsTruncated || current.clipsTruncated) {
    return current.clips ?? [];
  }
  const before = new Map(
    checkpoint.clips.map((clip) => [clip.id, JSON.stringify(clipSignature(clip))]),
  );
  return (current.clips ?? []).filter(
    (clip) => !clip.id || before.get(clip.id) !== JSON.stringify(clipSignature(clip)),
  );
}

function clipSignature(clip: ChatTimelineClip) {
  return [
    clip.start ?? null,
    clip.duration ?? null,
    clip.trackIndex ?? null,
    clip.src ?? null,
    clip.sourceFile ?? null,
  ];
}

export function timelineMatchesSnapshot(
  current: ChatProjectSnapshot,
  expected: ChatProjectSnapshot,
): boolean {
  if (
    current.projectId !== expected.projectId ||
    current.compositionPath !== expected.compositionPath
  )
    return false;
  const currentSignature = timelineSignature(current);
  const expectedSignature = timelineSignature(expected);
  return currentSignature !== null && currentSignature === expectedSignature;
}

/** Restore edits in reverse order, then remove timeline clips imported after the checkpoint. */
export async function rollbackChatProject(
  tools: ChatTransactionTool[],
  checkpoint: ChatProjectSnapshot,
  completedWrites: string[] = [],
): Promise<{ restored: boolean; message: string }> {
  if (checkpoint.clipsTruncated || !Array.isArray(checkpoint.clips)) {
    return { restored: false, message: "The saved timeline snapshot was incomplete." };
  }
  const look = tools.find((tool) => tool.name === "studio_look");
  if (!look) return { restored: false, message: "Project readback is unavailable." };
  const inverseFor = (action: string) =>
    action === "studio_undo"
      ? "studio_redo"
      : action === "studio_redo"
        ? "studio_undo"
        : "studio_undo";

  const read = async (): Promise<ChatProjectSnapshot> =>
    (await look.execute({ limit: 200 })) as ChatProjectSnapshot;
  let current = await read();
  if (timelineMatchesSnapshot(current, checkpoint)) {
    return { restored: true, message: "The pre-edit timeline is already restored." };
  }

  for (const action of [...completedWrites].reverse()) {
    const inverse = tools.find((tool) => tool.name === inverseFor(action));
    if (!inverse) return { restored: false, message: "The undo action is unavailable." };
    const result = (await inverse.execute({})) as { ok?: boolean; reason?: string };
    if (result?.ok === false) {
      return { restored: false, message: result.reason || "An edit could not be undone." };
    }
    current = await read();
    if (
      current.projectId !== checkpoint.projectId ||
      current.compositionPath !== checkpoint.compositionPath
    ) {
      return { restored: false, message: "The active project changed during recovery." };
    }
  }

  const originalIds = new Set(checkpoint.clips.map((clip) => clip.id).filter(Boolean));
  for (let attempt = 0; attempt < 32; attempt += 1) {
    if (timelineMatchesSnapshot(current, checkpoint)) {
      return { restored: true, message: "The pre-edit timeline was restored and verified." };
    }
    const extras = (current.clips ?? []).filter((clip) => clip.id && !originalIds.has(clip.id));
    const extra = extras.at(-1);
    if (!extra || typeof extra.handle !== "string") {
      return { restored: false, message: "The original timeline did not match after undo." };
    }
    const remove = tools.find((tool) => tool.name === "studio_delete_clip");
    if (!remove) return { restored: false, message: "Timeline cleanup is unavailable." };
    const result = (await remove.execute({ handle: extra.handle })) as {
      ok?: boolean;
      reason?: string;
    };
    if (result?.ok === false) {
      return {
        restored: false,
        message: result.reason || "An imported clip could not be removed.",
      };
    }
    current = await read();
  }
  return {
    restored: false,
    message: "Recovery stopped before the timeline matched its checkpoint.",
  };
}
