import type { StepKind, StepStatus } from "@media/schema";
import { describe, expect, test } from "vitest";
import { lastNight, nightState } from "../src/domain/index.js";

// FR-PL-12: what was made in the last night. The instants below are written
// with the owner's offset; the answer never depends on the Studio's zone.

const at = (startAt: string, startedAt: string | null = startAt) => ({
  startAt: new Date(startAt),
  startedAt: startedAt ? new Date(startedAt) : null,
});
const hours = (videos: ReturnType<typeof at>[], now: string) =>
  lastNight(videos, new Date(now)).map((v) => videos.indexOf(v));

describe("the last night", () => {
  test("none before the first hour comes", () => {
    expect(hours([], "2026-12-27T08:00:00+01:00")).toEqual([]);
    expect(
      hours(
        [at("2026-12-27T23:00:00+01:00", null)],
        "2026-12-27T22:59:59+01:00",
      ),
    ).toEqual([]);
  });

  test("both sides of midnight are one night, in the order of their hours", () => {
    const videos = [
      at("2026-12-27T03:00:00+01:00"),
      at("2026-12-26T23:00:00+01:00"),
      at("2026-12-26T23:59:59+01:00"),
      at("2026-12-27T00:00:00+01:00"),
      at("2026-12-25T23:00:00+01:00"),
      at("2026-12-26T06:00:00+01:00"),
    ];
    expect(hours(videos, "2026-12-27T08:00:00+01:00")).toEqual([1, 2, 3, 0]);
    // It stays the last one all day, and until the next hour comes.
    const next = [...videos, at("2026-12-27T23:00:00+01:00", null)];
    expect(hours(next, "2026-12-27T22:59:00+01:00")).toEqual([1, 2, 3, 0]);
    expect(hours(next, "2026-12-27T23:00:00+01:00")).toEqual([6]);
  });

  test.each([
    ["longer", "2026-10-24T23:00:00+02:00", "2026-10-25T23:00:00+01:00"],
    ["shorter", "2026-03-28T23:00:00+01:00", "2026-03-29T23:00:00+02:00"],
  ])("a %s day, when the clocks change", (_, before, after) => {
    const morning = new Date(Date.parse(before) + 9 * 3_600_000).toISOString();
    // 05:00 by the clock, on the other side of the change.
    const late = at(`${after.slice(0, 10)}T05:00:00${after.slice(-6)}`);
    const videos = [at(before), late, at(after, null)];
    expect(hours(videos, morning)).toEqual([0, 1]);
    expect(hours(videos, after)).toEqual([2]);
  });

  test("a late start belongs to the night of its hour; an early one to none", () => {
    const videos = [
      at("2026-12-26T23:00:00+01:00", "2026-12-27T09:00:00+01:00"),
      at("2026-12-26T23:30:00+01:00", "2026-12-26T14:00:00+01:00"),
    ];
    expect(hours(videos, "2026-12-27T10:00:00+01:00")).toEqual([0]);
  });
});

describe("where a video of the night is", () => {
  const state = (
    kind: StepKind,
    status: StepStatus,
    startedAt: string | null = "2026-12-26T22:00:00Z",
  ) => nightState({ startedAt, step: { status }, steps: [{ kind, status }] });

  test("from its steps", () => {
    expect(state("final", "waiting_owner")).toBe("finished");
    expect(state("final", "approved")).toBe("finished");
    expect(state("final", "failed")).toBe("failed");
    expect(state("research", "failed")).toBe("failed");
    expect(state("script", "waiting_owner")).toBe("waiting");
    expect(state("script", "paused_usage_limit")).toBe("waiting");
    expect(state("topic", "approved", null)).toBe("waiting");
    expect(state("final", "running")).toBe("making");
    // Its final is there, whatever becomes of its posts.
    expect(
      nightState({
        startedAt: "2026-12-26T22:00:00Z",
        step: { status: "failed" },
        steps: [
          { kind: "final", status: "approved" },
          { kind: "publish_pack", status: "failed" },
        ],
      }),
    ).toBe("finished");
    expect(nightState({ startedAt: "x", step: null, steps: [] })).toBe(
      "making",
    );
  });
});
