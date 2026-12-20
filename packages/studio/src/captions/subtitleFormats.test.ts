import { describe, expect, it } from "vitest";
import { exportSubtitleFile, parseSubtitleFile } from "./subtitleFormats";

describe("subtitle formats", () => {
  it("round trips SRT cues with milliseconds and multiline captions", () => {
    const source =
      "1\n00:00:01,250 --> 00:00:02,500\nHello\nworld!\n\n2\n00:01:00,000 --> 00:01:01,200\nNext cue";
    const cues = parseSubtitleFile(source);
    expect(cues).toEqual([
      { id: "subtitle-0", text: "Hello world!", start: 1.25, end: 2.5 },
      { id: "subtitle-1", text: "Next cue", start: 60, end: 61.2 },
    ]);
    expect(parseSubtitleFile(exportSubtitleFile(cues, "srt"))).toEqual(cues);
  });

  it("reads WebVTT settings and ignores malformed or empty cues", () => {
    const source =
      "WEBVTT\n\nintro\n00:00:00.000 --> 00:00:01.400 align:start\n<v Alex>Hi!</v>\n\n00:00:02.000 --> 00:00:01.000\nInvalid";
    expect(parseSubtitleFile(source)).toEqual([
      { id: "subtitle-0", text: "Hi!", start: 0, end: 1.4 },
    ]);
  });

  it("emits valid WebVTT cue timestamps", () => {
    expect(exportSubtitleFile([{ text: "Hallo", start: 0.125, end: 1.75 }], "vtt")).toBe(
      "WEBVTT\n\n00:00:00.125 --> 00:00:01.750\nHallo\n",
    );
  });
});
