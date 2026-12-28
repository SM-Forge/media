import {
  PROBE_INTERVAL,
  CLAUDE_PROBE_HEADER,
  LIMIT_INTERVAL,
  type AiLimits,
} from "@media/schema";
import { expect, test, vi } from "vitest";
import {
  INITIAL_COSTS,
  stillUsedUp,
  videoFits,
  type Budget,
} from "../src/ai-limits/decision.js";
import { AiLimitService } from "../src/ai-limits/service.js";
import { buildServer } from "../src/index.js";
import { runMigrations } from "../src/db/migrate.js";
import { autopilot, aiUsage, channel, video, event } from "../src/db/schema.js";
import { JobQueue } from "../src/jobs/queue.js";
import { JobService } from "../src/jobs/service.js";
import { freshDatabase } from "./helpers/db.js";
import { channelInput } from "./helpers/fixtures.js";

const now = Date.now();
const reset = now + 3600000;
const weekReset = now + 86400000;
function reading(used = 10, week = 8, at = now) {
  return {
    at,
    fiveHours: { used, reset },
    week: { used: week, reset: weekReset },
  };
}
const limits = (first = reading(), second = reading()): AiLimits => ({
  checkedAt: first.at,
  "claude-cli": first,
  "codex-cli": second,
});
const budget = (values: AiLimits | null): Budget => ({
  limits: values,
  costs: INITIAL_COSTS,
  weekShare: 70,
  pausedUntil: null,
});
test("V14-3: a whole video including thumbnail, channel order, weekly share and both resets", () => {
  const fits = budget(limits(reading(79, 68), reading(71, 66)));
  expect(videoFits(fits, now)).toEqual({ reason: "fits", agent: "claude-cli" });
  expect(videoFits(fits, now, 70, ["codex-cli", "claude-cli"])).toMatchObject({
    agent: "codex-cli",
  });
  expect(videoFits(budget(limits(reading(80))), now)).toEqual({
    reason: "only fits",
    agent: "codex-cli",
  });
  expect(
    videoFits(budget(limits(reading(100), reading(100, 100))), now),
  ).toEqual({ reason: "from", from: reset });
  expect(videoFits(fits, now, 69)).toEqual({ reason: "from", from: weekReset });
  expect(videoFits(fits, now, 1)).toEqual({ reason: "over budget" });
  expect(videoFits({ ...fits, pausedUntil: reset }, now)).toEqual({
    reason: "from",
    from: reset,
  });
});
test("V14-9: for who only looks, an old reading that said “used up” holds until its reset", () => {
  const cost = INITIAL_COSTS["claude-cli"];
  const still = (r: ReturnType<typeof reading> | null, at: number) =>
    stillUsedUp(r, cost, 70, at);
  const later = now + 50 * 60_000;
  expect(still(reading(90), later)).toMatchObject({
    ...{ at: later, fiveHours: { used: 90, reset } },
  });
  // The five hours began anew, the week did not.
  expect(still(reading(90, 69), reset)).toEqual({
    ...{ at: reset, fiveHours: { used: 0, reset: null } },
    week: { used: 69, reset: weekReset },
  });
  expect(still(reading(90), reset)).toBeNull();
  // It had room: how much is left now, nobody knows.
  expect(still(reading(50), later)).toBeNull();
  expect(still(null, later)).toBeNull();
  expect(still(reading(90), now - 1)).toBeNull();
});
test("unknown, expired, changed, future and old readings cannot authorise an automatic start", () => {
  for (const r of [
    null,
    { ...limits(), "codex-cli": null },
    limits(reading(-1)),
    limits(reading(101)),
    limits(reading(5, 2, now + 1)),
    limits(reading(5, 2, now - PROBE_INTERVAL)),
    limits({ ...reading(), week: { used: 1, reset: now } }),
  ]) {
    expect(videoFits(budget(r), now)).toEqual({ reason: "not known" });
  }
});
test("TC-4: demand through claims, numbers only, across Studio restarts", async () => {
  const fresh = await freshDatabase();
  const { db } = fresh.database;
  const queue = new JobQueue(fresh.url);
  const jobs = new JobService(db, queue);
  const monitor = new AiLimitService(db);
  const app = buildServer({
    db,
    jobs,
    aiLimits: monitor,
    workerToken: "fixture",
    claimWaitMs: 1,
  });
  try {
    await runMigrations(fresh.database);
    await jobs.start();
    const claim = (report?: unknown) =>
      app.inject({
        method: "POST",
        url: "/api/worker/jobs/claim",
        headers: { authorization: "Bearer fixture" },
        payload: { worker: { runtime: "macos-gpu" }, limits: report },
      });
    const header = "x-read-ai-limits";
    expect((await claim()).headers[header]).toBeUndefined();
    expect((await app.inject("/api/ai-limits")).json().limits).toBeNull();
    const plain = (await claim()).headers;
    expect(plain[header]).toBe("1");
    expect(plain[CLAUDE_PROBE_HEADER]).toBeUndefined();
    await monitor.planningBudget();
    expect((await claim()).headers[CLAUDE_PROBE_HEADER]).toBe("1");
    expect((await claim()).headers[CLAUDE_PROBE_HEADER]).toBeUndefined();
    const report = {
      ...limits(),
      account: "discard",
      "codex-cli": { ...reading(), name: "discard" },
    };
    expect((await claim(report)).statusCode).toBe(204);
    await vi.waitFor(async () =>
      expect((await app.inject("/api/ai-limits")).json().limits).toEqual(
        limits(),
      ),
    );
    expect((await claim()).headers[header]).toBeUndefined();
    const service = new AiLimitService(db);
    expect((await service.budget()).limits).toEqual(limits());
    await service.report({
      "codex-cli": reading(3, 4, now - 1),
      checkedAt: now - 1,
    });
    expect((await db.select().from(aiUsage)).length).toBe(1);
    service.finished(now + LIMIT_INTERVAL);
    expect(service.wanted(now + LIMIT_INTERVAL)).toBe(true);
    expect(service.wanted(now + 2 * LIMIT_INTERVAL)).toBe(false);
    const later = (await service.budget(now + 2 * LIMIT_INTERVAL)).limits;
    expect(later?.["claude-cli"]).toEqual(reading());
    expect(later?.["codex-cli"]).toBeNull();
  } finally {
    await app.close();
    await queue.stop();
    await fresh.drop();
  }
}, 60000);
test("three clean video measurements correct the estimate despite a concurrent spike", async () => {
  const fresh = await freshDatabase();
  try {
    await runMigrations(fresh.database);
    const { db } = fresh.database;
    const service = new AiLimitService(db, false);
    const [ch] = await db.insert(channel).values(channelInput()).returning();
    for (const [i, cost] of [15, 69, 16].entries()) {
      const start = now - (3 - i) * 1200000;
      const end = start + 600000;
      const [film] = await db
        .insert(video)
        .values({
          channelId: ch!.id,
          title: "Test",
          topic: { type: "text", text: "test" },
        })
        .returning();
      const row = { videoId: film!.id, actor: "worker" as const };
      await db.insert(event).values([
        {
          ...row,
          at: new Date(start),
          type: "job_started",
          stepKind: "research",
        },
        {
          ...row,
          at: new Date(end),
          type: "gate_opened",
          stepKind: "publish_pack",
          agent: "claude-cli",
        },
      ]);
      await service.report(limits(reading(1, 1, start - 1000)), start);
      await service.report(
        {
          checkedAt: end + 1000,
          "claude-cli": reading(cost + 1, 4, end - 1000),
        },
        end + 2000,
      );
    }
    const { costs } = await service.budget(now);
    expect(costs["claude-cli"]).toEqual({ fiveHours: 16, week: 3 });
    expect(costs["codex-cli"]).toEqual(INITIAL_COSTS["codex-cli"]);
  } finally {
    await fresh.drop();
  }
}, 60000);

