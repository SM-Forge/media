import { expect, test } from "vitest";
import { filterQuery, NO_FILTERS } from "../../src/web/topic-view.js";

test("a date preset counts from today in the asked time zone", () => {
  // Already the 1st of January in Auckland, still the 30th in Honolulu.
  const now = new Date("2026-12-31T09:00:00Z");
  const today = { ...NO_FILTERS, date: "today" as const };
  expect(filterQuery(today, "Pacific/Auckland", now).query).toEqual({
    from: "2026-12-31",
    to: "2026-12-31",
  });
  expect(filterQuery(today, "Pacific/Kiritimati", now).query.from).toBe(
    "2026-12-31",
  );
  expect(filterQuery(today, "Pacific/Honolulu", now).query.from).toBe(
    "2026-12-30",
  );
  const week = { ...NO_FILTERS, date: "next" as const };
  expect(filterQuery(week, "UTC", now).query).toEqual({
    from: "2026-12-31",
    to: "2027-01-06",
  });
});
