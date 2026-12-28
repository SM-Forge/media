import {
  effectiveMode,
  ALL_STEP_KINDS,
  JobKind,
  STEP_KINDS,
  StepStatus,
  type Lane,
  type Mode,
  type StepKind,
} from "@media/schema";
import { describe, expect, test } from "vitest";
import {
  InvalidTransitionError,
  barred,
  currentStep,
  canMove,
  hasJob,
  LANE_OF,
  jobPriority,
  needsJob,
  STEP_NEEDS,
  stepsAfter,
  stepsBefore,
  stepsOf,
  retryDecision,
  transition,
  type StepEvent,
  type Transition,
} from "../src/domain/index.js";

describe("FR-PL-4 effective mode, every combination", () => {
  const modes: (Mode | null | undefined)[] = [
    "manual",
    "auto",
    null,
    undefined,
  ];
  for (const globalAuto of [true, false])
    for (const stepOverride of modes)
      for (const channelDefault of modes) {
        const expected = globalAuto
          ? "auto"
          : (stepOverride ?? channelDefault ?? "manual");
        test(`global=${globalAuto} override=${stepOverride} channel=${channelDefault} → ${expected}`, () => {
          expect(
            effectiveMode({ globalAuto, stepOverride, channelDefault }),
          ).toBe(expected);
        });
      }
  test("FR-PL-12: global auto does not pass the final a set hour promised to keep", () => {
    const own = (stepOverride: "manual" | "auto" | null) =>
      effectiveMode({
        globalAuto: true,
        stepOverride,
        channelDefault: "auto",
        finalOfSetHour: true,
      });
    expect(own("manual")).toBe("manual");
    expect(own("auto")).toBe("auto");
    expect(own(null)).toBe("auto");
  });
  test("spot checks of the rule's precedence", () => {
    expect(
      effectiveMode({
        globalAuto: true,
        stepOverride: "manual",
        channelDefault: "manual",
      }),
    ).toBe("auto");
    expect(
      effectiveMode({
        globalAuto: false,
        stepOverride: "manual",
        channelDefault: "auto",
      }),
    ).toBe("manual");
    expect(
      effectiveMode({
        globalAuto: false,
        stepOverride: null,
        channelDefault: "auto",
      }),
    ).toBe("auto");
    expect(
      effectiveMode({
        globalAuto: false,
        stepOverride: null,
        channelDefault: null,
      }),
    ).toBe("manual");
  });
});

