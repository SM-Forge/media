import { and, eq, gt } from "drizzle-orm";
import { expect, test, vi } from "vitest";
import { AiLimitService } from "../src/ai-limits/service.js";
import { DAY, week } from "../src/autopilot/plan.js";
import { AutopilotService } from "../src/autopilot/service.js";
import { autopilotForAll } from "../src/autopilot/settings.js";
import { ownerZone } from "../src/autopilot/start.js";
import { previewWeek } from "../src/autopilot/week.js";
import { CalendarService } from "../src/calendar/service.js";
import { ChannelService } from "../src/channels/service.js";
import {
  account,
  autopilotChannel,
  autopilotDecision,
  autopilotStart,
  channel,
  channelPosting,
  post,
  settings,
  video,
} from "../src/db/schema.js";
import { dayIn } from "../src/domain/autopilot.js";
import { isQuiet, tellingOf } from "../src/domain/one-yes.js";
import { hoursBetween, instantOf, wallClock } from "../src/domain/posting.js";
import { ConflictError } from "../src/errors.js";
import { PostingService } from "../src/posting/service.js";
import { autopilotSettings } from "@media/schema";
import { stateOf } from "../src/autopilot/settings.js";
import { hours, ideas, plannerWorld } from "./helpers/planner-world.js";

// Six weeks of a dense simulation (FR-AP-2 to FR-AP-6, ADR-M28): a look every
// 45 to 60 minutes, whatever the owner does in between, sleeps, two looks at
// once, films that finish, fail or never finish. After every step the
// guarantees are read from the database, by rules written here a second time.
// SIM_SEEDS=1,2,3 runs others: spring with an odd seed, autumn with an even one.
const world = plannerWorld();
const { db, planner } = world;
const HOUR = 3600000;
const ZONES = [
  "Europe/Paris",
  "America/New_York",
  "Australia/Sydney",
  "Asia/Tokyo",
];
const seeds = (process.env.SIM_SEEDS ?? "417").split(",").map(Number);

async function snapshot() {
  const [rows, accounts, posts, [global], answers, starts, all, zone] =
    await Promise.all([
      db()
        .select({ c: channel, a: autopilotChannel, p: channelPosting })
        .from(channel)
        .innerJoin(autopilotChannel, eq(autopilotChannel.channelId, channel.id))
        .innerJoin(channelPosting, eq(channelPosting.channelId, channel.id))
        .orderBy(channel.name),
      db().select().from(account),
      db()
        .select({ channelId: video.channelId, at: post.plannedAt })
        .from(post)
        .innerJoin(video, eq(video.id, post.videoId)),
      db().select().from(settings),
      db()
        .select({
          id: autopilotDecision.channelId,
          hour: autopilotDecision.hour,
        })
        .from(autopilotDecision)
        .where(eq(autopilotDecision.kind, "topic_chosen")),
      world.starts(),
      autopilotForAll(db()),
      ownerZone(db()),
    ]);
  return {
    zone,
    starts,
    answered: new Set(answers.map((a) => a.id + "/" + Number(a.hour))),
    ...all,
    stopped: !!global!.stoppedAt,
    channels: rows.map(({ c, a, p }) => ({
      id: c.id,
      name: c.name,
      on: a.on && !c.archivedAt,
      paused: !!a.pausedAt,
      stopped: !!p.stoppedAt,
      connected: accounts.some((x) => x.channelId === c.id),
      s: autopilotSettings(stateOf(a)),
      a,
      p,
      hand: new Set(
        posts.filter((x) => x.channelId === c.id).map((x) => +x.at!),
      ),
    })),
  };
}
type World = Awaited<ReturnType<typeof snapshot>>;
type Site = World["channels"][number];

