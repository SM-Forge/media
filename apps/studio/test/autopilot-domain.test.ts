import { describe, expect, test } from "vitest";
import { countsAsFailed, dayIn, ownersZone } from "../src/domain/index.js";

// V14-2 (#397, FR-AP-2, FR-AP-3): what a failure is, and the owner's day.

describe("what counts as a failed video", () => {
  const error = (detail: string) => ({ reason: "error" as const, detail });
  test("a fault of the work", () => {
    expect(countsAsFailed(error("claude ended with code 1"), true)).toBe(true);
    for (const reason of ["invalid_output", "timeout"] as const)
      expect(countsAsFailed({ reason, detail: "" }, true)).toBe(true);
  });
  test("not a limit, the owner's cancel, a sleeping Mac or no internet", () => {
    for (const reason of ["usage_limit", "cancelled"] as const)
      expect(countsAsFailed({ reason, detail: "" }, true)).toBe(false);
    expect(countsAsFailed({ reason: "timeout", detail: "" }, false)).toBe(
      false,
    );
    for (const detail of [
      "getaddrinfo ENOTFOUND api.invalid",
      "TypeError: fetch failed",
      "API Error: Connection error.",
      "stream disconnected before completion",
    ])
      expect(countsAsFailed(error(detail), true), detail).toBe(false);
  });
});

describe("the owner's day", () => {
  test("begins at midnight there, also when the clocks change", () => {
    const day = (iso: string) => dayIn("Europe/Paris", new Date(iso));
    expect(day("2026-12-28T22:59:59Z")).toBe("2026-12-28");
    expect(day("2026-12-28T23:00:00Z")).toBe("2026-12-29");
    // 23 hours: the clocks go forward on 28 March 2027.
    expect(day("2027-03-27T22:59:59Z")).toBe("2027-03-27");
    expect(day("2027-03-27T23:00:00Z")).toBe("2027-03-28");
    expect(day("2027-03-28T21:59:59Z")).toBe("2027-03-28");
    expect(day("2027-03-28T22:00:00Z")).toBe("2027-03-29");
    // 25 hours: back on 31 October 2027.
    expect(day("2027-10-30T22:00:00Z")).toBe("2027-10-31");
    expect(day("2027-10-31T22:59:59Z")).toBe("2027-10-31");
    expect(day("2027-10-31T23:00:00Z")).toBe("2027-11-01");
  });
  test("is where most channels post; if even, where the oldest does", () => {
    const [paris, york] = ["Europe/Paris", "America/New_York"];
    expect(ownersZone([])).toBe("UTC");
    expect(ownersZone([paris, york])).toBe(paris);
    expect(ownersZone([york, paris])).toBe(york);
    expect(ownersZone([york, paris, paris])).toBe(paris);
  });
});
