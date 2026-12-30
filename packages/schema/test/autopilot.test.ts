import { describe, expect, test } from "vitest";
import {
  YES_REASONS,
  AUTOPILOT_DEFAULTS,
  AUTOPILOT_GUARDRAILS,
  AUTOPILOT_OFF,
  AUTOPILOT_PRESETS,
  AUTOPILOT_RANGES,
  AutopilotChange,
  AutopilotForAll,
  AutopilotForAllChange,
  AutopilotMode,
  autopilotSettings,
  AutopilotSettings,
  changeAutopilot,
  changedFromMode,
  DECISION_KINDS,
  DECISIONS,
  DEFAULT_AUTOPILOT_FOR_ALL,
  kindsShown,
  readAutopilotChanges,
  sayDecision,
  type AutopilotState,
  type DecisionDetails,
  type DecisionKind,
} from "../src/index.js";

// V14-1 (#396, PRD FR-AP-1 to FR-AP-4): the modes, what the owner changed, and the words of the log.

const state = (over: Partial<AutopilotState> = {}): AutopilotState => ({
  ...AUTOPILOT_OFF,
  ...over,
});

/** For every setting of a mode, a value that is not its preset in `mode`. */
const other = (mode: AutopilotMode) => {
  const p = AUTOPILOT_PRESETS[mode];
  return {
    topic: p.topic === "me" ? "studio" : "me",
    script: !p.script,
    storyboard: !p.storyboard,
    voice: !p.voice,
    thumbnail: !p.thumbnail,
    make: "day",
    before: "nothing",
    check: p.check === "ask" ? "leave" : "ask",
    sensitive: p.sensitive === "ask" ? "leave" : "ask",
  } as const;
};
const common = {
  ideas: ["Why the sky is dark at night"],
  floor: 80,
  never: ["war"],
  variety: false,
  maxPerWeek: 7,
  reserve: 2,
  gentle: 0,
  byHand: true,
  messages: "all",
  quiet: false,
} as const;

describe("the modes", () => {
  test("a channel starts off, prepared with the recommended mode and the plan's defaults", () => {
    expect(AUTOPILOT_OFF).toEqual({ on: false, mode: "show", changes: {} });
    expect(AUTOPILOT_DEFAULTS).toEqual({
      ideas: [],
      floor: 70,
      never: ["politics", "celebrity gossip", "health advice"],
      variety: true,
      maxPerWeek: 4,
      reserve: 0,
      gentle: 3,
      byHand: false,
      messages: "need",
      quiet: true,
    });
    expect(DEFAULT_AUTOPILOT_FOR_ALL).toEqual({ dailyMax: 2, weekShare: 70 });
  });

  test.each([
    ["ask", "me", true, "now", "yes", "ask", "ask"],
    ["show", "studio", false, "night", "yes", "again", "ask"],
    ["full", "studio", false, "night", "stop", "leave", "leave"],
  ] as const)(
    "%s presets its settings, as in the approved plan",
    (mode, topic, script, make, before, check, sensitive) => {
      const settings = autopilotSettings({ mode, changes: {} });
      expect(settings).toEqual({
        ...AUTOPILOT_DEFAULTS,
        topic,
        script,
        storyboard: false,
        voice: false,
        thumbnail: false,
        make,
        before,
        check,
        sensitive,
      });
      expect(AutopilotSettings.parse(settings)).toEqual(settings);
      expect(changedFromMode(mode, settings)).toEqual([]);
    },
  );
});

test("FR-AP-6: custom generation times round-trip with the old settings", () => {
  const make = { daysBefore: 6, time: "07:45" };
  const change = AutopilotChange.parse({ settings: { make } });
  const changed = changeAutopilot(state(), change);
  expect(
    readAutopilotChanges(JSON.parse(JSON.stringify(changed.changes))),
  ).toEqual({ make });
  expect(changedFromMode("show", autopilotSettings(changed))).toEqual(["make"]);
  expect(changeAutopilot(changed, { mode: "ask" }).changes).toEqual({});
  for (const legacy of ["night", "day", "now"])
    expect(readAutopilotChanges({ make: legacy })).toEqual({ make: legacy });
  for (const invalid of [
    { daysBefore: -1, time: "07:45" },
    { daysBefore: 7, time: "07:45" },
    { daysBefore: 1.5, time: "07:45" },
    { daysBefore: 0, time: "7:45" },
    { daysBefore: 0, time: "24:00" },
  ]) {
    expect(
      AutopilotChange.safeParse({ settings: { make: invalid } }).success,
    ).toBe(false);
    expect(readAutopilotChanges({ make: invalid })).toEqual({ make: "now" });
  }
});

