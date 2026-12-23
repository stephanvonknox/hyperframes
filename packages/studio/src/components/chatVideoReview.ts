import { studioApiFetch } from "../utils/studioApiFetch";

export interface TimedClip {
  start: number;
  duration: number;
}

export interface VideoStoryboard {
  image: string;
  duration: number;
  timestamps: number[];
}

export interface SourceVideoReview {
  analysis: string;
  duration: number;
  timestamps: number[];
}

export interface RenderedReviewFrame {
  time: number;
  image: string;
}

export interface ReviewTool {
  name: string;
  execute: (input: object) => Promise<unknown>;
}

const TILE_WIDTH = 240;
const TILE_HEIGHT = 135;
const STORYBOARD_COLUMNS = 4;
const MAX_STORYBOARD_FRAMES = 24;
const MAX_REVIEW_FRAMES = 24;

/** Spread a bounded visual sample across the complete source, including its endpoints. */
export function storyboardTimes(duration: number, requested = MAX_STORYBOARD_FRAMES): number[] {
  if (!Number.isFinite(duration) || duration <= 0) return [];
  const count = Math.max(1, Math.min(MAX_STORYBOARD_FRAMES, Math.floor(requested)));
  if (count === 1) return [0];
  const last = Math.max(0, duration - 0.05);
  return Array.from({ length: count }, (_, index) => (last * index) / (count - 1));
}

/** Pick opening, middle, closing and cut-adjacent frames for a rendered edit review. */
export function renderedReviewTimes(clips: TimedClip[], maxFrames = MAX_REVIEW_FRAMES): number[] {
  const candidates = clips
    .filter((clip) => Number.isFinite(clip.start) && clip.start >= 0)
    .filter((clip) => Number.isFinite(clip.duration) && clip.duration > 0)
    .flatMap((clip) => {
      const end = clip.start + clip.duration;
      return [clip.start + Math.min(0.1, clip.duration / 4), (clip.start + end) / 2, end - 0.1];
    })
    .filter((time) => time >= 0)
    .sort((left, right) => left - right)
    .filter((time, index, all) => index === 0 || time - all[index - 1]! > 0.08);

  if (candidates.length <= maxFrames) return candidates;
  const count = Math.max(1, Math.floor(maxFrames));
  return Array.from({ length: count }, (_, index) => {
    const candidateIndex = Math.round((index * (candidates.length - 1)) / Math.max(1, count - 1));
    return candidates[candidateIndex]!;
  });
}

/** Decode a user-selected video in the browser and produce one labeled contact sheet. */
export async function buildVideoStoryboard(file: File): Promise<VideoStoryboard> {
  const objectUrl = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.preload = "auto";
  video.muted = true;
  video.playsInline = true;
  video.src = objectUrl;
  video.style.position = "fixed";
  video.style.left = "-10000px";
  video.style.width = "1px";
  video.style.height = "1px";
  document.body.append(video);

  try {
    await waitForVideoMetadata(video);
    if (!Number.isFinite(video.duration) || video.duration <= 0) {
      throw new Error("The selected video has no readable duration.");
    }
    const timestamps = storyboardTimes(video.duration);
    const rows = Math.ceil(timestamps.length / STORYBOARD_COLUMNS);
    const canvas = document.createElement("canvas");
    canvas.width = TILE_WIDTH * STORYBOARD_COLUMNS;
    canvas.height = TILE_HEIGHT * rows;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("The browser could not create a video storyboard.");
    context.fillStyle = "#111827";
    context.fillRect(0, 0, canvas.width, canvas.height);

    for (const [index, time] of timestamps.entries()) {
      await seekVideo(video, time);
      const x = (index % STORYBOARD_COLUMNS) * TILE_WIDTH;
      const y = Math.floor(index / STORYBOARD_COLUMNS) * TILE_HEIGHT;
      drawContained(context, video, x, y, TILE_WIDTH, TILE_HEIGHT);
      drawTimeLabel(context, formatTime(time), x, y + TILE_HEIGHT - 20);
    }

    return { image: canvas.toDataURL("image/jpeg", 0.72), duration: video.duration, timestamps };
  } finally {
    video.pause();
    video.removeAttribute("src");
    video.load();
    video.remove();
    URL.revokeObjectURL(objectUrl);
  }
}

