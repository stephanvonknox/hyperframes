import { describe, expect, it } from "vitest";
import {
  analyzeMotionSamples,
  formatMotionReview,
  frameMetrics,
  largestMotionSampleGap,
  motionReviewTimes,
  parseMotionAction,
  recommendsAddingMotion,
} from "./projectMotionReview";

describe("motion review coverage", () => {
  it("samples both ends of a video within the capture budget", () => {
    expect(motionReviewTimes(21.5)).toHaveLength(30);
    expect(motionReviewTimes(21.5)[0]).toBe(0);
    expect(motionReviewTimes(21.5).at(-1)).toBeCloseTo(21.45);
    expect(motionReviewTimes(3600)).toHaveLength(32);
    expect(largestMotionSampleGap(motionReviewTimes(3600))).toBeGreaterThan(100);
    expect(largestMotionSampleGap(motionReviewTimes(6))).toBeLessThan(1);
  });

  it("samples around each short clip while ignoring a full-length backing element", () => {
    const times = motionReviewTimes(6, 12, [
      { start: 0, duration: 6, label: "Backing" },
      { start: 0, duration: 1, label: "Caption A" },
      { start: 1, duration: 1, label: "Caption B" },
    ]);
    expect(times.some((time) => Math.abs(time - 0.5) < 0.01)).toBe(true);
    expect(times.some((time) => Math.abs(time - 1.5) < 0.01)).toBe(true);
    expect(times[0]).toBe(0);
    expect(times.at(-1)).toBeCloseTo(5.95);
  });

  it("identifies a black sample and a long static stretch with timestamps", () => {
    const samples = [0, 1.5, 3, 4.5, 6].map((time, index) => ({
      time,
      brightness: index === 0 ? 0.01 : 0.3,
      contrast: index === 0 ? 0.01 : 0.2,
      change: index === 0 ? null : 0.001,
    }));
    const report = analyzeMotionSamples(6.1, samples, [
      { start: 0, duration: 6, label: "Opening" },
    ]);
    expect(report.findings).toEqual(
      expect.arrayContaining([expect.stringContaining("0.0s: sampled frame is almost black.")]),
    );
    expect(report.findings).toEqual(
      expect.arrayContaining([
        expect.stringContaining("0.0-6.0s: sampled image changes very little."),
      ]),
    );
    expect(report.briefs[0]).toContain("Opening");
  });

  it("measures visible pixel change", () => {
    const black = new Uint8ClampedArray([0, 0, 0, 255, 0, 0, 0, 255]);
    const white = new Uint8ClampedArray([255, 255, 255, 255, 255, 255, 255, 255]);
    expect(frameMetrics(black).brightness).toBe(0);
    expect(frameMetrics(white, black).change).toBe(1);
  });

  it("does not propose duplicate graphics over a caption-only sequence", () => {
    const report = analyzeMotionSamples(
      5,
      [0, 1.5, 3, 4.95].map((time, index) => ({
        time,
        brightness: 0.2,
        contrast: 0.1,
        change: index === 0 ? null : 0.01,
      })),
      [
        { start: 0, duration: 2, label: "Subtitle Hi" },
        { start: 2, duration: 3, label: "Subtitle Bn" },
      ],
    );
    expect(report.findings.join(" ")).toContain("subtitle elements only");
    expect(report.findings.join(" ")).not.toContain("sampled image changes very little");
    expect(report.briefs).toHaveLength(1);
    expect(report.briefs[0]).toContain("No additional callout");
    expect(report.canGenerate).toBe(false);
  });

  it("shows model findings as readable plain text in the assistant panel", () => {
    const report = analyzeMotionSamples(
      1,
      [{ time: 0, brightness: 0.2, contrast: 0.1, change: null }],
      [],
    );
    report.semanticAnalysis = "**Finding**\n*   No extra graphic.";
    expect(formatMotionReview(report)).toContain("Finding\n• No extra graphic.");
  });

  it("allows creation only after one explicit positive model decision", () => {
    expect(recommendsAddingMotion("Recommendation: ADD_MOTION")).toBe(true);
    expect(recommendsAddingMotion("No additional graphics recommended.")).toBe(false);
    expect(recommendsAddingMotion("Recommendation: NO_ADDITION")).toBe(false);
    expect(recommendsAddingMotion("Recommendation: ADD_MOTION\nRecommendation: NO_ADDITION")).toBe(
      false,
    );
  });

  it("accepts only a bounded action for an authored clip", () => {
    const clips = [{ id: "metric", start: 2, duration: 4, label: "Metric" }];
    const valid =
      'Recommendation: ADD_MOTION\nAction: {"clipId":"metric","preset":"fade-up","duration":0.6}';
    expect(parseMotionAction(valid, clips)).toEqual({
      clipId: "metric",
      preset: "fade-up",
      duration: 0.6,
    });
    expect(parseMotionAction(valid.replace("metric", "other"), clips)).toBeNull();
    expect(parseMotionAction(valid.replace("0.6", "20"), clips)).toBeNull();
    expect(parseMotionAction(valid.replace("ADD_MOTION", "NO_ADDITION"), clips)).toBeNull();
    expect(parseMotionAction(valid, clips, ["metric"])).toBeNull();
  });
});