test("V14-3: independent clocks, configured share, durable probe cooldown and exhaustion", async () => {
  const fresh = await freshDatabase();
  try {
    await runMigrations(fresh.database);
    const { db } = fresh.database;
    await db.insert(autopilot).values({ weekShare: 40 });
    const monitor = new AiLimitService(db, false);
    const first = await monitor.planningBudget(now);
    expect(first.weekShare).toBe(40);
    expect(await monitor.takeProbe(now)).toBe(true);
    const restart = new AiLimitService(db, false);
    await restart.planningBudget(now + 1);
    expect(await restart.takeProbe(now + 1)).toBe(false);

    await restart.report({ checkedAt: now, "claude-cli": reading(100) }, now);
    const budget = await restart.planningBudget(now + 1000);
    expect(budget.limits?.["claude-cli"]?.fiveHours.used).toBe(100);
    expect(restart.wanted(now + 1000)).toBe(true);
    expect(await restart.takeProbe(now + 1000)).toBe(false);
    const later = new AiLimitService(db, false);
    await later.planningBudget(now + PROBE_INTERVAL);
    expect(await later.takeProbe(now + PROBE_INTERVAL)).toBe(false);
    await later.planningBudget(reset);
    expect(await later.takeProbe(reset)).toBe(true);
    expect(
      videoFits(
        { ...budget, limits: limits(reading(4, 39), reading(4, 38)) },
        now,
      ),
    ).toEqual({ reason: "from", from: weekReset });
  } finally {
    await fresh.drop();
  }
}, 60000);