describe("pipeline order (FR-PL-1)", () => {
  test("what each step needs, directly or not, and what needs it", () => {
    expect(stepsBefore("topic")).toEqual([]);
    expect(stepsBefore("voice")).toEqual(["topic", "research", "script"]);
    expect(stepsBefore("publish_pack")).toEqual(STEP_KINDS.slice(0, -1));
    // A new storyboard does not touch the voice, nor a new voice the storyboard.
    expect(stepsAfter("storyboard")).toEqual([
      "preview",
      "thumbnail",
      "final",
      "publish_pack",
    ]);
    expect(stepsAfter("voice")).toEqual(["preview", "final", "publish_pack"]);
    expect(stepsAfter("script")).toEqual(ALL_STEP_KINDS.slice(3));
    expect(stepsAfter("publish_pack")).toEqual([]);
  });
  test("every step comes after all it needs, so one pass in order is enough", () => {
    for (const kind of STEP_KINDS)
      for (const k of STEP_NEEDS[kind])
        expect(STEP_KINDS.indexOf(k)).toBeLessThan(STEP_KINDS.indexOf(kind));
  });
  test("a video can move when a step that is missing or stale has all it needs, or all is approved", () => {
    const video = (over: Partial<Record<StepKind, StepStatus | null>>) =>
      STEP_KINDS.flatMap((kind) => {
        const status = kind in over ? over[kind] : "approved";
        return status ? [{ kind, version: 1, status }] : [];
      });
    const last = { preview: null, final: null, publish_pack: null };
    expect(canMove(video({}))).toBe(true);
    expect(canMove(video({ publish_pack: "waiting_owner" }))).toBe(false);
    expect(canMove(video({ ...last }))).toBe(true);
    expect(canMove(video({ ...last, voice: "running" }))).toBe(false);
    expect(
      canMove(video({ ...last, storyboard: "running", voice: null })),
    ).toBe(true);
    expect(
      canMove(video({ storyboard: "waiting_owner", voice: "stale" })),
    ).toBe(true);
    expect(canMove(video({ script: "running", voice: "stale" }))).toBe(false);
  });
  test("a video past its final before the thumbnail step goes on without one, until a new storyboard (V12-99)", () => {
    const at = (minute: number) => new Date(Date.UTC(2026, 11, 27, 9, minute));
    const row = (
      kind: StepKind,
      minute: number,
      status: StepStatus = "approved",
      keepable = false,
    ) => ({ kind, status, keepable, createdAt: at(minute) });
    const without = STEP_KINDS.filter((k) => k !== "thumbnail");
    const board = row("storyboard", 1);
    expect(stepsOf([])).toBe(STEP_KINDS);
    expect(stepsOf([board, row("final", 2, "waiting_owner")])).toBe(STEP_KINDS);
    // Before its final is approved, or once it has the step, it is as any other.
    expect(
      stepsOf([board, row("thumbnail", 2, "failed"), row("final", 3)]),
    ).toBe(STEP_KINDS);
    for (const final of [row("final", 2), row("final", 2, "stale", true)]) {
      expect(stepsOf([board, final])).toEqual(without);
      // Also when another final is being made.
      expect(stepsOf([board, final, row("final", 3, "running")])).toEqual(
        without,
      );
      expect(stepsOf([board, final, row("storyboard", 3)])).toBe(STEP_KINDS);
    }
    const steps = without.map((kind) => ({
      kind,
      version: 1,
      status: "approved" as const,
    }));
    expect(canMove(steps, without)).toBe(true);
    const waits = steps.map((s) =>
      s.kind === "publish_pack"
        ? { ...s, status: "waiting_owner" as const }
        : s,
    );
    expect(canMove(waits, without)).toBe(false);
    expect(canMove(steps.slice(0, -1), without)).toBe(true);
  });
  test("the topic is a gate with no job; every other step has one", () => {
    const withJob = STEP_KINDS.filter(hasJob);
    expect(withJob).toEqual([
      "research",
      "script",
      "storyboard",
      "voice",
      "preview",
      "thumbnail",
      "final",
      "publish_pack",
    ] satisfies StepKind[]);
  });
});

describe("the queue's order (TRD §7): finish a video before starting the next", () => {
  test("a voice test, then the short jobs, then the steps, the later one first", () => {
    const order = JobKind.options.toSorted(
      (a, b) => jobPriority(b) - jobPriority(a),
    );
    expect(order[0]).toBe("voice_test");
    expect(order.slice(1, 3).toSorted((a, b) => a.localeCompare(b))).toEqual([
      "style",
      "trend_scan",
    ]);
    expect(order.at(-1)).toBe("pictures");
    expect(
      order
        .slice(3, -1)
        .filter((kind) => !["drawing", "thumbnail"].includes(kind)),
    ).toEqual(
      STEP_KINDS.filter((k) => hasJob(k) && k !== "thumbnail").toReversed(),
    );
  });
  test("a thumbnail goes after the preview it is made beside, before a new storyboard (V12-99)", () => {
    const rank = jobPriority("thumbnail");
    expect(rank).toBeLessThan(jobPriority("preview"));
    expect(rank).toBeGreaterThan(jobPriority("storyboard"));
  });
  test("a drawing finishes a storyboard: before a new one, after what is further on (V12-62)", () => {
    const rank = jobPriority("drawing");
    expect(rank).toBeGreaterThan(jobPriority("storyboard"));
    expect(rank).toBeLessThan(jobPriority("preview"));
    expect(Number.isInteger(rank)).toBe(true);
  });
});

