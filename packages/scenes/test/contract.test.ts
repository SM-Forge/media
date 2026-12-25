import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { storyboardIssues, type Storyboard } from "@media/schema";
import { describe, expect, test } from "vitest";
import {
  catalogueForAgent,
  refOf,
  resolveScene,
  sceneByRef,
  SCENES,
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

test("the catalogue gives agents refs, bounds and JSON Schema, never code", () => {
  const catalogue = catalogueForAgent();
  // Avatar scenes only for a channel with an avatar (FR-AV-2).
  expect(catalogue.map((c) => c.scene)).toEqual(
    SCENES.filter((s) => s.requires !== "avatar" && !s.draft).map(refOf),
  );
  // V12-25: a draft is in the library, but no agent is offered it, and the
  // version before it stays the one they get.
  expect(SCENES.filter((s) => s.draft).map(refOf)).toContain("big-number@2");
  expect(catalogue.map((c) => c.scene)).toContain("big-number@1");
  expect(catalogue.map((c) => c.scene)).not.toContain("avatar-talk@2");
  // With an avatar: the latest version of each scene. avatar-talk@1 stays
  // in the library, so the videos that use it still render, but is not offered.
  const withAvatar = catalogueForAgent(undefined, { avatar: true }).map(
    (c) => c.scene,
  );
  expect(withAvatar).toEqual(
    SCENES.filter((s) => !s.draft)
      .map(refOf)
      .filter((r) => r !== "avatar-talk@1"),
  );
  expect(withAvatar).toContain("avatar-talk@2");
  expect(sceneByRef("avatar-talk@1")).toBeDefined();
  // A presenter on screen for the whole video replaces the avatar scenes (V11-02e).
  expect(
    catalogueForAgent(undefined, { avatar: true, presenter: true }).map(
      (c) => c.scene,
    ),
  ).toEqual(catalogue.map((c) => c.scene));
  for (const entry of catalogue) {
    expect(Object.keys(entry).sort()).toEqual([
      "description",
      "maxMs",
      "minMs",
      "props",
      "scene",
    ]);
    expect(entry.props).toMatchObject({ type: "object" });
    expect(JSON.stringify(entry)).not.toMatch(/function|=>|useBrand/);
  }
  const title = catalogue.find((c) => c.scene === "title-card@1")!;
  expect(title.props).toMatchObject({
    additionalProperties: false,
    required: ["title", "subtitle"],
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
