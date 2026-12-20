import { describe, expect, it } from "vitest";
import { renderedReviewTimes, storyboardTimes } from "./chatVideoReview";

describe("storyboardTimes", () => {
  it("samples the first and last useful frame across the source", () => {
    expect(storyboardTimes(120, 4)).toEqual([0, 39.983333333333334, 79.96666666666667, 119.95]);
  });

  it("caps long footage at 24 evenly distributed frames", () => {
    const times = storyboardTimes(1200, 200);
    expect(times).toHaveLength(24);
    expect(times[0]).toBe(0);
    expect(times.at(-1)).toBe(1199.95);
  });

  it("returns no samples for invalid or empty durations", () => {
    expect(storyboardTimes(0)).toEqual([]);
    expect(storyboardTimes(Number.NaN)).toEqual([]);
  });
});

describe("renderedReviewTimes", () => {
  it("covers the opening, middle, and end of each clip", () => {
    expect(renderedReviewTimes([{ start: 0, duration: 12 }])).toEqual([0.1, 6, 11.9]);
    expect(
      renderedReviewTimes([
        { start: 0, duration: 6 },
        { start: 6, duration: 6 },
      ]),
    ).toEqual([0.1, 3, 5.9, 6.1, 9, 11.9]);
  });

  it("bounds review captures for timelines with many clips", () => {
    const clips = Array.from({ length: 10 }, (_, index) => ({ start: index * 10, duration: 10 }));
    const times = renderedReviewTimes(clips, 8);
    expect(times).toHaveLength(8);
    expect(times[0]).toBe(0.1);
    expect(times.at(-1)).toBe(99.9);
  });

  it("ignores invalid clips", () => {
    expect(
      renderedReviewTimes([
        { start: -1, duration: 2 },
        { start: 0, duration: Number.NaN },
      ]),
    ).toEqual([]);
  });
});
