import {
  effectiveMode,
  JobKind,
  STEP_KINDS,
  StepStatus,
  type Mode,
  type StepKind,
} from "@media/schema";
import { describe, expect, test } from "vitest";
import {
  InvalidTransitionError,
  currentStep,
  downstreamOf,
  hasJob,
  jobPriority,
  needsJob,
  nextStep,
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
  test("next and downstream steps", () => {
    expect(nextStep("topic")).toBe("research");
    expect(nextStep("preview")).toBe("final");
    expect(nextStep("publish_pack")).toBeNull();
    expect(downstreamOf("storyboard")).toEqual([
      "voice",
      "preview",
      "final",
      "publish_pack",
    ]);
    expect(downstreamOf("publish_pack")).toEqual([]);
  });
  test("the topic is a gate with no job; every other step has one", () => {
    const withJob = STEP_KINDS.filter(hasJob);
    expect(withJob).toEqual([
      "research",
      "script",
      "storyboard",
      "voice",
      "preview",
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
    expect(order.slice(3)).toEqual(
      STEP_KINDS.filter((kind) => hasJob(kind)).toReversed(),
    );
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
    { type: "regenerate" },
    { type: "reject" },
    { type: "cancel" },
    { type: "retry" },
    { type: "upstream_approved" },
    { type: "rerun" },
  ];
  const key = (e: StepEvent) =>
    "mode" in e
      ? `${e.type}:${e.mode}`
      : "retry" in e
        ? `${e.type}:${e.retry}`
        : e.type;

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
      regenerate: { to: "pending", newVersion: true },
      reject: { to: "waiting_owner", rejectVideo: true },
      upstream_approved: { to: "stale" },
    },
    failed: {
      retry: { to: "pending", newVersion: true },
      reject: { to: "failed", rejectVideo: true },
      upstream_approved: { to: "stale" },
    },
    approved: {
      upstream_approved: { to: "stale" },
      // FR-PL-6: the owner revises an approved step.
      edit: { to: "approved", saveEditAsVersion: true, staleDownstream: true },
      regenerate: { to: "pending", newVersion: true },
    },
    stale: {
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
  test("the last one when all are approved; none for no steps", () => {
    expect(
      currentStep([s("research", 1, "approved"), s("topic", 1, "approved")]),
    ).toEqual(s("research", 1, "approved"));
    expect(currentStep([])).toBeUndefined();
  });
});