export async function reviewSelectedVideo(file: File, request: string): Promise<SourceVideoReview> {
  const response = await studioApiFetch(`/api/chat/source?request=${encodeURIComponent(request)}`, {
    method: "POST",
    headers: { "content-type": file.type || "video/mp4" },
    body: file,
    signal: AbortSignal.timeout(240_000),
  });
  const result = (await response.json()) as {
    analysis?: string;
    error?: string;
    duration?: number;
    timestamps?: number[];
  };
  if (!response.ok || !result.analysis || !result.duration || !result.timestamps) {
    throw new Error(result.error || "The video could not be visually reviewed.");
  }
  return {
    analysis: result.analysis,
    duration: result.duration,
    timestamps: result.timestamps,
  };
}

/** Combine independent rendered PNG captures into one compact image for visual review. */
export async function buildRenderedReviewStoryboard(
  frames: RenderedReviewFrame[],
): Promise<string> {
  const selected = frames.slice(0, MAX_REVIEW_FRAMES);
  if (selected.length === 0) throw new Error("No rendered frames were available to review.");
  const images = await Promise.all(selected.map((frame) => loadImage(frame.image)));
  // A short edit can give the vision model larger text without increasing the
  // maximum number of frames sent for long projects.
  const tileWidth = selected.length <= 12 ? 480 : 320;
  const tileHeight = Math.round((tileWidth * 9) / 16);
  const columns = Math.min(4, images.length);
  const rows = Math.ceil(images.length / columns);
  const canvas = document.createElement("canvas");
  canvas.width = tileWidth * columns;
  canvas.height = tileHeight * rows;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("The browser could not create a rendered review sheet.");
  context.fillStyle = "#111827";
  context.fillRect(0, 0, canvas.width, canvas.height);
  selected.forEach((frame, index) => {
    const x = (index % columns) * tileWidth;
    const y = Math.floor(index / columns) * tileHeight;
    drawContained(context, images[index]!, x, y, tileWidth, tileHeight);
    drawTimeLabel(context, formatTime(frame.time), x, y + tileHeight - 20);
  });
  return canvas.toDataURL("image/jpeg", 0.72);
}

export async function fetchImageAsDataUrl(url: string): Promise<string> {
  const response = await studioApiFetch(url);
  if (!response.ok) throw new Error(`Rendered frame request returned HTTP ${response.status}.`);
  const blob = await response.blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      typeof reader.result === "string"
        ? resolve(reader.result)
        : reject(new Error("A rendered frame could not be encoded for review."));
    reader.onerror = () => reject(new Error("A rendered frame could not be encoded for review."));
    reader.readAsDataURL(blob);
  });
}

export async function independentlyReviewRenderedEdit(
  tools: ReviewTool[],
  projectLook: { clips?: Array<{ start: number; duration: number }>; duration?: number },
  request: string,
): Promise<string> {
  const times = renderedReviewTimes(projectLook.clips ?? []);
  if (times.length === 0) throw new Error("The project has no timeline frames to review.");
  const frameTool = tools.find((tool) => tool.name === "studio_frame");
  if (!frameTool) throw new Error("Studio frame capture is unavailable.");
  const frames: RenderedReviewFrame[] = [];
  for (const time of times) {
    const result = (await frameTool.execute({ time, settleMs: 300 })) as {
      ok?: boolean;
      reason?: string;
      url?: string;
      time?: number;
    };
    if (result.ok !== true || !result.url) {
      throw new Error(
        result.reason || `The rendered frame at ${time.toFixed(2)}s could not be captured.`,
      );
    }
    frames.push({ time: result.time ?? time, image: await fetchImageAsDataUrl(result.url) });
  }
  const image = await buildRenderedReviewStoryboard(frames);
  const response = await studioApiFetch("/api/chat/vision", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      mode: "rendered_review",
      request,
      timestamps: frames.map((frame) => frame.time),
      duration: projectLook.duration,
      image,
    }),
    signal: AbortSignal.timeout(45_000),
  });
  const payload = (await response.json()) as { analysis?: string; error?: string };
  if (!response.ok || !payload.analysis) {
    throw new Error(payload.error || "Independent frame review failed.");
  }
  return payload.analysis;
}