describe("the lanes (TRD §7, ADR-M17)", () => {
  const labels = JobKind.options.map((kind) => ({
    label: hasJob(kind as never) ? `${kind}/c1` : kind,
    active: false,
  }));
  const open = (
    lane: Lane | undefined,
    limited: boolean,
    draws = true,
    measures = true,
  ) => {
    const no = barred(
      labels,
      lane,
      limited,
      draws,
      false,
      true,
      false,
      measures,
    );
    return labels
      .map((l) => l.label.split("/")[0])
      .filter((_, i) => !no.includes(labels[i]!.label));
  };

  test("each kind is in one lane, and a worker that names none takes all", () => {
    expect(open("voice", false)).toEqual(["voice", "voice_test"]);
    expect(open("render", false)).toEqual(["final"]);
    expect(open("ai", false)).toEqual(
      JobKind.options.filter((kind) => LANE_OF[kind] === "ai"),
    );
    expect(open(undefined, false)).toEqual(
      JobKind.options.filter((k) => k !== "pictures"),
    );
  });
  test("a thumbnail waits while the step is off, or for a worker that makes them (V12-99)", () => {
    const thumbnail = [{ label: "thumbnail/c1", active: false }];
    for (const lane of ["ai", undefined] as const) {
      expect(barred(thumbnail, lane, false, true)).toEqual(["thumbnail/c1"]);
      expect(barred(thumbnail, lane, false, true, true, true)).toEqual([]);
    }
  });
  test("a thumbnail that is only drawn again waits for no agent and no other video (V12-99)", () => {
    const redraw = "thumbnail/c1/redraw";
    const at = (active: boolean, lane: Lane, limited = true) =>
      barred(
        [
          { label: "thumbnail/c1", active: true },
          { label: redraw, active },
        ],
        lane,
        limited,
        true,
        true,
        true,
      );
    for (const active of [true, false])
      expect(at(active, "ai")).toEqual(["thumbnail/c1"]);
    expect(at(false, "render")).toContain(redraw);
  });
  test("a pack with a chosen cover waits for a worker that takes one; another does not (V12-99)", () => {
    const old = "publish_pack/c1/kept";
    const kept = (limited: boolean, covers: boolean) =>
      barred(
        [{ label: old, active: false }],
        "ai",
        limited,
        true,
        true,
        true,
        covers,
      );
    // No agent writes it, so their limit does not hold it.
    expect(kept(true, true)).toEqual([]);
    expect(kept(false, false)).toEqual([old]);
    const packs = ["publish_pack/c1", "publish_pack/c1/cover"].map((label) => ({
      label,
      active: false,
    }));
    const no = (limited: boolean, covers: boolean) =>
      barred(packs, "ai", limited, true, true, true, covers);
    expect(no(false, false)).toEqual(["publish_pack/c1/cover"]);
    expect(no(false, true)).toEqual([]);
    expect(no(true, true)).toHaveLength(2);
  });
  test("an older worker gets no drawing, whatever it asks for (V12-62)", () => {
    for (const lane of ["ai", undefined] as const)
      expect(open(lane, false, false)).toEqual(
        open(lane, false).filter((kind) => kind !== "drawing"),
      );
  });
  test("a worker that does not measure films makes none (V14-7)", () => {
    expect(open("render", false, true, false)).toEqual([]);
    expect(open(undefined, false, true, false)).toEqual(
      open(undefined, false).filter((kind) => kind !== "final"),
    );
  });
  test("with every agent limited, only the AI lane stands still", () => {
    expect(open("ai", true)).toEqual([]);
    expect(open(undefined, true)).toEqual(["voice", "final", "voice_test"]);
  });
  test("one script, storyboard, preview and thumbnail at a time in a channel; the rest, drawings too, side by side", () => {
    const active = JobKind.options.map((kind) => ({
      label: `${kind}/c1`,
      active: true,
    }));
    expect(barred(active, undefined, false, true, false, true)).toEqual([
      "script/c1",
      "storyboard/c1",
      "preview/c1",
      "final/c1",
      "pictures/c1",
      "thumbnail/c1",
    ]);
  });
  test("pictures wait for a voice and any final, never the reverse (FR-RD-2)", () => {
    const pictures = { label: "pictures", active: false };
    const blocked = (label: string, active = true) =>
      barred(
        [{ label, active }, pictures],
        undefined,
        false,
        true,
        true,
        false,
        false,
        true,
      );
    expect(blocked("voice/c")).toEqual(["pictures"]);
    expect(blocked("voice_test")).toEqual(["pictures"]);
    expect(blocked("voice/c", false)).toEqual([]);
    expect(blocked("preview/c")).toEqual(["preview/c"]);
    expect(blocked("final/c", false)).toEqual(["pictures"]);
    expect(blocked("final/c")).toEqual(["final/c", "pictures"]);
    expect(
      barred(
        [
          { ...pictures, active: true },
          { label: "voice/c", active: false },
          { label: "final/c", active: false },
        ],
        undefined,
        false,
        true,
        true,
        false,
        false,
        true,
      ),
    ).toEqual(["pictures", "final/c"]);
    expect(barred([pictures], "render", false, true)).toEqual(["pictures"]);
    expect(barred([pictures], "render", false, true, true)).toEqual([]);
  });
  test("a job that is about nothing any more is let through, to be dropped", () => {
    const gone = [{ label: "gone", active: true }];
    expect(barred(gone, "ai", true, false)).toEqual([]);
  });
});

