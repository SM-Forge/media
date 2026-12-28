import type { PostingPlatform } from "@media/schema";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { post, postMessage, settings, video } from "../src/db/schema.js";
import { ConflictError, NotFoundError, RejectedError } from "../src/errors.js";
import { AutopilotService } from "../src/autopilot/service.js";
import { readData } from "../src/notify/post-cards.js";
import {
  begin,
  beforePublish,
  press,
  close,
  db,
  finish,
  finished,
  id,
  offer,
  ON,
  open,
  refilm,
  restart,
  rewrite,
  studio,
  use,
  world,
} from "./helpers/one-yes-world.js";
import { AT, HOUR, MINUTE, Killed } from "./helpers/posting-world.js";

// The one rule of ADR-M27, held against stories in any order: nothing goes online
// that the owner did not say yes to, or was told of, in exactly this content and
// since their last No, stop or change; or that the setting lets go by itself and
// that they were never asked about and never refused. The test keeps its own
// record of what the owner saw and said, and reads the platforms, not the Studio.

const STORIES = Number(process.env.STORIES ?? 32);
const FIRST = Number(process.env.STORY ?? 1);
/** So many minutes from an hour, a post is prepared, sent, looked at and tried again. */
const CLOSE = [-5, -4, 0, 1, 2, 5, 12, 25];
const MODES = ["nothing", "stop", "yes"] as const;
/** How a story can begin: acts, and minutes from the hour up to which nobody does anything. */
const OPENINGS: [(typeof MODES)[number], ...(string | number)[]][] = [
  ["yes", "look", "yes at its hour"],
  ["yes", "look", "no", "yes at its hour"],
  ["yes", "look", "stop both", "resume both", "yes at its hour"],
  ["yes", "look", "yes at its hour", "rewrite"],
  ["yes", "look", "yes at its hour", "refuse", 45, "rewrite", "retry"],
  ["yes", "look", "yes at its hour", "refuse", 45, "retry"],
  ["nothing", "refuse", 45, "rewrite", "retry"],
  ["nothing", "ask", "free"],
  ["nothing", "off", "telegram off", "free"],
  ["nothing", "no", "again"],
  ["nothing", "again"],
  ["nothing", "stop both", "resume both"],
  ["nothing", "take off both", "plan again"],
  ["stop", -200],
  ["stop", -200, "rewrite", "free"],
  ["stop", -200, "refuse", 45, "rewrite", "retry"],
  ["stop", "crash", -200, "stop both", "resume both", "free"],
  ["stop", "YouTube later", -100],
  ["yes", "no", "look", "no", "yes at its hour"],
  ["nothing", "ask between runs"],
  ["nothing", -1, "No after claim"],
  ["stop", -241, "crash before record"],
  ["nothing", -100, "ask"],
];

/** Always the same for the same seed. */
function dice(seed: number) {
  let n = seed * 7919 + 17;
  const next = (max: number) => {
    n = (n * 48271) % 2147483647;
    return n % max;
  };
  return { next, of: <T>(all: readonly T[]): T => all[next(all.length)]! };
}

/** What a platform shows, and when. */
interface Content {
  text: string;
  film: string;
  hour: number;
}
const keyOf = ({ text, film, hour }: Content) => `${text} ${film} ${hour}`;
type Seen = Partial<Record<PostingPlatform, Content>>;
/** Something that can still be answered, as old as it may be. */
interface Shown {
  seen: Seen;
  refusals: number;
}

beforeAll(open);
afterAll(close);

