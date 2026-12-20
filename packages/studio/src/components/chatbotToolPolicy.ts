export interface LookClipHandle {
  id?: unknown;
  handle?: unknown;
  start?: unknown;
  duration?: unknown;
  src?: unknown;
  sourceFile?: unknown;
}

export function currentClipHandle(handle: string, clips: LookClipHandle[]): string | null {
  const matches = clips.filter(
    (clip) =>
      typeof clip.handle === "string" &&
      (clip.id === handle || clip.handle === handle || clip.handle.endsWith(`:${handle}`)),
  );
  const uniqueHandles = [...new Set(matches.map((clip) => clip.handle as string))];
  return uniqueHandles.length === 1 ? uniqueHandles[0]! : null;
}

export function currentSplitHandle(
  handle: string,
  time: number,
  clips: LookClipHandle[],
): string | null {
  const addressed = clips.filter(
    (clip) =>
      typeof clip.handle === "string" &&
      (clip.id === handle || clip.handle === handle || clip.handle.endsWith(`:${handle}`)),
  );
  if (addressed.length === 1) {
    const target = addressed[0]!;
    const start = typeof target.start === "number" ? target.start : Number.NaN;
    const duration = typeof target.duration === "number" ? target.duration : Number.NaN;
    if (time > start && time < start + duration) return target.handle as string;
    const source = target.sourceFile ?? target.src;
    if (typeof source !== "string") return null;
    const containing = clips.filter(
      (clip) =>
        (clip.sourceFile ?? clip.src) === source &&
        typeof clip.handle === "string" &&
        typeof clip.start === "number" &&
        typeof clip.duration === "number" &&
        time > clip.start &&
        time < clip.start + clip.duration,
    );
    const matches = [...new Set(containing.map((clip) => clip.handle as string))];
    return matches.length === 1 ? matches[0]! : null;
  }
  return currentClipHandle(handle, clips);
}

export const TIMELINE_WRITE_TOOLS = new Set([
  "studio_trim_clip",
  "studio_split_clip",
  "studio_move_clip",
  "studio_delete_clip",
  "studio_undo",
  "studio_redo",
]);

export const WRITE_TOOLS = new Set([
  ...TIMELINE_WRITE_TOOLS,
  "studio_set_text",
  "studio_set_style",
  "studio_transform",
  "studio_add_animation",
  "studio_update_animation",
  "studio_add_keyframe",
  "studio_delete_animation",
]);

export function parseToolArguments(raw: string): object {
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("Tool arguments must be a JSON object.");
  }
  return parsed;
}

interface NamedTool {
  name: string;
}

export function toolsForInstruction<T extends NamedTool>(text: string, tools: T[]): T[] {
  const names = new Set<string>();
  const include = (...items: string[]) => items.forEach((item) => names.add(`studio_${item}`));
  include("look");
  if (/\b(animation|animate|keyframe|motion|ease|transition)\w*\b/i.test(text)) {
    include(
      "inspect",
      "select",
      "add_animation",
      "update_animation",
      "add_keyframe",
      "delete_animation",
    );
  }
  if (/\b(text|title|heading|caption|wording|copy|subtitle)\b/i.test(text)) {
    include("inspect", "select", "set_text");
  }
  if (
    /\b(style|color|colour|font|background|opacity|border|shadow|brightness|saturation|filter|tint)\b/i.test(
      text,
    )
  ) {
    include("inspect", "select", "set_style");
  }
  if (/\b(move|resize|rotate|scale|position|transform|crop)\b/i.test(text)) {
    include("inspect", "select", "transform");
  }
  if (/\b(trim|shorten|extend)\b/i.test(text)) include("trim_clip");
  if (/\b(split|cut)\b/i.test(text)) include("split_clip");
  if (/\b(footage|highlight|storyboard|teaser|montage|edit|create|make)\b/i.test(text)) {
    include("inspect", "split_clip", "trim_clip", "move_clip", "frame");
  }
  if (/\b(highlight|storyboard|teaser|montage|trailer|reel|shorts)\b/i.test(text)) {
    include("delete_clip");
  }
  if (/\b(move|reposition)\b.*\b(clip|video|audio|timeline)\b/i.test(text)) include("move_clip");
  if (/\b(delete|remove)\b.*\b(clip|video|audio|timeline)\b/i.test(text)) include("delete_clip");
  if (/\b(undo|redo)\b/i.test(text)) include("undo", "redo");
  if (/\b(playhead|seek|jump to|go to)\b/i.test(text)) include("seek");
  if (/\b(frame|screenshot|preview image)\b/i.test(text)) include("frame");
  if (/\b(gif|memes?|reactions?)\b/i.test(text)) {
    include("inspect", "select", "transform", "trim_clip", "move_clip", "frame");
  }
  return names.size > 1 ? tools.filter((tool) => names.has(tool.name)) : tools;
}