describe("retries (TRD §6): 2 automatic retries with exponential backoff", () => {
  test("first and second failures retry, doubling the delay; the third fails", () => {
    expect(retryDecision(1)).toEqual({ retry: true, delayMs: 30_000 });
    expect(retryDecision(2)).toEqual({ retry: true, delayMs: 60_000 });
    expect(retryDecision(3)).toEqual({ retry: false });
  });
  test("a failure that cannot fix itself is never retried", () => {
    expect(retryDecision(1, true)).toEqual({ retry: false });
  });
  test("rejects a nonsense count", () => {
    expect(() => retryDecision(0)).toThrow(RangeError);
    expect(() => retryDecision(1.5)).toThrow(RangeError);
  });
});

describe("step state machine (TRD §6), every status × event", () => {
  const events: StepEvent[] = [
    { type: "queued" },
    { type: "completed", mode: "manual" },
    { type: "completed", mode: "auto" },
    { type: "failed", retry: true },
    { type: "failed", retry: false },
    { type: "usage_limited" },
    { type: "usage_reset" },
    { type: "approve" },
    { type: "edit" },
    { type: "choose" },
    { type: "title_card" },
    { type: "regenerate" },
    { type: "reopen" },
    { type: "reject" },
    { type: "cancel" },
    { type: "retry" },
    { type: "upstream_approved" },
    { type: "rerun" },
    { type: "unchanged" },
  ];
  const key = (e: StepEvent) =>
    "mode" in e
      ? `${e.type}:${e.mode}`
      : "retry" in e
        ? `${e.type}:${e.retry}`
        : e.type;

  const saved: Transition = {
    to: "approved",
    saveEditAsVersion: true,
    staleDownstream: true,
  };
  // The whole table. Any pair missing here must throw.
  const expected: Record<string, Record<string, Transition>> = {
    pending: {
      queued: { to: "running" },
      upstream_approved: { to: "pending" },
    },
    running: {
      "completed:manual": { to: "waiting_owner" },
      "completed:auto": { to: "approved", staleDownstream: true },
      "failed:true": { to: "running", requeue: true },
      "failed:false": { to: "failed" },
      usage_limited: { to: "paused_usage_limit" },
      cancel: { to: "failed" },
      upstream_approved: { to: "stale" },
    },
    paused_usage_limit: {
      usage_reset: { to: "running", requeue: true },
      cancel: { to: "failed" },
      upstream_approved: { to: "stale" },
    },
    waiting_owner: {
      approve: { to: "approved", staleDownstream: true },
      edit: { to: "approved", saveEditAsVersion: true, staleDownstream: true },
      choose: saved,
      regenerate: { to: "pending", newVersion: true },
      reject: { to: "waiting_owner", rejectVideo: true },
      upstream_approved: { to: "stale" },
    },
    failed: {
      choose: saved,
      title_card: saved,
      retry: { to: "pending", newVersion: true },
      reject: { to: "failed", rejectVideo: true },
      upstream_approved: { to: "stale" },
    },
    approved: {
      reopen: { to: "waiting_owner" },
      upstream_approved: { to: "stale", keepable: true },
      choose: saved,
      // FR-PL-6: the owner revises an approved step.
      edit: { to: "approved", saveEditAsVersion: true, staleDownstream: true },
      regenerate: { to: "pending", newVersion: true },
    },
    stale: {
      // FR-PL-6: nothing it uses changed. Not a new version: nothing after it goes stale.
      unchanged: { to: "approved" },
      choose: saved,
      rerun: { to: "pending", newVersion: true },
      upstream_approved: { to: "stale" },
    },
  };

  test("the table covers every status", () => {
    expect(Object.keys(expected).sort()).toEqual(
      [...StepStatus.options].sort(),
    );
  });

  for (const from of StepStatus.options)
    for (const event of events) {
      const want = expected[from]![key(event)];
      test(`${from} + ${key(event)} → ${want ? want.to : "invalid"}`, () => {
        if (want) expect(transition(from, event)).toEqual(want);
        else {
          expect(() => transition(from, event)).toThrow(InvalidTransitionError);
          expect(() => transition(from, event)).toThrow(
            `no transition from "${from}" on "${event.type}"`,
          );
        }
      });
    }
});

