import {
  buildRenderedReviewStoryboard,
  fetchImageAsDataUrl,
  type RenderedReviewFrame,
} from "./chatVideoReview";
import { studioApiFetch } from "../utils/studioApiFetch";
import { auditMotionScene, type SceneClip } from "./motionSceneAudit";

interface ReviewTool {
  name: string;
  execute: (input: object) => Promise<unknown>;
}

interface ReviewClip extends SceneClip {
  kind?: string;
}

export interface MotionReviewSample {
  time: number;
  brightness: number;
  contrast: number;
  change: number | null;
}

export interface MotionReviewReport {
  duration: number;
  samples: MotionReviewSample[];
  largestSampleGap?: number;
  findings: string[];
  briefs: string[];
  semanticAnalysis?: string;
  semanticStatus?: string;
  actionStatus?: string;
  canGenerate: boolean;
  action?: MotionReviewAction;
}

export interface MotionReviewAction {
  clipId: string;
  preset: "fade-up" | "slide-left" | "scale-pop" | "rotate-in";
  duration: number;
}

/** Only an explicit positive model decision may enable a project write. */
export function recommendsAddingMotion(analysis: string): boolean {
  const decisions = [...analysis.matchAll(/^Recommendation:\s*(ADD_MOTION|NO_ADDITION)\s*$/gim)];
  return decisions.length === 1 && decisions[0]?.[1]?.toUpperCase() === "ADD_MOTION";
}

export function parseMotionAction(
  analysis: string,
  clips: ReviewClip[],
  animatedIds: readonly string[] = [],
): MotionReviewAction | null {
  if (!recommendsAddingMotion(analysis)) return null;
  const lines = [...analysis.matchAll(/^Action:\s*(\{[^\r\n]*\})\s*$/gim)];
  if (lines.length !== 1) return null;
  try {
    const action = JSON.parse(lines[0]![1]!) as Partial<MotionReviewAction>;
    if (typeof action.clipId !== "string" || !clips.some((clip) => clip.id === action.clipId))
      return null;
    if (animatedIds.includes(action.clipId)) return null;
    if (!["fade-up", "slide-left", "scale-pop", "rotate-in"].includes(action.preset ?? ""))
      return null;
    if (
      typeof action.duration !== "number" ||
      !Number.isFinite(action.duration) ||
      action.duration < 0.2 ||
      action.duration > 2
    )
      return null;
    return action as MotionReviewAction;
  } catch {
    return null;
  }
}

/** The interval is explicit so a report never claims to have watched unseen frames. */
export function motionReviewTimes(
  duration: number,
  maxSamples = 32,
  clips: ReviewClip[] = [],
): number[] {
  if (!Number.isFinite(duration) || duration <= 0) return [];
  const end = Math.max(0, duration - 0.05);
  const count = Math.max(2, Math.min(maxSamples, Math.ceil(duration / 0.75) + 1));
  const uniform = Array.from({ length: count }, (_, index) => (end * index) / (count - 1));
  const valid = clips.filter(
    (clip) =>
      Number.isFinite(clip.start) &&
      Number.isFinite(clip.duration) &&
      clip.start >= 0 &&
      clip.duration > 0,
  );
  const shortClips = valid.some((clip) => clip.duration < duration * 0.8)
    ? valid.filter((clip) => clip.duration < duration * 0.8)
    : valid;
  const boundaries = shortClips
    .flatMap((clip) => {
      const clipEnd = Math.min(end, clip.start + clip.duration);
      const inset = Math.min(0.05, clip.duration / 4);
      return [clip.start + inset, (clip.start + clipEnd) / 2, clipEnd - inset];
    })
    .filter((time) => time >= 0 && time <= end);
  const selected: number[] = [0, end];
  for (const time of [...boundaries, ...uniform]) {
    if (selected.some((item) => Math.abs(item - time) < 0.04)) continue;
    if (selected.length >= maxSamples) break;
    selected.push(time);
  }
  return selected.sort((left, right) => left - right);
}

export function largestMotionSampleGap(times: readonly number[]): number {
  let largest = 0;
  for (let index = 1; index < times.length; index += 1)
    largest = Math.max(largest, times[index]! - times[index - 1]!);
  return largest;
}

