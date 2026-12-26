import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { storyboardIssues, type Storyboard } from "@media/schema";
import { describe, expect, test } from "vitest";
import {
  catalogueForAgent,
  completeProps,
  refOf,
  resolveScene,
  sceneByRef,
  SCENES,
  SHARED_PROPS,
} from "../src/index.js";

// TRD TS-2: every scene meets the contract of TRD §4.4.

const SRC = new URL("../src/", import.meta.url).pathname;

describe.each(SCENES.map((s) => [refOf(s), s] as const))("%s", (_ref, s) => {
  test("its default props validate against its propsSchema", () => {
    expect(s.propsSchema.safeParse(s.defaultProps).error).toBeUndefined();
  });
  test("has a key, a version, sane bounds and a description", () => {
    expect(s.key).toMatch(/^[a-z][a-z0-9-]*$/);
    expect(Number.isInteger(s.version) && s.version >= 1).toBe(true);
    expect(s.minMs).toBeGreaterThanOrEqual(1000);
    expect(s.maxMs).toBeGreaterThan(s.minMs);
    expect(s.maxMs).toBeLessThanOrEqual(10_000);
    expect(s.description.length).toBeGreaterThan(20);
    expect(typeof s.component).toBe("function");
  });
  test("refuses props it does not know", () => {
    expect(
      s.propsSchema.safeParse({ ...(s.defaultProps as object), extra: 1 })
        .success,
    ).toBe(false);
  });
});

test("scene references are unique and resolve", () => {
  const refs = SCENES.map(refOf);
  expect(new Set(refs).size).toBe(refs.length);
  for (const s of SCENES) expect(sceneByRef(refOf(s))).toBe(s);
  expect(sceneByRef("title-card@99")).toBeUndefined();
  expect(resolveScene("nope@1")).toBeUndefined();
});

test("the catalogue gives agents the scenes of today, in short, never code", () => {
  const catalogue = catalogueForAgent();
  const offered = catalogue.map((c) => c.scene);
  // Avatar scenes only for a channel with an avatar (FR-AV-2).
  expect(offered).toEqual(
    SCENES.filter(
      (s) =>
        s.requires !== "avatar" &&
        !s.retired &&
        !sceneByRef(`${s.key}@${s.version + 1}`),
    ).map(refOf),
  );
  // V12-28: newer scenes do their work; they stay for the videos that use them.
  for (const old of [
    "compare-split",
    "bullet-list",
    "cta-end",
    "avatar-talk",
  ]) {
    expect(offered.join()).not.toContain(old);
    expect(sceneByRef(`${old}@1`)?.retired).toBe(true);
  }
  expect(offered).toContain("big-number@2");
  expect(sceneByRef("big-number@1")).toBeDefined();
  const withAvatar = catalogueForAgent(undefined, { avatar: true });
  expect(withAvatar.map((c) => c.scene)).toContain("presenter@1");
  // The owner approved 28 scenes (V12-25).
  expect(withAvatar).toHaveLength(28);
  // A presenter on screen for the whole video replaces the avatar scenes (V11-02e).
  expect(
    catalogueForAgent(undefined, { avatar: true, presenter: true }),
  ).toEqual(catalogue);
  for (const entry of withAvatar) {
    expect(Object.keys(entry).sort()).toEqual([
      "description",
      "maxMs",
      "minMs",
      "moves",
      "props",
      "scene",
    ]);
    expect(entry.props).toMatch(/^\{.+\}$/);
    expect(JSON.stringify(entry)).not.toMatch(/function|=>|useBrand/);
  }
  // Short enough to go with every run (V12-28).
  expect(JSON.stringify(withAvatar).length).toBeLessThan(19_000);
});

