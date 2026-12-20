import { describe, expect, it } from "vitest";
import { chatMediaImportIntent } from "./chatMediaImport";

describe("chatMediaImportIntent", () => {
  it.each([
    ["Import a GIF meme", true, false],
    ["Upload the reaction GIF and add it to the timeline", true, true],
    ["Add this meme at 00:04 as an overlay", true, true],
    ["Use these reaction images in the edit", true, true],
    ["Make a professional highlight from this raw footage", true, true],
    ["Create a 30-second edit from the source video", true, true],
    ["Add this GIF to project assets only", true, false],
    ["Trim the existing video clip", false, false],
    ["Show me the current timeline", false, false],
  ])("routes %j", (text, needsFileSelection, addToTimeline) => {
    expect(chatMediaImportIntent(text)).toEqual({ needsFileSelection, addToTimeline });
  });
});
