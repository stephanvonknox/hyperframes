import type { TranscriptWord } from "./parser";

export type SubtitleFormat = "srt" | "vtt";

function parseTime(value: string): number | null {
  const match = /^(?:(\d{1,2}):)?(\d{2}):(\d{2})[,.](\d{1,3})$/.exec(value.trim());
  if (!match) return null;
  const hours = Number(match[1] ?? 0);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  const millis = Number(match[4].padEnd(3, "0"));
  if (minutes > 59 || seconds > 59) return null;
  return hours * 3600 + minutes * 60 + seconds + millis / 1000;
}

function formatTime(seconds: number, separator: "." | ","): string {
  const ms = Math.max(0, Math.round(seconds * 1000));
  const hours = Math.floor(ms / 3_600_000);
  const minutes = Math.floor((ms % 3_600_000) / 60_000);
  const secs = Math.floor((ms % 60_000) / 1000);
  const millis = ms % 1000;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}${separator}${String(millis).padStart(3, "0")}`;
}

export function parseSubtitleFile(input: string): TranscriptWord[] {
  const normalized = input.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const blocks = normalized.replace(/^WEBVTT[^\n]*\n+/i, "").split(/\n{2,}/);
  const cues: TranscriptWord[] = [];
  for (const block of blocks) {
    const lines = block
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    const timingIndex = lines.findIndex((line) => line.includes("-->"));
    if (timingIndex < 0) continue;
    const [startText, endText] = lines[timingIndex]
      .split("-->")
      .map((value) => value.trim().split(/\s+/)[0]);
    const start = parseTime(startText ?? "");
    const end = parseTime(endText ?? "");
    const text = lines
      .slice(timingIndex + 1)
      .join(" ")
      .replace(/<[^>]*>/g, "")
      .trim();
    if (start === null || end === null || end <= start || !text) continue;
    cues.push({ id: `subtitle-${cues.length}`, text, start, end });
  }
  return cues;
}

export function exportSubtitleFile(
  cues: readonly TranscriptWord[],
  format: SubtitleFormat,
): string {
  const separator = format === "srt" ? "," : ".";
  const body = cues
    .filter(
      (cue) =>
        Number.isFinite(cue.start) &&
        Number.isFinite(cue.end) &&
        cue.end > cue.start &&
        cue.text.trim(),
    )
    .map((cue, index) => {
      const start = formatTime(cue.start, separator);
      const end = formatTime(cue.end, separator);
      const text = cue.text.replace(/\s*\n\s*/g, "\n").trim();
      return format === "srt"
        ? `${index + 1}\n${start} --> ${end}\n${text}`
        : `${start} --> ${end}\n${text}`;
    });
  return `${format === "vtt" ? "WEBVTT\n\n" : ""}${body.join("\n\n")}\n`;
}