describe("props in short (V12-28)", () => {
  const props = (ref: string) =>
    catalogueForAgent(undefined, { avatar: true }).find((c) => c.scene === ref)!
      .props;

  test("say what may be left out, the limits, and the shared types by name", () => {
    expect(props("silence@1")).toBe(
      "{text: text≤60 (the few words that matter, from the script), on?: Word}",
    );
    expect(props("photo@2")).toContain("visual: Visual");
    expect(props("photo@2")).toContain(
      'focus?: {box: Box, on?: Word, how: "light"|"circle"|"zoom"}',
    );
    expect(props("photo@2")).toContain("label?: Label, stamp?: Stamp}");
    expect(props("journey@2")).toContain("leaves?: Word, arrives?: Word");
    expect(props("crowd@1")).toContain("marks: integer 5–1000");
    expect(props("crowd@1")).toContain("mark: Icon");
    expect(SHARED_PROPS.Icon).toContain("person");
  });

  test("what an agent leaves out comes back as null, in the lists and in a drawing's other scene too", () => {
    expect(completeProps("silence@1", { text: "Nobody came." })).toEqual({
      text: "Nobody came.",
      on: null,
    });
    const chain = completeProps("chain@1", {
      links: [{ text: "Rain" }, { text: "Flood", on: "flood" }],
      end: "alarm",
    });
    expect(resolveScene("chain@1")!.propsSchema.safeParse(chain).success).toBe(
      true,
    );
    const drawing = completeProps("drawing@1", {
      brief: "The inside of a lock while its key turns",
      instead: { scene: "silence@1", props: { text: "It turns." } },
    });
    expect(drawing).toMatchObject({ instead: { props: { on: null } } });
    // Nothing is made up: what must be there stays missing, and is refused.
    expect(completeProps("silence@1", {})).toEqual({ on: null });
    expect(completeProps("nope@1", { a: 1 })).toEqual({ a: 1 });
    expect(completeProps("silence@1", undefined)).toBeUndefined();
  });
});

test("storyboards are checked against the library (TRD §4.3)", () => {
  const storyboard = (scenes: Storyboard["scenes"]): Storyboard => ({
    schemaVersion: 1,
    channelId: "00000000-0000-4000-8000-000000000001",
    language: "en",
    width: 1080,
    height: 1920,
    fps: 30,
    audio: {
      assetId: "00000000-0000-4000-8000-000000000002",
      durationMs: 5000,
    },
    captions: { style: "pop", words: [] },
    scenes,
  });
  const title = SCENES[0]!;
  const cta = SCENES.find((s) => s.key === "cta-end")!;
  const ok = storyboard([
    {
      id: "s1",
      scene: refOf(title),
      startMs: 0,
      endMs: 2000,
      props: title.defaultProps,
    },
    {
      id: "s2",
      scene: refOf(cta),
      startMs: 2000,
      endMs: 5000,
      props: cta.defaultProps,
    },
  ]);
  expect(storyboardIssues(ok, resolveScene)).toEqual([]);
  const bad = storyboard([
    {
      id: "s1",
      scene: refOf(title),
      startMs: 0,
      endMs: 5000,
      props: { title: "" },
    },
  ]);
  expect(storyboardIssues(bad, resolveScene).map((i) => i.message)).toEqual([
    expect.stringContaining("lasts 5000 ms, allowed 1500–4000 ms"),
    expect.stringContaining("props are invalid"),
  ]);
});

test("scenes read colours from the brand kit, never from literals (TRD §4.4)", () => {
  const files = [
    "brand.tsx",
    ...readdirSync(join(SRC, "scenes")).map((f) => `scenes/${f}`),
    // The avatar's colours are its look's (data), never literals either.
    ...readdirSync(join(SRC, "avatar")).map((f) => `avatar/${f}`),
  ].filter((f) => f.endsWith(".tsx"));
  const literal = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\(/;
  for (const file of files) {
    let source = readFileSync(join(SRC, file), "utf8");
    // The placeholder kit is data: it is what a channel's kit replaces.
    if (file === "brand.tsx")
      source = source.replace(/DEFAULT_BRAND_KIT[\s\S]*?\n};/, "");
    expect(source, file).not.toMatch(literal);
  }
});