export function analyzeMotionSamples(
  duration: number,
  samples: MotionReviewSample[],
  clips: ReviewClip[],
): MotionReviewReport {
  const findings: string[] = [];
  const briefs: string[] = [];
  const captionOnly =
    clips.length > 0 && clips.every((clip) => /subtitle|caption/i.test(clip.label ?? ""));
  for (const sample of samples) {
    if (sample.brightness < 0.025 && sample.contrast < 0.025) {
      findings.push(
        `${sample.time.toFixed(1)}s: sampled frame is almost black. Check for an unintended gap or a deliberate fade.`,
      );
    }
  }
  let staticStart = 0;
  for (let index = 1; index <= samples.length; index += 1) {
    const still = index < samples.length && (samples[index]!.change ?? 1) < 0.003;
    if (still) continue;
    const first = samples[staticStart];
    const last = samples[index - 1];
    if (first && last && last.time - first.time >= 3 && !captionOnly) {
      const midpoint = (first.time + last.time) / 2;
      findings.push(
        `${first.time.toFixed(1)}-${last.time.toFixed(1)}s: sampled image changes very little. Review at playback speed before adding motion.`,
      );
      const clip = clips.find(
        (item) => midpoint >= item.start && midpoint < item.start + item.duration,
      );
      const subject = clip?.label ? `“${clip.label}”` : "the main subject";
      briefs.push(
        `${first.time.toFixed(1)}-${last.time.toFixed(1)}s: consider one restrained ${subject} callout or emphasis animation. Make its content match the spoken or visible point, keep it readable, and end it before the next scene.`,
      );
    }
    staticStart = index;
  }
  for (const clip of captionOnly ? [] : clips) {
    if (clip.start <= 0 || clip.start >= duration) continue;
    if (briefs.length >= 5) break;
    briefs.push(
      `${clip.start.toFixed(1)}s: review the start of ${clip.label ? `“${clip.label}”` : "this clip"} for a relevant title, label, or transition. Use the actual content as the graphic brief.`,
    );
  }
  if (captionOnly) {
    findings.push(
      "This timeline contains subtitle elements only. Caption changes are visible; a separate graphic could obscure them.",
    );
    briefs.push(
      "If the narration supports it, consider a subtle caption entrance or exit. Verify its timing against the audio before applying it. No additional callout is justified by the sampled frames alone.",
    );
  }
  if (findings.length === 0)
    findings.push(
      "No blank or long static sampled ranges were detected. Review the full playback for rhythm, meaning, and readability.",
    );
  if (briefs.length === 0)
    briefs.push(
      "Choose one moment where a graphic would clarify a specific idea. Confirm the message before generating it.",
    );
  return { duration, samples, findings, briefs, canGenerate: !captionOnly };
}

async function framePixels(dataUrl: string): Promise<Uint8ClampedArray> {
  const image = new Image();
  image.src = dataUrl;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = 32;
  canvas.height = 18;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Canvas analysis is unavailable.");
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return context.getImageData(0, 0, canvas.width, canvas.height).data;
}

export function frameMetrics(pixels: Uint8ClampedArray, previous?: Uint8ClampedArray) {
  let sum = 0;
  let squared = 0;
  let change = 0;
  const count = pixels.length / 4;
  for (let index = 0; index < pixels.length; index += 4) {
    const value =
      (pixels[index]! * 0.2126 + pixels[index + 1]! * 0.7152 + pixels[index + 2]! * 0.0722) / 255;
    sum += value;
    squared += value * value;
    if (previous) {
      change +=
        (Math.abs(pixels[index]! - previous[index]!) +
          Math.abs(pixels[index + 1]! - previous[index + 1]!) +
          Math.abs(pixels[index + 2]! - previous[index + 2]!)) /
        (3 * 255);
    }
  }
  const brightness = sum / count;
  return {
    brightness,
    contrast: Math.sqrt(Math.max(0, squared / count - brightness * brightness)),
    change: previous ? change / count : null,
  };
}

async function authoredClipTexts(
  projectId: string | undefined,
  compositionPath: string | null | undefined,
  clips: ReviewClip[],
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  if (!projectId || clips.length === 0) return result;
  try {
    const path = compositionPath || "index.html";
    const response = await studioApiFetch(
      `/api/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(path)}`,
    );
    if (!response.ok) return result;
    const payload = (await response.json()) as { content?: string };
    if (typeof payload.content !== "string") return result;
    const document = new DOMParser().parseFromString(payload.content, "text/html");
    for (const clip of clips) {
      if (!clip.id) continue;
      const text = document.getElementById(clip.id)?.textContent?.replace(/\s+/g, " ").trim();
      if (text) result.set(clip.id, text.slice(0, 180));
    }
  } catch {
    // The visual review can still run when authored text is unavailable.
  }
  return result;
}

