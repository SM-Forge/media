import { describe, expect, test } from "vitest";
import { dailyCronTime, dueSlot, nextSlot } from "../src/domain/index.js";

// V15-02 (FR-TP-2): one search per local day, whatever the clocks do.

const paris = (time: string) => ({ timeZone: "Europe/Paris", time });
const due = (time: string, now: string) => {
  const slot = dueSlot(paris(time), new Date(now));
  return slot && [slot.day, slot.at.toISOString()];
};
const next = (time: string, now: string, searched: string[] = []) => {
  const slot = nextSlot(paris(time), new Date(now), new Set(searched));
  return [slot.day, slot.at.toISOString()];
};

describe("dueSlot", () => {
  test("from its minute until local midnight", () => {
    expect(due("06:00", "2027-01-10T04:59:59Z")).toBeUndefined();
    const slot = ["2027-01-10", "2027-01-10T05:00:00.000Z"];
    expect(due("06:00", "2027-01-10T05:00:00Z")).toEqual(slot);
    expect(due("06:00", "2027-01-10T22:59:00Z")).toEqual(slot);
    expect(due("06:00", "2027-01-10T23:00:00Z")).toBeUndefined();
  });

  test("one of the late evening has an hour, past midnight", () => {
    const slot = ["2027-01-10", "2027-01-10T22:59:00.000Z"];
    expect(due("23:59", "2027-01-10T23:59:00Z")).toEqual(slot);
    expect(due("23:59", "2027-01-11T00:00:00Z")).toBeUndefined();
  });

  test("the date is the channel's, not UTC's", () => {
    const slot = dueSlot(
      { timeZone: "Asia/Tokyo", time: "06:00" },
      new Date("2027-01-10T21:00:00Z"),
    );
    expect(slot?.day).toBe("2027-01-11");
  });

  test("an hour the clocks skip comes after the change; one that comes twice is one slot", () => {
    expect(due("02:30", "2027-03-28T00:59:00Z")).toBeUndefined();
    expect(due("02:30", "2027-03-28T01:30:00Z")).toEqual([
      "2027-03-28",
      "2027-03-28T01:30:00.000Z",
    ]);
    const first = ["2027-10-31", "2027-10-31T00:30:00.000Z"];
    expect(due("02:30", "2027-10-31T00:30:00Z")).toEqual(first);
    expect(due("02:30", "2027-10-31T01:30:00Z")).toEqual(first);
  });
});

test("nextSlot: keeps its clock time over a change, and passes days already searched", () => {
  expect(next("06:00", "2027-03-27T12:00:00Z")).toEqual([
    "2027-03-28",
    "2027-03-28T04:00:00.000Z",
  ]);
  expect(next("18:00", "2027-01-10T08:00:00Z")[0]).toBe("2027-01-10");
  expect(next("18:00", "2027-01-10T08:00:00Z", ["2027-01-10"])[0]).toBe(
    "2027-01-11",
  );
});

test("dailyCronTime: only of a plain daily cron", () => {
  expect(dailyCronTime("30 5 * * *")).toBe("05:30");
  for (const cron of ["0 6 * * 1", "*/5 * * * *", null])
    expect(dailyCronTime(cron)).toBeUndefined();
});