function waitForVideoMetadata(video: HTMLVideoElement): Promise<void> {
  if (video.readyState >= HTMLMediaElement.HAVE_METADATA) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timeout = window.setTimeout(() => finish(new Error("Video metadata timed out.")), 30_000);
    const onLoaded = () => finish();
    const onError = () => finish(new Error("The browser could not decode this video file."));
    const finish = (error?: Error) => {
      window.clearTimeout(timeout);
      video.removeEventListener("loadedmetadata", onLoaded);
      video.removeEventListener("error", onError);
      if (error) reject(error);
      else resolve();
    };
    video.addEventListener("loadedmetadata", onLoaded, { once: true });
    video.addEventListener("error", onError, { once: true });
    video.load();
  });
}

function seekVideo(video: HTMLVideoElement, time: number): Promise<void> {
  if (Math.abs(video.currentTime - time) < 0.01) {
    if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timeout = window.setTimeout(
        () => finish(new Error("Video decoding timed out.")),
        12_000,
      );
      const onLoaded = () => finish();
      const onError = () => finish(new Error("The browser could not decode a video frame."));
      const finish = (error?: Error) => {
        window.clearTimeout(timeout);
        video.removeEventListener("loadeddata", onLoaded);
        video.removeEventListener("error", onError);
        if (error) reject(error);
        else resolve();
      };
      video.addEventListener("loadeddata", onLoaded, { once: true });
      video.addEventListener("error", onError, { once: true });
      video.load();
    });
  }
  return new Promise((resolve, reject) => {
    const timeout = window.setTimeout(
      () => finish(new Error(`Could not decode the frame at ${time.toFixed(2)} seconds.`)),
      12_000,
    );
    const onSeeked = () => finish();
    const onError = () => finish(new Error(`Video decoding failed at ${time.toFixed(2)} seconds.`));
    const finish = (error?: Error) => {
      window.clearTimeout(timeout);
      video.removeEventListener("seeked", onSeeked);
      video.removeEventListener("error", onError);
      if (error) reject(error);
      else resolve();
    };
    video.addEventListener("seeked", onSeeked, { once: true });
    video.addEventListener("error", onError, { once: true });
    video.currentTime = time;
  });
}

function drawContained(
  context: CanvasRenderingContext2D,
  image: CanvasImageSource & { width: number; height: number },
  x: number,
  y: number,
  width: number,
  height: number,
) {
  context.fillStyle = "#0b0f18";
  context.fillRect(x, y, width, height);
  const scale = Math.min(width / image.width, height / image.height);
  const drawWidth = image.width * scale;
  const drawHeight = image.height * scale;
  context.drawImage(
    image,
    x + (width - drawWidth) / 2,
    y + (height - drawHeight) / 2,
    drawWidth,
    drawHeight,
  );
}

function drawTimeLabel(context: CanvasRenderingContext2D, label: string, x: number, y: number) {
  context.font = "12px sans-serif";
  const width = context.measureText(label).width + 10;
  context.fillStyle = "rgba(0,0,0,.78)";
  context.fillRect(x + 4, y, width, 16);
  context.fillStyle = "#fff";
  context.fillText(label, x + 9, y + 12);
}

function loadImage(source: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("A rendered review frame could not be loaded."));
    image.src = source;
  });
}

function formatTime(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const remainder = whole % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`
    : `${minutes}:${String(remainder).padStart(2, "0")}`;
}
