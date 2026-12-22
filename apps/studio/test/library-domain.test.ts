import { LICENCES, type LibraryItemKind } from "@media/schema";
import { describe, expect, test } from "vitest";
import {
  licenceProblem,
  resolveItem,
  resolveLibrary,
  type ResolvableItem,
} from "../src/domain/index.js";

// TRD TS-1: library resolution and the licence rule, every branch.

type Item = ResolvableItem & { id: string };
const item = (
  id: string,
  scope: Item["scope"],
  kind: LibraryItemKind,
  key: string,
  version: number,
): Item => ({ id, scope, kind, key, version });

const items: Item[] = [
  item("g-intro-1", "global", "music", "intro", 1),
  item("g-intro-3", "global", "music", "intro", 3),
  item("g-intro-2", "global", "music", "intro", 2),
  item("c-intro-1", "channel", "music", "intro", 1),
  item("c-intro-2", "channel", "music", "intro", 2),
  item("g-outro-1", "global", "music", "outro", 1),
  item("c-hook-1", "channel", "prompt", "hook", 1),
  item("g-card-2", "global", "scene", "card", 2),
  item("g-card-1", "global", "scene", "card", 1), // older after newer: order does not matter
  item("g-intro-font", "global", "font", "intro", 1),
];

describe("resolveItem (FR-LIB-1, FR-LIB-4)", () => {
  test("a channel item overrides the global item with the same (kind, key)", () => {
    // The global intro has a newer version (3), but the channel's own wins.
    expect(resolveItem(items, "music", "intro")?.id).toBe("c-intro-2");
  });
  test("without a channel item, the latest global version", () => {
    expect(resolveItem(items, "scene", "card")?.id).toBe("g-card-2");
    expect(resolveItem(items, "music", "outro")?.id).toBe("g-outro-1");
  });
  test("channel-only items resolve", () => {
    expect(resolveItem(items, "prompt", "hook")?.id).toBe("c-hook-1");
  });
  test("the same key under another kind is another item", () => {
    expect(resolveItem(items, "font", "intro")?.id).toBe("g-intro-font");
    expect(resolveItem(items, "sfx", "intro")).toBeUndefined();
  });
  test("a pinned version: the channel's first, then the global one", () => {
    expect(resolveItem(items, "music", "intro", 1)?.id).toBe("c-intro-1");
    expect(resolveItem(items, "music", "intro", 3)?.id).toBe("g-intro-3");
    expect(resolveItem(items, "scene", "card", 1)?.id).toBe("g-card-1");
  });
  test("a pinned version that exists nowhere, or an unknown key", () => {
    expect(resolveItem(items, "music", "intro", 9)).toBeUndefined();
    expect(resolveItem(items, "music", "nope")).toBeUndefined();
    expect(resolveItem([], "music", "intro")).toBeUndefined();
  });
});

test("resolveLibrary gives one item per (kind, key), sorted", () => {
  expect(resolveLibrary(items).map((i) => i.id)).toEqual([
    "g-intro-font",
    "c-intro-2",
    "g-outro-1",
    "c-hook-1",
    "g-card-2",
  ]);
  expect(resolveLibrary([])).toEqual([]);
});

describe("licenceProblem (FR-LIB-3)", () => {
  const commercial = Object.entries(LICENCES)
    .filter(([, l]) => l.commercial)
    .map(([k]) => k);
  const nonCommercial = Object.entries(LICENCES)
    .filter(([, l]) => !l.commercial)
    .map(([k]) => k);

  test.each(["music", "sfx", "font"] as const)(
    "%s items need a licence that allows commercial use",
    (kind) => {
      for (const licence of commercial)
        expect(licenceProblem(kind, licence), licence).toBeUndefined();
      for (const licence of [
        ...nonCommercial,
        "Some Custom License",
        "toString",
      ])
        expect(licenceProblem(kind, licence), licence).toBe(
          `a ${kind} item needs a licence that allows commercial use; ${licence} does not`,
        );
    },
  );
  test.each(["scene", "icon", "caption_style", "palette", "prompt"] as const)(
    "%s items only record theirs",
    (kind) => {
      expect(licenceProblem(kind, "CC-BY-NC-4.0")).toBeUndefined();
      expect(licenceProblem(kind, "anything")).toBeUndefined();
    },
  );
  test("the known non-commercial licences are the ones expected", () => {
    expect(nonCommercial).toEqual([
      "CC-BY-NC-4.0",
      "CC-BY-NC-SA-4.0",
      "CC-BY-ND-4.0",
      "personal-use-only",
      "unknown",
    ]);
  });
});