describe("what the owner changes", () => {
  const each = AutopilotMode.options.flatMap((mode) =>
    Object.entries(other(mode)).map(([key, value]) => ({ mode, key, value })),
  );
  test.each(each)(
    "$mode: $key can be changed, is marked, and goes back",
    ({ mode, key, value }) => {
      const change = AutopilotChange.parse({ settings: { [key]: value } });
      const changed = changeAutopilot(state({ mode }), change);
      expect(changed.changes).toEqual({ [key]: value });
      const settings = autopilotSettings(changed);
      expect(settings).toMatchObject({ [key]: value });
      expect(changedFromMode(mode, settings)).toEqual([key]);

      const preset =
        AUTOPILOT_PRESETS[mode][key as keyof ReturnType<typeof other>];
      expect(
        changeAutopilot(changed, { settings: { [key]: preset } }).changes,
      ).toEqual({});
    },
  );

  test.each(Object.entries(common))(
    "%s can be changed, and is no change to the mode",
    (key, value) => {
      const change = AutopilotChange.parse({ settings: { [key]: value } });
      const after = changeAutopilot(state(), change);
      expect(after.changes).toEqual({ [key]: value });
      expect(changedFromMode("show", autopilotSettings(after))).toEqual([]);
    },
  );

  const all = changeAutopilot(state({ on: true }), {
    settings: { ...other("show"), ...common } as never,
  });

  test.each(AutopilotMode.options)(
    "choosing %s puts back all that a mode presets, and keeps the rest",
    (mode) => {
      const after = changeAutopilot(all, { mode });
      expect(after).toEqual({ on: true, mode, changes: common });
      expect(changedFromMode(mode, autopilotSettings(after))).toEqual([]);
    },
  );

  test("a mode and changes together: the changes count after the mode", () => {
    expect(
      changeAutopilot(all, {
        mode: "full",
        settings: { before: "yes", check: "leave" },
      }).changes,
    ).toEqual({ ...common, before: "yes" });
  });

  test("on and off keep the mode and every change", () => {
    expect(changeAutopilot(all, { on: false })).toEqual({ ...all, on: false });
  });

  test("the rules change nothing they were given", () => {
    const before = structuredClone(all);
    changeAutopilot(all, { mode: "ask", settings: { never: ["x"] } });
    autopilotSettings(state()).never.push("x");
    expect(all).toEqual(before);
    expect(AUTOPILOT_DEFAULTS.never).toHaveLength(3);
  });

  test("texts are trimmed and there once", () => {
    expect(
      AutopilotChange.parse({ settings: { never: [" War ", "war", "Tax"] } }),
    ).toEqual({ settings: { never: ["War", "Tax"] } });
  });
});

describe("values that are refused", () => {
  const ranges = Object.entries(AUTOPILOT_RANGES).map(([key, [min, max]]) => ({
    key,
    min,
    max,
    parse: (v: unknown) =>
      key in DEFAULT_AUTOPILOT_FOR_ALL
        ? AutopilotForAllChange.safeParse({ [key]: v }).success
        : AutopilotChange.safeParse({ settings: { [key]: v } }).success,
  }));
  test.each(ranges)("$key: from $min to $max", ({ min, max, parse }) => {
    expect([min, max].every(parse)).toBe(true);
    for (const v of [min - 1, max + 1, min + 0.5, NaN, null, `${min}`, false])
      expect(parse(v)).toBe(false);
  });

  test("an unknown word, an empty or a too long text, and nothing at all", () => {
    for (const bad of [
      {},
      { mode: "off" },
      { on: null },
      { settings: { before: "go" } },
      { settings: { make: "never" } },
      { settings: { never: [" "] } },
      { settings: { ideas: ["x".repeat(201)] } },
    ])
      expect(AutopilotChange.safeParse(bad).success).toBe(false);
    expect(AutopilotForAllChange.safeParse({}).success).toBe(false);
  });

  test("no guardrail is a setting, and none can be sent", () => {
    for (const rail of AUTOPILOT_GUARDRAILS) {
      expect(AutopilotSettings.keyof().options).not.toContain(rail);
      expect(AutopilotForAll.keyof().options).not.toContain(rail);
      for (const v of [false, 0, null]) {
        expect(AutopilotChange.safeParse({ [rail]: v }).success).toBe(false);
        expect(
          AutopilotChange.safeParse({ settings: { [rail]: v } }).success,
        ).toBe(false);
        expect(AutopilotForAllChange.safeParse({ [rail]: v }).success).toBe(
          false,
        );
      }
    }
    for (const v of ["nothing", "make", "ignore", false, null])
      expect(
        AutopilotChange.safeParse({ settings: { sensitive: v } }).success,
      ).toBe(false);
  });

  test("stored values that do not fit never ask less than the owner would be asked", () => {
    expect(
      readAutopilotChanges({
        before: "whenever",
        sensitive: "ignore",
        floor: 5,
        gentle: 1,
        no_broken_film: false,
      }),
    ).toEqual({ before: "yes", sensitive: "ask", gentle: 1 });
    for (const broken of [null, "x", 3])
      expect(readAutopilotChanges(broken)).toEqual({});
  });
});