test("a step has a job from its start to its result (V12-49)", () => {
  expect(StepStatus.options.filter(needsJob).sort()).toEqual([
    "paused_usage_limit",
    "pending",
    "running",
  ]);
});

describe("FR-UI-3 the step a video is at", () => {
  const s = (kind: StepKind, version: number, status: StepStatus) => ({
    kind,
    version,
    status,
  });
  test("the first step whose latest version is not approved, in any order", () => {
    expect(
      currentStep([
        s("script", 1, "waiting_owner"),
        s("research", 2, "approved"),
        s("research", 1, "failed"),
        s("topic", 1, "approved"),
      ]),
    ).toEqual(s("script", 1, "waiting_owner"));
    expect(
      currentStep([s("topic", 1, "approved"), s("research", 1, "failed")]),
    ).toEqual(s("research", 1, "failed"));
  });
  test("with two steps open at once, the one that waits for the owner", () => {
    const at = (
      storyboard: StepStatus,
      voice: StepStatus,
      script: StepStatus = "approved",
    ) =>
      currentStep([
        s("topic", 1, "approved"),
        s("research", 1, "approved"),
        s("script", 1, script),
        s("storyboard", 1, storyboard),
        s("voice", 1, voice),
      ])!.kind;
    expect(at("running", "waiting_owner")).toBe("voice");
    expect(at("running", "failed")).toBe("voice");
    // A storyboard the owner stopped does not hide a voice that waits.
    expect(at("failed", "waiting_owner")).toBe("voice");
    expect(at("failed", "running")).toBe("storyboard");
    expect(at("running", "running")).toBe("storyboard");
    expect(at("waiting_owner", "waiting_owner")).toBe("storyboard");
    expect(at("approved", "paused_usage_limit")).toBe("voice");
    // The script is made again: what waits after it may go stale.
    expect(at("approved", "waiting_owner", "running")).toBe("script");
  });
  test("the last one when all are approved; none for no steps", () => {
    expect(
      currentStep([s("research", 1, "approved"), s("topic", 1, "approved")]),
    ).toEqual(s("research", 1, "approved"));
    expect(currentStep([])).toBeUndefined();
  });
});