for (const seed of seeds)
  test(`six weeks, seed ${seed}`, async () => {
    let random = seed;
    const rnd = (n: number) => {
      random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
      return Math.floor((random / 4294967296) * n);
    };
    const read = vi
      .spyOn(AiLimitService.prototype, "budget")
      .mockImplementation(async () => limits());
    let unknown = false;
    const limits = () => ({
      ...world.budget(),
      ...(unknown && { limits: null }),
    });
    const pass = () => planner({ budget: async () => limits() });
    const failures: Record<string, unknown[]> = {};
    const tally = {
      steps: 0,
      starts: 0,
      empty: 0,
      picks: 0,
      twice: 0,
      told: 0,
    };
    const check = (ok: boolean, what: string, about?: unknown) => {
      if (!ok) (failures[what] ??= []).push([tally.steps, about]);
    };
    const autopilot = new AutopilotService(db());
    const channels = new ChannelService(db(), {}, () => new Date(world.now));
    /** What the last look saw, by the rules here: which reasons are true. */
    let looks = new Map<string, Set<string>>();
    const seen = new Set<number>();
    const never = new Set<number>();
    let line = 0;
    /** Lines the owner is to be told about, and those they were. */
    let due = 0;
    let told = 0;

    world.now = Date.parse(
      seed % 2 ? "2027-03-01T00:00Z" : "2027-10-04T00:00Z",
    );
    const end = world.now + 42 * DAY;
    let before = world.now;
    let last: World;
    for (const [i, zone] of ZONES.entries())
      await world.add(
        "site" + i,
        zone,
        { ideas: ideas.slice(0, 4) },
        // Its own, so a seed says the same again: ties go by the id.
        `00000000-0000-4000-8000-00000000000${i}`,
      );
    // Two of them ask the owner from the start.
    const asks = await snapshot();
    for (const c of asks.channels.slice(2))
      await autopilot.change(c.id, { mode: "ask" });
    last = await snapshot();
    try {
      while (world.now < end) {
        tally.steps++;
        world.messages.length = 0;
        const { now } = world;
        let state = last;
        // What was over since the last look, under the rules that held until now.
        const over = state.channels
          .filter((c) => c.on)
          .flatMap((c) =>
            hoursBetween(c.p, +(c.a.plannedThrough ?? now), now + 1)
              .filter((h) => h > before)
              .map((h) => ({ c, h, hand: c.hand.has(h) })),
          );
        for (const v of state.starts)
          if (
            v.videoId &&
            !v.ended &&
            !never.has(v.id) &&
            now - +v.startedAt > HOUR
          ) {
            const outcome = rnd(6);
            if (!outcome) never.add(v.id);
            else if (outcome === 1) await world.videos.remove(v.videoId);
            else
              await db()
                .update(autopilotStart)
                .set({ ended: outcome === 2 ? "failed" : "done" })
                .where(eq(autopilotStart.id, v.id));
          }
        const late = (await world.starts()).filter(
          (v) =>
            v.channelId &&
            v.videoId &&
            v.hour &&
            +v.hour > before &&
            +v.hour <= now &&
            v.ended !== "done" &&
            state.channels.some((c) => c.on && c.id === v.channelId),
        );

        const site = state.channels[rnd(state.channels.length)]!;
        await world.owner(() => act(rnd(100), site, state));
        world.used = rnd(7) === 0 ? 100 : 0;
        unknown = rnd(9) === 0;
        state = await snapshot();

        const its = state.channels.find((c) => c.id === site.id);
        // The preview is read just before the look: both have to say the same.
        let offer: Awaited<ReturnType<typeof previewWeek>> | undefined;
        if (its?.on && rnd(its.s.topic === "me" ? 2 : 4) === 0) {
          const count = () =>
            Promise.all([
              db().$count(autopilotDecision),
              db().$count(autopilotStart),
            ]);
          const was = await count();
          offer = await previewWeek(db(), its.id, {}, now);
          expect(await count()).toEqual(was);
          const open = offer.hours.find(
            (h) => h.ask && Date.parse(h.hour) > now + 3 * HOUR,
          );
          if (open && rnd(4)) {
            offer = undefined;
            tally.picks++;
            // Refused only when the hour stays empty all the same.
            await pass()
              .pick(its.id, {
                ...{ hour: open.hour, decision: open.decision },
                topicId: null,
                title: open.options[rnd(open.options.length)]!.title,
              })
              .catch((e: Error) => {
                expect(e.message).toMatch(/^This hour stays empty/);
              });
          }
        }
        const twice = rnd(14) === 0;
        if (twice) {
          tally.twice++;
          await Promise.all([pass().run(), pass().run()]);
        } else await pass().run();
        const after = (last = await snapshot());
        const fresh = await db()
          .select()
          .from(autopilotDecision)
          .where(gt(autopilotDecision.id, line))
          .orderBy(autopilotDecision.id);
        line = fresh.at(-1)?.id ?? line;
        check(world.problems.length === 0, "a fault", world.problems.splice(0));

        // Every start was allowed, and nothing is past a maximum.
        for (const v of after.starts) {
          if (seen.has(v.id)) continue;
          seen.add(v.id);
          tally.starts++;
          const c = state.channels.find((x) => x.id === v.channelId)!;
          const zone = c.p.timeZone;
          const own = after.starts.filter((x) => x.channelId === c.id);
          check(
            c.on && !state.stopped && !c.stopped && !c.paused,
            "started while held",
          );
          check(!unknown && !world.used, "started without room");
          check(c.connected || c.s.byHand, "started without an account");
          check(+v.hour! - now >= 3 * HOUR, "started too late");
          check(!c.hand.has(+v.hour!), "took the owner's hour");
          check(
            hoursBetween(c.p, +v.hour!, +v.hour! + 1).length === 1,
            "no posting hour",
          );
          check(
            own.filter((x) => +x.hour! === +v.hour!).length === 1,
            "two for one hour",
          );
          const today = dayIn(state.zone, v.startedAt);
          check(
            after.starts.filter((x) => dayIn(state.zone, x.startedAt) === today)
              .length <= state.dailyMax,
            "daily maximum",
          );
          for (const at of ["startedAt", "hour"] as const)
            check(
              own.filter((x) => week(zone, +x[at]!) === week(zone, +v[at]!))
                .length <= c.s.maxPerWeek,
              "weekly maximum by " + at,
            );
          const filled = await db()
            .select()
            .from(autopilotDecision)
            .where(
              and(
                eq(autopilotDecision.channelId, c.id),
                eq(autopilotDecision.hour, v.hour!),
              ),
            );
          const of = (kind: string) => filled.filter((d) => d.kind === kind);
          check(of("hour_filled").length === 1, "filled hour in the log");
          check(
            c.s.topic === "studio" || of("topic_chosen").length > 0,
            "started without an answer",
          );
        }

        // Every hour that is over has one decision, with the true reason.
        for (const { c, h, hand } of over) {
          if (!after.channels.some((x) => x.id === c.id)) continue;
          const its = await db()
            .select()
            .from(autopilotDecision)
            .where(
              and(
                eq(autopilotDecision.channelId, c.id),
                eq(autopilotDecision.hour, new Date(h)),
              ),
            );
          const all = its.filter((d) =>
            ["hour_filled", "hour_empty"].includes(d.kind),
          );
          check(all.length === 1 || (hand && !all.length), "one decision", {
            n: all.length,
            site: c.name,
            hour: new Date(h),
          });
        }
        for (const d of fresh) {
          if (d.kind !== "hour_empty") continue;
          const { why } = d.details as { why: string };
          // The owner's own is written at once, for an hour ahead.
          if (why === "owner") continue;
          tally.empty++;
          // As planned: what the owner set themselves is in the log only.
          if (!["weekly_maximum", "stopped", "paused"].includes(why)) due++;
          const true_ = looks.get(d.channelId + "/" + Number(d.hour));
          check(
            true_ ? true_.has(why) : why === "too_late",
            "the reason is not the true one",
            { hour: d.hour, why, true_: true_ && [...true_] },
          );
        }
        const missed = fresh.filter((d) => d.kind === "hour_missed");
        due += missed.length;
        for (const v of late)
          if (after.channels.some((c) => c.id === v.channelId))
            check(
              missed.filter((d) => d.videoId === v.videoId).length === 1,
              "a film that missed its hour",
              v.hour,
            );

        // One message at most, about everything, and none at night.
        check(world.messages.length <= 1, "messages", world.messages);
        for (const m of world.messages) {
          tally.told++;
          told += Number(/left (?:(\d+)|a) posting/.exec(m)![1] ?? 1);
          for (const c of after.channels)
            check(
              !m.includes(c.name + ":") || !isQuiet(c.p.timeZone, now),
              "at night",
            );
        }

        // The preview's reasons are those the look wrote down.
        const kept = after.channels.find((c) => c.id === site.id);
        if (offer && kept)
          for (const [at, why] of Object.entries(kept.a.pending)) {
            // Nearer than that, the reason of an earlier look is kept.
            if (+at < now + 3 * HOUR) continue;
            const h = offer.hours.find((x) => Date.parse(x.hour) === +at);
            check(h?.reason === why, "the preview says something else", {
              at: new Date(+at),
              why,
              preview: h?.reason,
            });
          }

        const next = new Map<string, Set<string>>();
        for (const c of after.channels.filter((x) => x.on))
          for (const h of hoursBetween(c.p, now + 1, now + 7 * DAY)) {
            const key = c.id + "/" + h;
            if (h - now < 3 * HOUR) {
              const known = looks.get(key);
              // Decided, or never looked at in time.
              next.set(key, known ?? reasonsOf(c, h, after, true));
            } else if (dueAt(c, h) <= now)
              next.set(key, reasonsOf(c, h, after, false));
            // Only looked at if the reserve reaches so far.
            else if (c.s.reserve > 0)
              next.set(key, reasonsOf(c, h, after, false).add("too_late"));
          }
        looks = next;
        before = now;
        world.now +=
          tally.steps % 317 === 0
            ? 2 * DAY
            : tally.steps % 147 === 0
              ? 8 * HOUR
              : (45 + rnd(16)) * 60000;
      }
      // Whatever still waited for the morning is told in the end.
      for (let i = 0; i < 24; i++) {
        world.messages.length = 0;
        await db().update(autopilotChannel).set({ on: false });
        await pass().run();
        for (const m of world.messages)
          told += Number(/left (?:(\d+)|a) posting/.exec(m)![1] ?? 1);
        world.now += HOUR;
      }
      check(told === due, "each hour is told once", { told, due });
      if (process.env.SIM_SEEDS)
        process.stdout.write(JSON.stringify({ seed, ...tally }) + "\n");
      expect(failures).toEqual({});
      // It did look at something.
      expect(tally.starts).toBeGreaterThan(20);
      expect(tally.empty).toBeGreaterThan(20);
    } finally {
      read.mockRestore();
    }

    /** From when making for this hour begins, without a reserve. */
    function dueAt({ p, s }: Site, h: number) {
      if (s.make === "now") return 0;
      const midnight = Math.floor(wallClock(p.timeZone, h) / DAY) * DAY;
      const evening = instantOf(p.timeZone, midnight - 4 * HOUR);
      const notice = s.before === "stop" ? tellingOf(h, p, s.quiet).at : h;
      return Math.min(evening, notice - 3 * HOUR);
    }

    /** Which reasons are true of an hour after a look, and may be in the log for it. */
    function reasonsOf(c: Site, h: number, w: World, late: boolean) {
      if (w.stopped || c.stopped) return new Set(["stopped"]);
      if (c.paused) return new Set(["paused"]);
      if (!c.connected && !c.s.byHand) return new Set(["account"]);
      const zone = c.p.timeZone;
      const own = w.starts.filter((v) => v.channelId === c.id);
      const its = week(zone, h);
      const taken = own.filter((v) => week(zone, +v.hour!) === its).length;
      if (taken >= c.s.maxPerWeek) return new Set(["weekly_maximum"]);
      const can = new Set<string>();
      // Earlier hours of its week that can still get a video come first.
      const earlier = hoursBetween(c.p, now() + 1, h).filter(
        (x) => week(zone, x) === its && !own.some((v) => +v.hour! === x),
      ).length;
      if (taken + earlier >= c.s.maxPerWeek) can.add("weekly_maximum");
      if (late) return can.add("too_late");
      const spent =
        own.filter((v) => week(zone, +v.startedAt) === week(zone, now()))
          .length >= c.s.maxPerWeek;
      const today = dayIn(w.zone, new Date(now()));
      const full =
        w.starts.filter((v) => dayIn(w.zone, v.startedAt) === today).length >=
        w.dailyMax;
      const answered = w.answered.has(c.id + "/" + h);
      if (c.s.topic === "me" || answered) can.add("no_answer").add("no_topic");
      if (c.s.topic === "me" && !answered) return can;
      const left = c.s.ideas.length;
      if (left <= own.length || earlier > 0) can.add("no_topic");
      if (spent) can.add("weekly_maximum");
      else if (full) can.add("daily_maximum");
      else if (unknown) can.add("limits_unknown");
      else if (world.used) can.add("limits");
      else can.add("too_late");
      return can;
    }
    function now() {
      return world.now;
    }

    async function act(what: number, c: Site, w: World) {
      const on = (n: number) => what === n;
      const change = (over: Partial<Site["s"]>) =>
        autopilot.change(c.id, { settings: over });
      const archived = !!(
        await db().select().from(channel).where(eq(channel.id, c.id))
      )[0]?.archivedAt;
      if (archived) {
        if (what < 30) await channels.setArchived(c.id, false);
        return;
      }
      const post_ = (over: object) =>
        new PostingService(db()).change(c.id, {
          hours: c.p.hours,
          timeZone: c.p.timeZone,
          before: c.p.before,
          noticeHours: c.p.noticeHours,
          lateHours: c.p.lateHours,
          ...over,
        });
      if (on(0) || (!c.on && what > 60))
        await autopilot.change(c.id, { on: !c.on });
      if (on(1))
        await autopilot.change(c.id, {
          mode: (["ask", "show", "full"] as const)[rnd(3)]!,
        });
      if (on(2)) await change({ reserve: rnd(4) });
      if (on(3)) await change({ maxPerWeek: rnd(7) + 1 });
      if (on(4)) await autopilot.changeForAll({ dailyMax: rnd(3) + 1 });
      if (on(5) || (c.stopped && what > 60))
        await autopilot.stopChannel(c.id, !c.stopped);
      if (on(6) || (c.paused && what > 70))
        await db()
          .update(autopilotChannel)
          .set({ pausedAt: c.paused ? null : new Date(now()) })
          .where(eq(autopilotChannel.channelId, c.id));
      if (on(7)) await post_({ timeZone: ZONES[rnd(4)] });
      if (on(8) || on(9))
        await post_({
          hours: [["02:30"], ["12:00"], ["18:00"], ["09:00", "17:30"]][
            rnd(4)
          ]!.map((time) => ({ ...hours[0]!, time })),
        });
      if (on(10) || (w.stopped && what > 65)) await autopilot.stop(!w.stopped);
      if (on(11) || (!c.s.byHand && what > 80))
        await change({ byHand: !c.s.byHand });
      if (on(12)) {
        if (c.connected)
          await db().delete(account).where(eq(account.channelId, c.id));
        else await world.connect(c.id);
      }
      if (on(13) || on(14)) {
        const from = rnd(17);
        await change({ ideas: ideas.slice(from, from + 4) });
      }
      if ((on(15) || on(17)) && c.on) {
        const [h, other] = hoursBetween(
          c.p,
          now() + DAY,
          now() + 4 * DAY,
        ).filter((x) => !c.hand.has(x));
        const id = await world.byHand(c.id, new Date(h!));
        try {
          if (rnd(3))
            await new CalendarService(db()).plan(id, {
              platforms: ["instagram"],
              plannedAt: rnd(2) ? null : new Date(other!).toISOString(),
            });
        } catch (e) {
          // The planner has that hour already.
          if (!(e instanceof ConflictError)) throw e;
        }
      }
      if (on(16)) await channels.setArchived(c.id, true);
      if (tally.steps > 600 && w.channels.length === 4) {
        due -= c.a.notices.length;
        await db().delete(video).where(eq(video.channelId, c.id));
        await db().delete(channel).where(eq(channel.id, c.id));
      }
    }
  }, 240_000);