describe("the log in plain words", () => {
  const at = "2027-01-06T18:00:00.000Z";
  const title = "Why cats land on their feet";
  const examples: {
    [K in DecisionKind]: [DecisionDetails<K>, ...DecisionDetails<K>[]];
  } = {
    hour_opened: [{}],
    topic_refused: [{ title: "T" }],
    topic_planned: [
      { title, state: "provisional" },
      {
        ...{ title, state: "awaiting_approval" },
        ...{ replaces: "T", why: "better_topic" },
      },
    ],
    topic_unplanned: [{ title, why: "expired" }],
    topic_released: [{ title, actor: "owner", why: "owner" }],
    switched_on: [{ mode: "full" }],
    switched_off: [{}],
    mode_changed: [{ from: "ask", to: "show" }],
    settings_changed: [{ keys: AutopilotSettings.keyof().options }],
    for_all_changed: [{ dailyMax: 1, weekShare: 50 }],
    stopped: [{}],
    posts_left: [
      { posts: [{ title, platform: "youtube_shorts" }] },
      {
        posts: [
          { title, platform: "instagram" },
          { title, platform: "facebook" },
        ],
      },
    ],
    video_failed: [{ title, step: "storyboard" }],
    video_started: [{ title, today: 1, dailyMax: 2 }],
    resumed: [{}],
    paused: [{ failures: 3 }],
    topic_picked: [
      { title, points: null },
      { title, points: 90 },
      { title, points: 90, ideas: 38 },
    ],
    topic_chosen: [{ title }],
    topic_left_out: [
      { title, why: "points", points: 60, floor: 70 },
      { title, why: "points" },
      { title, why: "word", word: "war" },
      { title, why: "word" },
      { title, why: "sensitive" },
    ],
    topic_asked: [{ title, why: "sources" }],
    hour_filled: [{ title, makeAt: at }],
    hour_empty: [{ why: "no_topic" }],
    hour_missed: [{ title }],
    limits_wait: [
      { title, agents: ["claude-cli"], until: at },
      { title, agents: ["claude-cli", "codex-cli"], until: null },
    ],
    video_made: [
      { title, repaired: false },
      { title, repaired: true },
      { title, repaired: true, accepted: true },
    ],
    video_repaired: [
      { title, steps: ["voice", "preview"], fault: "A word is missing." },
    ],
    video_left_out: [
      { title, steps: ["preview"], fault: "A sound is too loud." },
    ],
    video_asked: [
      { title, steps: ["final"], fault: "It is black.", repaired: false },
      { title, steps: ["final"], fault: "It is black.", repaired: true },
    ],
    sources_asked: [
      { title, why: "contradict" },
      { title, why: "unclear" },
    ],
    film_unchecked: [{ title }],
    film_blocked: [{ title, faults: ["silent", "cut_off"] }],
    approved: [{ title }],
    declined: [{ title }],
    changing: [{ title }],
    yes_needed: [
      { title, why: "mode" },
      ...YES_REASONS.map((why) => ({ title, why })),
    ],
    told: [{ title, goesOut: at }],
    not_told: [{ title }],
    posted: [
      { title, platforms: ["instagram", "youtube_shorts"], approved: true },
      { title, platforms: ["facebook"], approved: false },
    ],
  };
  const when = () => "on Wed 6 Jan, 19:00";

  test.each(DECISION_KINDS)("%s says what and why", (kind) => {
    for (const details of examples[kind]) {
      const stored: unknown = JSON.parse(JSON.stringify(details));
      const { sort, text, why } = sayDecision({ kind, details: stored }, when);
      expect(sort).toBe(DECISIONS[kind].sort);
      expect(text).not.toContain("cannot read");
      expect(why).toMatch(/^\S.*\.$/);
      expect(text + why).not.toMatch(/undefined|null|\[object|_/);
    }
  });

  test("numbers, words and times are in the sentence", () => {
    const why = (kind: DecisionKind, details: unknown) =>
      sayDecision({ kind, details }, when).why;
    expect(why("topic_left_out", examples.topic_left_out[0])).toBe(
      "It has 60 points; you ask for 70.",
    );
    expect(why("told", examples.told[0])).toBe(
      "It goes out on Wed 6 Jan, 19:00 unless you stop it.",
    );
    expect(why("posts_left", examples.posts_left[0])).toContain(
      "on YouTube Shorts",
    );
    expect(why("video_started", examples.video_started[0])).toContain(
      "number 1 of at most 2",
    );
  });

  test("a line of another version does not break the log", () => {
    for (const kind of ["from_the_future", "toString", "topic_chosen"])
      expect(sayDecision({ kind, details: { no: 1 } }, when)).toMatchObject({
        sort: "tell",
        text: "Something this version of the Studio cannot read",
      });
  });

  test("a long title is cut, never refused", () => {
    const { text } = sayDecision(
      { kind: "topic_chosen", details: { title: "x".repeat(900) } },
      when,
    );
    expect(text).toContain(`${"x".repeat(300)}”`);
  });

  test("it can be narrowed to videos or guardrails", () => {
    expect(kindsShown("videos")).toEqual([
      "video_started",
      "video_made",
      "video_repaired",
      "posted",
    ]);
    expect(kindsShown("guardrails")).toContain("film_blocked");
    expect(kindsShown("guardrails")).not.toContain("approved");
  });
});
