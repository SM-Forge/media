import { CLAUDE_PROBE_HEADER, type WorkerInfo } from "@media/schema";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { onServer, studioStatus, workerSeen } from "../src/activity/runs.js";
import { AiLimitService } from "../src/ai-limits/service.js";
import { autopilotDay } from "../src/autopilot/day.js";
import { aiProbe, aiUsage, postingRun, worker } from "../src/db/schema.js";
import { buildServer } from "../src/index.js";
import type { JobService } from "../src/jobs/service.js";
import { plannerWorld } from "./helpers/planner-world.js";

// POC-7 (#420): the Autopilot works when the worker is a Linux container. A
// server's clock runs in UTC, so this file does too, wherever it is run.
process.env.TZ = "UTC";

const world = plannerWorld();
const { db, planner, add, starts } = world;
const HOUR = 3_600_000;

beforeEach(async () => {
  await db().delete(aiUsage);
  await db().delete(aiProbe);
  await db().delete(worker);
  await db().delete(postingRun);
});
afterEach(() => vi.useRealTimers());

const linux = { runtime: "linux-cpu" } as const;
const mac = { runtime: "macos-gpu" } as const;
const both = { "claude-cli": true, "codex-cli": true };
const none = { "claude-cli": false, "codex-cli": false };

/** A Studio with its real limit service; a claim finds no job. */
function studio() {
  // The claim and the readings go by the test's clock; timers stay real.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(world.now);
  const monitor = new AiLimitService(db());
  // Of the queue only the claim is used here; the rest is wired and unused.
  const jobs = new Proxy(
    {
      claim: async ({ worker: info }: { worker?: WorkerInfo }) => {
        await workerSeen(db(), info);
      },
    },
    {
      get: (its, name) =>
        name in its ? its[name as "claim"] : () => undefined,
    },
  ) as unknown as JobService;
  const app = buildServer({
    db: db(),
    jobs,
    aiLimits: monitor,
    workerToken: "fixture",
  });
  const claim = async (info: object, limits?: object) => {
    const answer = await app.inject({
      method: "POST",
      url: "/api/worker/jobs/claim",
      headers: { authorization: "Bearer fixture" },
      payload: { worker: info, limits },
    });
    expect(answer.statusCode).toBe(204);
    return {
      reads: answer.headers["x-read-ai-limits"] === "1",
      probes: answer.headers[CLAUDE_PROBE_HEADER] === "1",
    };
  };
  const pass = () =>
    planner({ budget: (now) => monitor.planningBudget(now) }).run();
  return { app, claim, pass };
}
const reading = () => ({
  at: world.now,
  fiveHours: { used: 0, reset: world.now + HOUR },
  week: { used: 0, reset: null },
});
const report = () => ({
  checkedAt: world.now,
  "claude-cli": reading(),
  "codex-cli": reading(),
});
const stored = async () => (await db().select().from(aiUsage))[0]?.limits;

/** A pass asks for readings, the worker is asked and answers, a pass acts. */
async function round(info: object) {
  await add("poc");
  const its = studio();
  await its.pass();
  expect(await starts()).toHaveLength(0);
  const asked = await its.claim(info);
  await its.claim(info, report());
  // The report is stored without the claim waiting for it.
  await new Promise((r) => setTimeout(r, 200));
  await its.pass();
  return { asked, its };
}

describe("who has the logins is asked for the limits", () => {
  test.each([
    ["a Linux worker with the logins", { ...linux, logins: both }],
    ["a Mac worker from before", mac],
    ["a Mac worker with the logins", { ...mac, logins: both }],
  ])("%s: the planner starts a video", async (_, info) => {
    const { asked, its } = await round(info);
    expect(asked).toEqual({ reads: true, probes: true });
    expect(await starts()).toHaveLength(1);
    await its.app.close();
  });

  test.each([
    ["a Linux worker without logins", { ...linux, logins: none }],
    ["a Linux worker from before", linux],
    ["a Mac worker that is signed out", { ...mac, logins: none }],
  ])("%s: nothing starts, and it says why", async (_, info) => {
    const { asked, its } = await round(info);
    expect(asked).toEqual({ reads: false, probes: false });
    expect(await starts()).toHaveLength(0);
    expect(await db().$count(aiUsage)).toBe(0);
    world.now += 24 * HOUR;
    vi.setSystemTime(world.now);
    await its.pass();
    expect(await world.empty()).toContainEqual([
      "2027-03-09T12:00",
      "limits_unknown",
    ]);
    await its.app.close();
  });

  test.each([
    ["claude-cli", "codex-cli", { reads: false, probes: true }],
    ["codex-cli", "claude-cli", { reads: true, probes: false }],
  ] as const)("only the login of %s", async (has, hasNot, expected) => {
    const info = { ...linux, logins: { [has]: true, [hasNot]: false } };
    const { asked, its } = await round(info);
    expect(asked).toEqual(expected);
    expect(await stored()).toHaveProperty(has);
    expect(await stored()).not.toHaveProperty(hasNot);
    await its.app.close();
  });

  test("a login that appears, or goes, counts from the next claim", async () => {
    await add("poc");
    const its = studio();
    await its.pass();
    expect(await its.claim({ ...linux, logins: none })).toEqual({
      reads: false,
      probes: false,
    });
    expect(await its.claim({ ...linux, logins: both })).toEqual({
      reads: true,
      probes: true,
    });
    await its.claim({ ...linux, logins: none }, report());
    expect(await db().$count(aiUsage)).toBe(0);
    await its.app.close();
  });
});

test("the Autopilot's hours and the night start are the channel's, the clock being UTC", async () => {
  expect(new Date().getTimezoneOffset()).toBe(0);
  const id = await add("paris", "Europe/Paris");
  // 12:00 in Paris is 11:00 here; it is made from 20:00 there, the night before.
  world.now = Date.parse("2027-03-08T18:59:00Z");
  await planner().run();
  expect(await starts()).toHaveLength(0);
  world.now = Date.parse("2027-03-08T19:00:00Z");
  await planner().run();
  const [started] = await starts();
  expect(started?.channelId).toBe(id);
  const lines = await world.lines();
  expect(lines.find((l) => l.kind === "video_started")?.hour).toEqual(
    new Date("2027-03-09T11:00:00Z"),
  );
});

test("the worker last heard from says whether the words are a server's", async () => {
  await add("away");
  const now = world.now;
  await db()
    .insert(postingRun)
    .values({
      seenAt: new Date(now),
      awayFrom: new Date(now - 3 * HOUR),
      awayTo: new Date(now - HOUR),
    });
  const note = async () =>
    (await autopilotDay(db(), { now, budget: world.budget() })).notes.find(
      (n) => n.kind === "asleep",
    )!;
  const seen = async (info: WorkerInfo | undefined, at: number) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(at);
    await workerSeen(db(), info);
    vi.useRealTimers();
  };
  const asMac = async () => {
    expect(await onServer(db())).toBe(false);
    expect(await studioStatus(db())).not.toHaveProperty("server");
    expect((await note()).title).toBe("The Studio was asleep or off");
    expect((await note()).text).toContain(
      "Keep the Mac open and plugged in at night.",
    );
  };
  await asMac();
  await seen(mac, now - 2 * HOUR);
  await seen(undefined, now);
  await asMac();
  await seen(linux, now - HOUR);
  expect(await studioStatus(db())).toMatchObject({ server: true });
  expect((await note()).title).toBe("The Studio was off");
  expect((await note()).text).not.toMatch(/Mac|sleep|awake/);
  await seen(mac, now);
  await asMac();
});