export async function reviewProjectMotion(
  tools: ReviewTool[],
  onProgress?: (done: number, total: number) => void,
): Promise<MotionReviewReport> {
  const lookTool = tools.find((tool) => tool.name === "studio_look");
  const frameTool = tools.find((tool) => tool.name === "studio_frame");
  if (!lookTool || !frameTool)
    throw new Error("Project inspection or frame capture is unavailable.");
  const look = (await lookTool.execute({ limit: 200 })) as {
    ok?: boolean;
    projectId?: string;
    compositionPath?: string | null;
    duration?: number;
    clips?: ReviewClip[];
    reason?: string;
  };
  if (look.ok === false) throw new Error(look.reason || "Project inspection failed.");
  const duration = look.duration ?? 0;
  const clips = look.clips ?? [];
  const timedContentClips = clips.some((clip) => clip.duration < duration * 0.8)
    ? clips.filter((clip) => clip.duration < duration * 0.8)
    : clips;
  const clipTexts = await authoredClipTexts(
    look.projectId,
    look.compositionPath,
    timedContentClips,
  );
  const times = motionReviewTimes(duration, 32, clips);
  if (!times.length) throw new Error("The active project has no video duration to review.");
  const samples: MotionReviewSample[] = [];
  const frames: RenderedReviewFrame[] = [];
  let previous: Uint8ClampedArray | undefined;
  for (const [index, time] of times.entries()) {
    // The first capture lets any preceding file write settle; later captures
    // read the same saved composition and need no repeated watcher delay.
    const frame = (await frameTool.execute({
      time,
      preservePlayhead: true,
      settleMs: index === 0 ? 200 : 0,
    })) as {
      ok?: boolean;
      url?: string;
      reason?: string;
    };
    if (frame.ok !== true || !frame.url)
      throw new Error(frame.reason || `Frame capture failed at ${time.toFixed(1)}s.`);
    const image = await fetchImageAsDataUrl(frame.url);
    const pixels = await framePixels(image);
    frames.push({ time, image });
    samples.push({ time, ...frameMetrics(pixels, previous) });
    previous = pixels;
    onProgress?.(index + 1, times.length);
  }
  const report = analyzeMotionSamples(duration, samples, clips);
  report.largestSampleGap = largestMotionSampleGap(times);
  if (report.largestSampleGap > 1) {
    report.canGenerate = false;
    report.semanticStatus = `Automatic recommendations skipped: sampled frames have a gap of up to ${report.largestSampleGap.toFixed(1)}s. Review this longer video in smaller ranges.`;
    report.actionStatus =
      "Edit disabled: visual coverage is too sparse for an automatic motion change.";
    return report;
  }
  if (!report.canGenerate) {
    report.semanticStatus =
      "Skipped for this caption-only timeline; extra graphic proposals would compete with the text.";
    return report;
  }
  const sceneAudit = await auditMotionScene(tools, clips, duration).catch(() => ({
    complete: false,
    animatedIds: [] as string[],
    overlaps: [],
  }));
  if (sceneAudit.animatedIds.length > 0)
    report.findings.push(
      `Existing motion found on: ${sceneAudit.animatedIds.join(", ")}. Do not add a duplicate entrance.`,
    );
  for (const overlap of sceneAudit.overlaps) {
    report.findings.push(
      `${overlap.time.toFixed(1)}s: ${overlap.first} and ${overlap.second} text boxes overlap by ${Math.round(overlap.fraction * 100)}% of the smaller box. Fix layout before adding motion.`,
    );
  }
  if (!sceneAudit.complete)
    report.actionStatus = "Edit disabled: rendered layout could not be inspected reliably.";
  else if (sceneAudit.overlaps.length > 0)
    report.actionStatus = "Edit disabled: text collision needs a layout change before motion.";
  if (!sceneAudit.complete || sceneAudit.overlaps.length > 0) {
    report.canGenerate = false;
    if (sceneAudit.overlaps.length > 0) {
      report.briefs.length = 0;
      report.briefs.push(
        "Correct the measured text collision before considering another motion graphic.",
      );
    }
    report.semanticStatus =
      sceneAudit.overlaps.length > 0
        ? "Skipped: measured text collisions must be fixed before graphic recommendations. The object IDs and times above come from rendered geometry."
        : "Skipped: rendered layout inspection is incomplete.";
    return report;
  }
  try {
    const visionFrames =
      frames.length <= 24
        ? frames
        : Array.from(
            { length: 24 },
            (_, index) => frames[Math.round((index * (frames.length - 1)) / 23)]!,
          );
    const image = await buildRenderedReviewStoryboard(visionFrames);
    const response = await studioApiFetch("/api/chat/vision", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        mode: "motion_review",
        request: [
          "Review motion graphics opportunities across this project. Ground visual findings in visible frames and timestamps. Do not invent audio or events between frames.",
          'End your review with exactly one decision line: Recommendation: ADD_MOTION only if a specific, visible, content-supported motion change improves comprehension; otherwise Recommendation: NO_ADDITION. Do not recommend a new graphic when existing text already communicates the point. For ADD_MOTION, append exactly one final line: Action: {"clipId":"exact supplied id","preset":"fade-up","duration":0.6}. Choose one existing timed text clip and one of fade-up, slide-left, scale-pop, rotate-in. For NO_ADDITION, omit Action.',
          `Exact timed content clip count: ${timedContentClips.length}. Use these saved clip boundaries for counts and timing; do not infer them from sparse frames.`,
          `Timed clip ids available for Action: ${timedContentClips
            .filter((clip) => clip.id)
            .map((clip) => clip.id)
            .join(", ")}.`,
          `Saved animations already present on clip ids: ${sceneAudit.animatedIds.join(", ") || "none"}. Do not recommend a duplicate entrance on an animated clip.`,
          `Measured text overlaps at representative times: ${sceneAudit.overlaps.map((item) => `${item.time.toFixed(1)}s ${item.first}/${item.second} (${Math.round(item.fraction * 100)}%)`).join(", ") || "none"}. State only the observed timestamps; do not claim an overlap persists at other times unless sampled frames show it. Recommend NO_ADDITION while any sampled moment has unreadable text, and explain whether the layout or animation path needs correction.`,
          ...timedContentClips
            .slice(0, 60)
            .map(
              (clip) =>
                `${clip.label || "Clip"}: ${clip.start.toFixed(2)}-${(clip.start + clip.duration).toFixed(2)}s${clip.id && clipTexts.has(clip.id) ? `; exact authored text: ${JSON.stringify(clipTexts.get(clip.id))}` : ""}`,
            ),
          report.canGenerate
            ? "Propose graphics only where they clarify visible content."
            : "This is a caption-only test. Do not propose decorative graphics, background texture, or a progress indicator.",
        ].join("\n"),
        timestamps: visionFrames.map((frame) => frame.time),
        duration,
        image,
      }),
      signal: AbortSignal.timeout(90_000),
    });
    const result = (await response.json()) as { analysis?: string; error?: string };
    if (response.ok && result.analysis) {
      report.semanticAnalysis = result.analysis;
      report.action =
        parseMotionAction(result.analysis, timedContentClips, sceneAudit.animatedIds) ?? undefined;
      if (report.action) {
        const clip = timedContentClips.find((item) => item.id === report.action?.clipId)!;
        const detailedAudit = await auditMotionScene(tools, clips, duration, {
          start: clip.start,
          end: clip.start + report.action.duration + 0.1,
        });
        if (!detailedAudit.complete || detailedAudit.overlaps.length > 0) {
          for (const overlap of detailedAudit.overlaps) {
            report.findings.push(
              `${overlap.time.toFixed(2)}s: ${overlap.first} and ${overlap.second} overlap by ${Math.round(overlap.fraction * 100)}% of the smaller box.`,
            );
          }
          report.action = undefined;
          report.actionStatus = detailedAudit.complete
            ? "Edit disabled: the proposed motion interval contains a rendered text collision."
            : `Edit disabled: only ${detailedAudit.inspectedTimes} of ${detailedAudit.expectedTimes} proposed frame times could be inspected.`;
          if (detailedAudit.overlaps.length > 0) {
            report.semanticAnalysis = undefined;
            report.semanticStatus =
              "A measured collision overrides the model's recommendation. The object IDs and times above come from rendered geometry.";
          }
        }
      }
      report.canGenerate = !!report.action;
      if (recommendsAddingMotion(result.analysis) && !report.action && !report.actionStatus)
        report.actionStatus =
          "Edit disabled: the proposed clip already moves or the action was not valid for this project.";
    } else {
      report.canGenerate = false;
      report.semanticStatus = result.error || `Visual review returned HTTP ${response.status}.`;
    }
  } catch (error) {
    report.canGenerate = false;
    report.semanticStatus = error instanceof Error ? error.message : "Visual review unavailable.";
  }
  return report;
}

export function formatMotionReview(report: MotionReviewReport): string {
  const visualAnalysis = report.semanticAnalysis
    ?.replace(/\*\*/g, "")
    .replace(/^\s*\*\s+/gm, "• ")
    .replace(/\n{3,}/g, "\n\n");
  return [
    `Motion review: ${report.duration.toFixed(1)}s, ${report.samples.length} sampled frames across the timeline${report.largestSampleGap === undefined ? "" : `, largest gap ${report.largestSampleGap.toFixed(2)}s`}. Frames between samples and audio were not analyzed.`,
    "Observed findings:",
    ...report.findings.map((item) => `• ${item}`),
    "Graphic briefs to consider:",
    ...report.briefs.map((item) => `• ${item}`),
    visualAnalysis
      ? `Video-aware review of sampled frames:\n${visualAnalysis}`
      : `Video-aware review: ${report.semanticStatus || "not available"}`,
    ...(report.actionStatus ? [report.actionStatus] : []),
  ].join("\n");
}
