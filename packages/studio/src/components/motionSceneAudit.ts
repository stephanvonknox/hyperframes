interface SceneTool {
  name: string;
  execute: (input: object) => Promise<unknown>;
}

export interface SceneClip {
  id?: string;
  handle?: string | null;
  start: number;
  duration: number;
  label?: string;
}

export interface TextBox {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TextOverlap {
  time: number;
  first: string;
  second: string;
  fraction: number;
}

export interface MotionSceneAudit {
  complete: boolean;
  animatedIds: string[];
  overlaps: TextOverlap[];
  inspectedTimes: number;
  expectedTimes: number;
}

export interface MotionAuditRange {
  start: number;
  end: number;
  fps?: number;
  maxFrames?: number;
}

interface SceneLook {
  sceneStatus?: string;
  clips?: SceneClip[];
  clipsTruncated?: boolean;
}

export function textOverlapFraction(first: TextBox, second: TextBox): number {
  const width = Math.max(
    0,
    Math.min(first.x + first.width, second.x + second.width) - Math.max(first.x, second.x),
  );
  const height = Math.max(
    0,
    Math.min(first.y + first.height, second.y + second.height) - Math.max(first.y, second.y),
  );
  const smaller = Math.min(first.width * first.height, second.width * second.height);
  return smaller > 0 ? (width * height) / smaller : 0;
}

function auditTimes(clips: SceneClip[], duration: number): number[] {
  const candidates = clips
    .filter((clip) => clip.id && clip.handle && clip.duration > 0 && clip.start < duration)
    .flatMap((clip) =>
      [0.1, Math.min(0.4, clip.duration / 3), Math.min(1, clip.duration / 2)].map((offset) =>
        Math.min(duration - 0.05, clip.start + offset),
      ),
    );
  const unique = [...new Set(candidates.map((time) => Math.round(time * 10) / 10))].sort(
    (a, b) => a - b,
  );
  if (unique.length <= 8) return unique;
  return Array.from(
    { length: 8 },
    (_, index) => unique[Math.round((index * (unique.length - 1)) / 7)]!,
  );
}

/** Check each frame in a short edit interval; never silently thin an oversized range. */
export function motionAuditFrameTimes(
  range: MotionAuditRange,
  duration: number,
): { times: number[]; complete: boolean; expected: number } {
  const fps = range.fps ?? 60;
  const maxFrames = range.maxFrames ?? 240;
  if (!Number.isFinite(fps) || fps <= 0 || !Number.isFinite(duration) || duration <= 0)
    return { times: [], complete: false, expected: 0 };
  const start = Math.max(0, range.start);
  const end = Math.min(duration, range.end);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start)
    return { times: [], complete: false, expected: 0 };
  const firstFrame = Math.floor(start * fps);
  const lastFrame = Math.ceil(end * fps) - 1;
  const expected = Math.max(0, lastFrame - firstFrame + 1);
  if (expected > maxFrames) return { times: [], complete: false, expected };
  return {
    times: Array.from({ length: expected }, (_, index) =>
      Math.min(duration - 1e-6, (firstFrame + index + 0.5) / fps),
    ),
    complete: expected > 0,
    expected,
  };
}

/** Read saved animation metadata and rendered text geometry at representative clip times. */
export async function auditMotionScene(
  tools: SceneTool[],
  clips: SceneClip[],
  duration: number,
  range?: MotionAuditRange,
): Promise<MotionSceneAudit> {
  const seek = tools.find((tool) => tool.name === "studio_seek");
  const look = tools.find((tool) => tool.name === "studio_look");
  const inspect = tools.find((tool) => tool.name === "studio_inspect");
  if (!seek || !look || !inspect)
    return { complete: false, animatedIds: [], overlaps: [], inspectedTimes: 0, expectedTimes: 0 };
  const schedule = range ? motionAuditFrameTimes(range, duration) : null;
  const times = schedule ? schedule.times : auditTimes(clips, duration);
  if (schedule && !schedule.complete)
    return {
      complete: false,
      animatedIds: [],
      overlaps: [],
      inspectedTimes: 0,
      expectedTimes: schedule.expected,
    };
  const initial = (await look.execute({ limit: 200 })) as { playhead?: number };
  const animated = new Set<string>();
  const overlaps = new Map<string, TextOverlap>();
  let complete = true;
  let inspected = false;
  let inspectedTimes = 0;
  try {
    for (const time of times) {
      const moved = (await seek.execute({ time })) as { ok?: boolean };
      if (moved.ok === false) {
        complete = false;
        continue;
      }
      let scene: SceneLook | null = null;
      for (let attempt = 0; attempt < 5; attempt += 1) {
        scene = (await look.execute({ limit: 200 })) as SceneLook;
        if (scene?.sceneStatus === "ready") break;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      if (scene?.sceneStatus !== "ready") {
        complete = false;
        continue;
      }
      let timeComplete = !scene.clipsTruncated;
      const boxes: TextBox[] = [];
      const activeClips = (scene.clips ?? clips).filter(
        (item) => item.id && item.handle && time >= item.start && time < item.start + item.duration,
      );
      if (activeClips.length > 24) timeComplete = false;
      for (const clip of activeClips.slice(0, 24)) {
        let result = (await inspect.execute({ handle: clip.handle })) as {
          ok?: boolean;
          text?: string | null;
          box?: { x: number; y: number; width: number; height: number };
          styles?: Record<string, string>;
          animations?: unknown[];
        };
        for (let attempt = 0; result.ok !== true && attempt < 2; attempt += 1) {
          await new Promise((resolve) => setTimeout(resolve, 100));
          result = (await inspect.execute({ handle: clip.handle })) as typeof result;
        }
        if (result.ok !== true) {
          timeComplete = false;
          continue;
        }
        inspected = true;
        if (Array.isArray(result.animations) && result.animations.length > 0)
          animated.add(clip.id!);
        const box = result.box;
        const opacity = Number(result.styles?.opacity ?? "1");
        if (
          !result.text?.trim() ||
          !box ||
          box.width <= 0 ||
          box.height <= 0 ||
          result.styles?.display === "none" ||
          result.styles?.visibility === "hidden" ||
          opacity < 0.05
        )
          continue;
        boxes.push({ id: clip.id!, ...box });
      }
      if (timeComplete) inspectedTimes += 1;
      else complete = false;
      for (let first = 0; first < boxes.length; first += 1) {
        for (let second = first + 1; second < boxes.length; second += 1) {
          const fraction = textOverlapFraction(boxes[first]!, boxes[second]!);
          if (fraction < 0.12) continue;
          const ids = [boxes[first]!.id, boxes[second]!.id].sort();
          const key = ids.join("|");
          if (!overlaps.has(key) || overlaps.get(key)!.fraction < fraction)
            overlaps.set(key, { time, first: ids[0]!, second: ids[1]!, fraction });
        }
      }
    }
  } finally {
    if (typeof initial.playhead === "number") await seek.execute({ time: initial.playhead });
  }
  return {
    complete: complete && inspected && inspectedTimes === times.length,
    animatedIds: [...animated],
    overlaps: [...overlaps.values()],
    inspectedTimes,
    expectedTimes: times.length,
  };
}
