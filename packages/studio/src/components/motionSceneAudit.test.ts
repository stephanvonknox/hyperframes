import { describe, expect, it } from "vitest";
import { auditMotionScene, motionAuditFrameTimes, textOverlapFraction } from "./motionSceneAudit";

describe("motion scene safety audit", () => {
  it("detects a persistent text collision and an existing tween, then restores the playhead", async () => {
    const clips = [
      { id: "title", handle: "title-h", start: 0, duration: 6 },
      { id: "metric", handle: "metric-h", start: 2, duration: 4 },
    ];
    let playhead = 0.4;
    const tools = [
      {
        name: "studio_seek",
        execute: async (input: object) => {
          playhead = (input as { time: number }).time;
          return { ok: true };
        },
      },
      { name: "studio_look", execute: async () => ({ playhead, sceneStatus: "ready", clips }) },
      {
        name: "studio_inspect",
        execute: async (input: object) => {
          const metric = (input as { handle: string }).handle === "metric-h";
          return {
            ok: true,
            text: metric ? "10,000 litres" : "Water saved",
            box: metric
              ? { x: 300, y: 300, width: 500, height: 100 }
              : { x: 400, y: 320, width: 400, height: 100 },
            styles: { display: "block", opacity: "1" },
            animations: metric ? [{ method: "fromTo" }] : [],
          };
        },
      },
    ];
    const result = await auditMotionScene(tools, clips, 6);
    expect(result.complete).toBe(true);
    expect(result.animatedIds).toEqual(["metric"]);
    expect(result.overlaps).toEqual([
      expect.objectContaining({ first: "metric", second: "title" }),
    ]);
    expect(result.overlaps[0]!.time).toBeGreaterThanOrEqual(2.1);
    expect(playhead).toBe(0.4);
  });

  it("does not call separated text a collision", () => {
    expect(
      textOverlapFraction(
        { id: "a", x: 0, y: 0, width: 100, height: 20 },
        { id: "b", x: 0, y: 30, width: 100, height: 20 },
      ),
    ).toBe(0);
  });

  it("covers every frame of a short edit and rejects a range that exceeds its budget", () => {
    const schedule = motionAuditFrameTimes({ start: 2, end: 2.4, fps: 60 }, 5);
    expect(schedule.complete).toBe(true);
    expect(schedule.times).toHaveLength(24);
    expect(schedule.times.some((time) => time > 2.05 && time < 2.067)).toBe(true);
    expect(motionAuditFrameTimes({ start: 0, end: 10, fps: 60, maxFrames: 240 }, 10)).toEqual({
      times: [],
      complete: false,
      expected: 600,
    });
  });

  it("finds a transient collision missed by representative timestamps", async () => {
    const clips = [
      { id: "metric", handle: "metric-h", start: 2, duration: 2 },
      { id: "detail", handle: "detail-h", start: 2, duration: 2 },
    ];
    let playhead = 0.5;
    const tools = [
      {
        name: "studio_seek",
        execute: async (input: object) => {
          playhead = (input as { time: number }).time;
          return { ok: true };
        },
      },
      { name: "studio_look", execute: async () => ({ playhead, sceneStatus: "ready", clips }) },
      {
        name: "studio_inspect",
        execute: async (input: object) => ({
          ok: true,
          text: "Visible text",
          box:
            (input as { handle: string }).handle === "metric-h"
              ? { x: 0, y: 0, width: 100, height: 30 }
              : { x: 0, y: playhead >= 2.05 && playhead <= 2.3 ? 0 : 100, width: 100, height: 30 },
          styles: { display: "block", opacity: "1" },
          animations: [],
        }),
      },
    ];
    const result = await auditMotionScene(tools, clips, 4, { start: 2, end: 2.5, fps: 60 });
    expect(result.complete).toBe(true);
    expect(result.inspectedTimes).toBe(30);
    expect(result.overlaps).toEqual([
      expect.objectContaining({ first: "detail", second: "metric", fraction: 1 }),
    ]);
    expect(playhead).toBe(0.5);
  });
});