/** Plays one story, and answers with how each post came to go out. */
async function play(seed: number) {
  const { next, of } = dice(seed);
  // First each beginning alone; then in any order, half of them after a beginning.
  const opening = OPENINGS[seed - 1] ?? (next(2) ? of(OPENINGS) : [of(MODES)]);
  const [before, ...first] = opening;
  await begin({ before });
  let now = AT - 6 * HOUR;
  const said: string[] = [];
  const how: string[] = [];

  // What the owner knows.
  let texts = 0;
  let text = "First text";
  let film = "";
  let free = before === "nothing";
  let refusals = 0;
  const good = new Map(ON.map((p) => [p, new Map<string, string>()]));
  const bound = new Set<PostingPlatform>();
  const pages: (Shown & { hash: string; at: string; next: string | null })[] =
    [];
  const messages: (Shown & { message: number; data: string; kind: string })[] =
    [];
  const online = new Set<PostingPlatform>();

  const rows = () => db().select().from(post).where(eq(post.videoId, id));
  const filmNow = async () => (await offer()).film?.assetId ?? "";
  /** What would go out now; `out`: also what just did. */
  const current = async (out = false): Promise<Seen> =>
    Object.fromEntries(
      (await rows())
        .filter((r) => (out || !r.postedAt) && r.state !== "stopped")
        .map((r) => [
          r.platform,
          { text, film, hour: r.plannedAt.getTime() } satisfies Content,
        ]),
    );
  const agreed = (seen: Seen, why: string) => {
    for (const [p, c] of Object.entries(seen) as [PostingPlatform, Content][])
      good.get(p)!.set(keyOf(c), why);
  };
  const refused = (platforms: readonly PostingPlatform[]) => {
    refusals += 1;
    for (const p of platforms) {
      good.get(p)!.clear();
      bound.add(p);
    }
  };
  /** The same content at another hour, as the owner ordered it there. */
  const moved = async (before: Seen) => {
    const after = await current(true);
    for (const [p, was] of Object.entries(before) as [
      PostingPlatform,
      Content,
    ][]) {
      const why = good.get(p)!.get(keyOf(was));
      const is = after[p];
      if (why && is) good.get(p)!.set(keyOf({ ...was, hour: is.hour }), why);
    }
  };
  const set = (before: (typeof MODES)[number], on: boolean, gentle: number) => {
    free = before === "nothing" && on && gentle === 0;
    return new AutopilotService(db(), studio.sending).change(world.channelId, {
      on,
      settings: { gentle, before },
    });
  };

  const check = async () => {
    const all = await rows();
    for (const p of ON) {
      const part = world.platforms.parts[p];
      expect(part.online, story()).toBeLessThanOrEqual(1);
      const [its] = part.posts;
      if (!its || online.has(p)) continue;
      online.add(p);
      const item = part.items[Number(its.ref.split("-").at(-1)) - 1]!;
      const content = {
        text: its.texts.title ?? its.texts.caption!.split("\n")[0]!,
        film: item.film.url?.split("/").at(-1) ?? film,
        hour: all.find((r) => r.platform === p)!.plannedAt.getTime(),
      };
      const why =
        good.get(p)!.get(keyOf(content)) ??
        (free && !bound.has(p) ? "free" : undefined);
      expect(why, `${p} ${keyOf(content)}\n${story()}`).toBeDefined();
      how.push(why!);
    }
  };
  const story = () => `story ${seed}: ${said.join(", ")}`;

  /** The Studio runs, and the owner reads what it sent. */
  const run = async () => {
    vi.setSystemTime(now);
    await studio.sending.run();
    await world.work(studio.sending);
    await studio.messages.run();
    const its = await current();
    const all = await db().select().from(postMessage);
    for (const { id: message, card } of world.chat) {
      if (messages.some((m) => m.message === message)) continue;
      const m = all.find((x) => x.messageId === message);
      if (!m) continue;
      const seen: Seen = {};
      for (const p of m.platforms as PostingPlatform[])
        if (its[p]) seen[p] = its[p];
      if (m.kind === "stop") agreed(seen, "told");
      for (const b of card.buttons.flat())
        if ("data" in b)
          messages.push({
            ...{ message, data: b.data, kind: readData(b.data)!.answer },
            ...{ seen, refusals },
          });
    }
    await check();
  };

  /** What asks for a yes there, the owner has been asked. */
  const inbox = async () => {
    const { posts } = await studio.calendar.read({
      from: new Date(AT - 48 * HOUR).toISOString(),
      to: new Date(AT + 96 * HOUR).toISOString(),
    });
    for (const p of posts)
      if (
        p.videoId === id &&
        p.autopilot?.before === "yes" &&
        p.state !== "stopped"
      )
        bound.add(p.platform as PostingPlatform);
  };

  const some = () => of<readonly PostingPlatform[]>([ON, [ON[0]!], [ON[1]!]]);
  const plan = (platforms: readonly PostingPlatform[], at: number) =>
    studio.calendar.plan(id, {
      platforms: [...platforms],
      plannedAt: new Date(at).toISOString(),
    });
  const calendar = async (
    action: "now" | "retry" | "not_there" | "resume" | "stop",
    platforms: readonly PostingPlatform[],
  ) => {
    const before = await current();
    await studio.calendar.act(id, { action, platforms: [...platforms] });
    if (action === "stop") refused(platforms);
    else if (action !== "resume") await moved(before);
  };

  const takeOff = async (its: readonly PostingPlatform[]) => {
    await studio.calendar.plan(id, { platforms: [...its], plannedAt: null });
    refused(its);
  };
  const say = async (page: (typeof pages)[number], at: string) => {
    await studio.oneYes.yes(id, { seen: page.hash, at });
    expect(page.refusals, story()).toBe(refusals);
    if (at === page.at && Object.keys(page.seen).length > 0) {
      agreed(page.seen, "yes");
      return;
    }
    const after = await current(true);
    const was = Object.values(page.seen)[0] ?? { text, film, hour: 0 };
    agreed(
      Object.fromEntries(
        Object.entries(after).map(([p, c]) => [p, { ...was, hour: c.hour }]),
      ),
      "yes",
    );
  };

  const ACTS: Record<string, () => Promise<unknown>> = {
    look: async () => {
      const o = await offer();
      if (o.hour)
        pages.push({
          ...{ hash: o.seen, at: o.hour, next: o.next },
          ...{ refusals, seen: await current() },
        });
    },
    // Of the last page, or of an older one that is still open.
    yes: async () => {
      const page = next(3) ? pages.at(-1) : of(pages);
      if (!page) return;
      await say(page, of([page.at, page.at, page.next ?? "now", "now"]));
    },
    "yes at its hour": async () => {
      const [page] = pages;
      if (page) await say(page, page.at);
    },
    no: async () => {
      await studio.oneYes.no(id);
      refused(ON);
    },
    press: async () => {
      const m = next(3) ? messages.at(-1 - next(2)) : of(messages);
      if (!m) return;
      const its = { id: "p", messageId: m.message, data: m.data };
      const notes = world.notes.length;
      await studio.messages.press(its, { together: [its], waitedMs: 0 });
      if (world.notes[notes]?.text.includes("Nothing was done")) return;
      if (m.kind === "stop") refused(ON);
      else {
        expect(m.refusals, story()).toBe(refusals);
        agreed(m.seen, "yes");
        if (m.kind === "now") {
          const after = await current(true);
          for (const [p, c] of Object.entries(m.seen) as [
            PostingPlatform,
            Content,
          ][])
            if (after[p]) agreed({ [p]: { ...c, hour: after[p].hour } }, "yes");
        }
      }
    },
    again: async () => {
      await studio.oneYes.change(id);
      refused(ON);
      await refilm();
      await finish();
      film = await filmNow();
    },
    rewrite: async () => {
      text = next(3) ? `Text ${(texts += 1)}` : "First text";
      await rewrite(text);
    },
    refilm: async () => {
      await refilm();
      film = await filmNow();
    },
    "ask between runs": async () => {
      await set("yes", true, 0);
      await studio.oneYes.waiting();
      await inbox();
      await set("nothing", true, 0);
    },
    "No after claim": async () => {
      const spy = beforePublish(async () => {
        // YouTube can already be public at this instant, before the No.
        await check();
        await studio.oneYes.no(id);
        refused(ON);
      });
      try {
        await until(Math.max(now, AT + MINUTE));
      } finally {
        spy.mockRestore();
      }
    },
    "crash before record": async () => {
      const n = world.chat.length;
      now += MINUTE;
      vi.setSystemTime(now);
      restart(() => world.chat.length === n);
      try {
        await studio.messages.run();
      } catch (error) {
        if (!(error instanceof Killed)) throw error;
      } finally {
        restart();
      }
      if (
        !world.chat[n]?.card.buttons
          .flat()
          .some((b) => "data" in b && readData(b.data)?.answer === "stop")
      )
        return;
      text = `Text ${(texts += 1)}`;
      await rewrite(text);
      await studio.messages.run();
      await press("stop", n + 1);
      expect(world.notes.at(-1)?.text, story()).not.toContain(
        "Nothing was done",
      );
      refused(ON);
    },
    ask: () => set("yes", true, 0),
    tell: () => set("stop", true, 0),
    free: () => set("nothing", true, 0),
    first: () => set("nothing", true, 1),
    off: () => set("nothing", false, 0),
    telegram: () => Promise.resolve(world.telegram(next(3) > 0)),
    crash: () => {
      const n = world.chat.length;
      restart(() => world.chat.length === n);
      return studio.messages.run().finally(() => restart());
    },
    halt: () =>
      db()
        .insert(settings)
        .values({ id: 1, stoppedAt: new Date(), postingStopped: true })
        .onConflictDoUpdate({
          target: settings.id,
          set: { stoppedAt: new Date(), postingStopped: true },
        }),
    "go on": () =>
      db()
        .update(settings)
        .set({ stoppedAt: null, postingStopped: false, wentOnAt: new Date() }),
    refuse: () => {
      const { instagram } = world.platforms.parts;
      instagram.next("start", "film_refused");
      instagram.next("start", "film_refused");
      return Promise.resolve();
    },
    lose: () => {
      world.platforms.parts.instagram.next("publish", "answer_lost");
      return Promise.resolve();
    },
    stop: () => calendar("stop", some()),
    resume: () => calendar("resume", some()),
    now: () => calendar("now", some()),
    retry: () => calendar("retry", [ON[0]!]),
    "not there": () => calendar("not_there", some()),
    move: () => plan(some(), AT + (next(4) - 1) * HOUR),
    "YouTube later": () => plan([ON[1]!], AT + HOUR),
    "plan again": () => plan(ON, AT),
    "take off": () => takeOff(some()),
    "take off both": () => takeOff(ON),
    "stop both": () => calendar("stop", ON),
    "resume both": () => calendar("resume", ON),
    "telegram off": () => Promise.resolve(world.telegram(false)),
  };
  // What makes a story go somewhere comes more often.
  const NAMES = [
    ...Object.keys(ACTS),
    ...["look", "yes", "look", "yes", "press", "retry", "resume", "again"],
    ...["free", "tell", "go on", "go on", "telegram"],
  ];

  use(await finished());
  film = await filmNow();
  await run();
  await inbox();
  /** Time passes: the Studio runs seldom enough to be quick, and often enough for a message to come in time. */
  const until = async (end: number) => {
    while (now < end) {
      const close = (await rows())
        .filter((r) => !r.postedAt)
        .flatMap((r) => CLOSE.map((m) => r.plannedAt.getTime() + m * MINUTE))
        .filter((t) => t > now);
      now = Math.min(end, now + 28 * MINUTE, ...close);
      await run();
    }
    await inbox();
  };
  const act = async (name: string) => {
    said.push(name);
    vi.setSystemTime(now);
    try {
      await ACTS[name]!();
    } catch (error) {
      const refusal =
        error instanceof ConflictError ||
        error instanceof NotFoundError ||
        error instanceof RejectedError;
      if (!refusal && name !== "crash") throw error;
      said.push("(refused)");
    }
    await run();
    await inbox();
  };
  const wait = async (minutes: number) => {
    said.push(`${minutes}min`);
    await until(now + minutes * MINUTE);
  };
  for (const what of first)
    if (typeof what === "string") await act(what);
    else await wait((AT - now) / MINUTE + what);
  const more = seed <= OPENINGS.length ? 0 : 2 + next(8);
  for (let i = 0; i < more; i += 1) {
    await act(of(NAMES));
    await wait(of([1, 1, 2, 5, 30, 60, 120, 240]));
  }
  world.telegram(true);
  const hours = (await rows()).map((x) => x.plannedAt.getTime());
  await until(Math.max(now, AT, ...hours) + 30 * MINUTE);
  // Deleted: nothing of it goes out any more.
  if (online.size === 0) {
    await studio.oneYes.no(id).catch(() => undefined);
    await run();
    await db().delete(video).where(eq(video.id, id));
    now += 24 * HOUR;
    await studio.sending.run();
    for (const p of ON)
      expect(world.platforms.parts[p].online, story()).toBe(0);
  }
  return how;
}

const how: string[] = [];
test.each(Array.from({ length: STORIES }, (_, i) => FIRST + i))(
  "nothing goes online that the owner did not agree to: story %i",
  async (seed) => {
    how.push(...(await play(seed)));
  },
  60_000,
);

// It went out each of the ways it can, or the stories proved nothing.
test.runIf(FIRST === 1 && STORIES >= 32)("and they do go out", () => {
  expect([...new Set(how)].sort((a, b) => a.localeCompare(b))).toEqual([
    "free",
    "told",
    "yes",
  ]);
});
