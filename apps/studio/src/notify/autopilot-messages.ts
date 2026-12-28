import { createHash } from "node:crypto";
import {
  PLATFORM_LABELS,
  STEP_LABELS,
  type AutopilotAsk,
  type AutopilotNote,
  type AutopilotNoteKind,
  type HourDecision,
  type NoteSeen,
  type OfferedTopic,
} from "@media/schema";
import {
  and,
  desc,
  eq,
  exists,
  gt,
  inArray,
  isNotNull,
  isNull,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import { recordEvent } from "../activity/events.js";
import type { Budget } from "../ai-limits/decision.js";
import {
  autopilotNow,
  dayWord,
  NOBODY,
  sameMatter,
  type AutopilotNow,
} from "../autopilot/day.js";
import { promise } from "../autopilot/promise.js";
import type { Planner } from "../autopilot/planner.js";
import type { AutopilotService } from "../autopilot/service.js";
import type { Db } from "../db/client.js";
import {
  AUTOPILOT_MESSAGE_KINDS,
  autopilotDecision,
  autopilotStart,
  event,
  post,
  postingRun,
  postMessage,
  settings as studio,
  video,
  type AutopilotMessageKind,
} from "../db/schema.js";
import { dayIn } from "../domain/autopilot.js";
import { isQuiet } from "../domain/one-yes.js";
import { wallClock } from "../domain/posting.js";
import { ConflictError, LOAD_AGAIN, NotFoundError } from "../errors.js";
import type { NotifyLog, Sender } from "./notifications.js";
import { when, withLinks } from "./post-cards.js";
import type { Bot, Button, Card, Press } from "./telegram.js";

// What the Autopilot asks and tells the owner (PRD FR-AP-8, ADR-M29), by the rule
// of `PostMessages`: a message is open as long as what it says holds. One matter
// is one message, whatever happens in between: its row stays, and says it was told.
// Only a question that was closed and is open again is asked again: the old
// message said that no answer is needed.

/** Its words need no second look each minute, and the whole week is read for them. */
export const AUTOPILOT_MESSAGES_CRON = "*/5 * * * *";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** These have their news in the notification centre from where they happen. */
const RECORDED: readonly AutopilotNoteKind[] = ["paused", "film", "sources"];

type Row = typeof postMessage.$inferSelect;
interface Need {
  kind: AutopilotMessageKind;
  /** What it is about: with `kind`, one matter. Begins with an id. */
  about: string;
  at: number;
  /** Not the same matter as this one, told before. */
  other?: (before: Row) => boolean;
  channelId: string | null;
  title: string;
  card: (id: string) => Card;
  /** Asked anew before each message: sending takes time, and the night begins meanwhile. */
  notNow: () => boolean;
  /** What it promises, written down before it is sent. False: it is too late for that. */
  promise?: () => Promise<boolean>;
  /** News: said once, and nothing follows it. */
  news?: boolean;
  why?: "topic" | Exclude<AutopilotNoteKind, "paused" | "film" | "sources">;
}

/** `t`: make this topic, `n`: never this one. */
type Answer = "none" | "stop" | `t${string}` | `n${string}`;
/** An answer about an hour brings its decision back: what the message showed when it was pressed, not what is stored of it now. Telegram takes 64 characters, and this is 56 at most. */
const dataOf = (id: string, answer: Answer, decision?: HourDecision) =>
  `auto:${id}:${answer}${decision ? `:${decision.toString(36)}` : ""}`;
export function readAnswer(data: string) {
  const [, id, answer, decision] =
    /^auto:([0-9a-f-]{36}):(none|stop|[tn][0-9a-f]{12})(?::([0-9a-z]{1,10}))?$/.exec(
      data,
    ) ?? [];
  return id
    ? {
        ...{ id, answer: answer as Answer },
        decision: decision ? parseInt(decision, 36) : null,
      }
    : undefined;
}
/** On the button: which topic. One that is not offered any more is refused by it. */
const topicHash = (t: Pick<OfferedTopic, "topicId" | "title">) =>
  createHash("sha256")
    .update(JSON.stringify([t.topicId, t.title]))
    .digest("hex")
    .slice(0, 12);
const cut = (t: string, n: number) =>
  t.length > n ? `${t.slice(0, n - 1)}…` : t;
const same = (a: Card | null, b: Card) =>
  a !== null && JSON.stringify(a) === JSON.stringify(b);

export interface AutopilotMessagesOptions {
  db: Db;
  /** What is stored about the AIs: a message never asks for a reading. */
  budget: (now: number) => Promise<Budget>;
  planner: Pick<Planner, "pick" | "leave" | "refuse">;
  service: Pick<AutopilotService, "stop">;
  /** Absent: `tell` sends the same without buttons; without both only the Studio says it. */
  bot?: Bot | undefined;
  tell?: Sender | undefined;
  studioUrl: string;
  log: NotifyLog;
  now?: () => number;
}

export class AutopilotMessages {
  private readonly now: () => number;
  private last: Promise<unknown> = Promise.resolve();
  private next: Promise<void> | undefined;
  constructor(private readonly o: AutopilotMessagesOptions) {
    this.now = o.now ?? Date.now;
  }

  /** One at a time; who comes while one waits to start shares it. */
  run(): Promise<void> {
    this.next ??= this.last.then(() => {
      this.next = undefined;
      const running = this.alone();
      this.last = running.catch(() => undefined);
      return running;
    });
    return this.next;
  }
  soon(): void {
    void this.run().catch(() =>
      this.o.log.warn({}, "messages of the Autopilot: tried again later"),
    );
  }
  async drain(): Promise<void> {
    await this.next?.catch(() => undefined);
    await this.last;
  }

  /** Two processes of the Studio at once: the second waits, and finds it told. */
  private alone(): Promise<void> {
    return this.o.db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext('autopilot-messages'))`,
      );
      await this.sync();
    });
  }

  private async sync(): Promise<void> {
    const { db } = this.o;
    const now = this.now();
    const all = await autopilotNow(db, {
      now,
      budget: await this.o.budget(now),
    });
    // Under the Stop nothing begins and nothing ends: the owner knows it all stands still.
    if (all.stopped) return;
    const needs = await this.needs(all, now);
    const open = await db
      .select()
      .from(postMessage)
      .where(
        and(
          inArray(postMessage.kind, [...AUTOPILOT_MESSAGE_KINDS]),
          isNull(postMessage.doneAt),
        ),
      );
    const of = (r: Row) =>
      needs.find(
        (n) => n.kind === r.kind && n.about === r.about && !n.other?.(r),
      );
    let reached = true;
    for (const row of open) {
      const need = of(row);
      if (!need) {
        reached = await this.end(row, reached);
        continue;
      }
      // Until when it holds can move while it lasts.
      if (need.other && Math.abs(need.at - row.at.getTime()) > MINUTE)
        await db
          .update(postMessage)
          .set({ at: new Date(need.at) })
          .where(eq(postMessage.id, row.id));
      // Its words can become a promise while it stands there.
      if ((await need.promise?.()) === false) continue;
      const card = need.card(row.id);
      if (row.shown === null) {
        if (!row.muted && !need.notNow() && reached)
          reached = await this.send(row.id, card);
      } else if (row.messageId !== null && !need.news && !same(row.shown, card))
        reached = await this.edit(row, card, reached);
    }
    for (const need of needs) {
      if (open.some((r) => of(r) === need)) continue;
      if (await this.told(need)) continue;
      if (need.notNow() || (await need.promise?.()) === false) continue;
      const id = await this.open(need);
      // The night can begin while it is written down: then it waits there.
      if (id && reached && !need.notNow())
        reached = await this.send(id, need.card(id));
    }
  }

  /** The owner has it, in Telegram or on the page. One that never arrived holds nothing back. A question that is open now was closed since, else its message were still open. */
  private async told(n: Need): Promise<boolean> {
    if (n.kind === "ap_topic") return false;
    const [before] = await this.o.db
      .select()
      .from(postMessage)
      .where(
        and(
          ...[eq(postMessage.kind, n.kind), eq(postMessage.about, n.about)],
          or(isNotNull(postMessage.shown), eq(postMessage.muted, true)),
        ),
      )
      .orderBy(desc(postMessage.createdAt))
      .limit(1);
    return !!before && !n.other?.(before);
  }

  /** Written down before it is sent: from here on no other run says it. */
  private open(n: Need): Promise<string | undefined> {
    return this.o.db.transaction(async (tx) => {
      const [m] = await tx
        .insert(postMessage)
        .values({
          ...{ kind: n.kind, about: n.about, at: new Date(n.at) },
          ...{ platforms: [], seen: {}, title: n.title, muted: false },
          channelId: n.channelId ?? NOBODY,
          createdAt: new Date(this.now()),
        })
        .onConflictDoNothing()
        .returning({ id: postMessage.id });
      if (m && n.why)
        await recordEvent(tx, {
          type: "autopilot_asked",
          actor: "system",
          ...(n.channelId && { channelId: n.channelId }),
          data: { why: n.why },
        });
      return m?.id;
    });
  }

  /** False: Telegram does not answer now. */
  private async send(id: string, card: Card): Promise<boolean> {
    const { bot, tell, db, log } = this.o;
    let messageId: number | null = null;
    if (bot) {
      const said = await bot.send(card);
      if (!said.ok) {
        log.warn(
          { status: said.status },
          "message of the Autopilot not sent, tried again later",
        );
        return said.status === 400;
      }
      messageId = said.result;
    } else if (!tell || !(await tell(asText(card)))) return false;
    await db
      .update(postMessage)
      .set({ messageId, shown: card })
      .where(eq(postMessage.id, id));
    return true;
  }

  private async edit(row: Row, card: Card, reached: boolean): Promise<boolean> {
    if (!this.o.bot || !reached) return reached;
    const said = await this.o.bot.edit(row.messageId!, card);
    // 400: it says this already, or it was deleted there.
    if (!said.ok && said.status !== 400) return false;
    await this.o.db
      .update(postMessage)
      .set({ shown: card })
      .where(eq(postMessage.id, row.id));
    return true;
  }

  /** What it said is over: its buttons go, and it says so. */
  private async end(row: Row, reached: boolean): Promise<boolean> {
    const { db, bot } = this.o;
    const news = row.kind === "ap_made" || row.kind === "ap_day";
    if (row.messageId !== null && bot && !news) {
      const went = await this.edit(row, await this.ended(row), reached);
      if (!went) return false;
    }
    await db.transaction(async (tx) => {
      await tx
        .update(postMessage)
        .set({ doneAt: new Date(this.now()) })
        .where(eq(postMessage.id, row.id));
      const why =
        row.kind === "ap_topic" ? "topic" : row.about.split("/").at(-1);
      if (row.kind === "ap_topic" || row.kind === "ap_note")
        await tx
          .update(event)
          .set({ readAt: new Date() })
          .where(
            and(
              eq(event.type, "autopilot_asked"),
              isNull(event.readAt),
              sql`${event.data} ->> 'why' = ${why}`,
              row.channelId === NOBODY
                ? isNull(event.channelId)
                : eq(event.channelId, row.channelId),
            ),
          );
    });
    return reached;
  }

  private async ended(row: Row): Promise<Card> {
    const plain = (text: string): Card => ({ text, buttons: [] });
    if (row.kind !== "ap_topic") return plain(`Settled: ${row.title}`);
    const [d] = await this.o.db
      .select()
      .from(autopilotDecision)
      .where(
        and(
          eq(autopilotDecision.channelId, row.channelId),
          eq(autopilotDecision.hour, row.at),
          inArray(autopilotDecision.kind, [
            "topic_chosen",
            "hour_empty",
            "hour_opened",
          ]),
        ),
      )
      .orderBy(desc(autopilotDecision.id))
      .limit(1);
    const picked = d?.kind === "topic_chosen" && (d.details as Picked).title;
    // That one was gone already when it was asked.
    if (picked && !row.shown?.text.includes(goneLine(picked)))
      return plain(`You picked “${picked}”\n${row.title}`);
    return plain(
      d?.kind === "hour_empty" || row.at.getTime() - 3 * HOUR <= this.now()
        ? `This hour stays empty\n${row.title}`
        : `No answer is needed now\n${row.title}\n${row.shown?.text.includes(PROMISE) ? "If a video is made about this topic for this hour, you still see it before it goes out." : "If this hour needs a topic again, you are asked again."}`,
    );
  }

  private async needs(all: AutopilotNow, now: number): Promise<Need[]> {
    const { db } = this.o;
    const { channels, day } = all;
    const needs: Need[] = [];
    const link = (text: string, path: string) => ({
      text,
      url: `${this.o.studioUrl.replace(/\/+$/, "")}${path}`,
    });
    const quietIn = (id: string) => {
      const { settings, posting } = channels.find((c) => c.id === id)!.facts;
      return settings.quiet && isQuiet(posting.timeZone, this.now());
    };
    const quiet = (id: string | null) => () =>
      id ? quietIn(id) : channels.some((c) => quietIn(c.id));
    const nameOf = (id: string) => channels.find((c) => c.id === id)!.name;

    for (const a of day.asks) {
      const { facts, name } = channels.find((c) => c.id === a.channelId)!;
      const hour = Date.parse(a.hour);
      const zone = facts.posting.timeZone;
      const dayName = dayWord(hour, zone, now);
      needs.push({
        ...{ kind: "ap_topic", about: `${a.channelId}/${hour}`, at: hour },
        channelId: a.channelId,
        notNow: () => quiet(a.channelId)() || this.now() > Date.parse(a.until),
        ...(a.sensitive && { promise: () => promise(db, a) }),
        title: `${name}, ${when(new Date(hour), zone)}`,
        card: (id) => askCard(id, a, { name, dayName, zone }, link),
        why: "topic",
      });
    }
    for (const s of day.steps) {
      const what = STEP_LABELS[s.step];
      // The pause says it for all three.
      if (s.failed && channels.find((c) => c.id === s.channelId)!.facts.paused)
        continue;
      const title = s.failed
        ? `${nameOf(s.channelId)}: a video could not be finished`
        : `${nameOf(s.channelId)}: ${what.toLowerCase()} waits for you`;
      const text = s.failed
        ? `${title}\n“${cut(s.title, 200)}” failed at this step: ${what}. Try it again on its page, or its hour stays empty.`
        : `${title}\n“${cut(s.title, 200)}”. It goes on once you say yes.`;
      needs.push({
        kind: "ap_step",
        about: `${s.videoId}/${s.step}/${s.version}${s.failed ? "/failed" : ""}`,
        ...{ at: now, channelId: s.channelId, title },
        notNow: quiet(s.channelId),
        card: () =>
          withLinks(text, [], [link("Open it", `/videos/${s.videoId}`)]),
      });
    }
    for (const n of day.notes) {
      const until = all.resets.get(n.key);
      needs.push({
        ...{ kind: "ap_note", about: n.key, at: until ?? now },
        ...((until !== undefined || n.kind === "account") && {
          other: (r: Row) => !sameMatter(r, n.kind, until, now),
        }),
        ...{
          channelId: n.channelId,
          title: n.title,
          notNow: quiet(n.channelId),
        },
        card: () => withLinks(`${n.title}\n${n.text}`, [], [pageOf(n, link)]),
        ...(!RECORDED.includes(n.kind) && {
          why: n.kind as NonNullable<Need["why"]>,
        }),
      });
    }
    needs.push(...(await this.aboutFinished(all, now, quiet, link)));
    const zones = new Set(channels.map((c) => c.facts.posting.timeZone));
    for (const zone of zones) {
      const summary = await this.summary(all, zone, now);
      if (summary) needs.push(summary);
    }
    return needs;
  }

  /** Finished, with no post that asks: made for a channel without an account, or without an hour. And, for who wants it all, each other one. */
  private async aboutFinished(
    { channels }: AutopilotNow,
    now: number,
    quiet: (id: string) => () => boolean,
    link: Link,
  ): Promise<Need[]> {
    if (channels.length === 0) return [];
    const { db } = this.o;
    const its = db
      .select({ one: sql`1` })
      .from(post)
      .where(eq(post.videoId, video.id));
    const rows = await db
      .select({
        ...{ id: video.id, title: video.title, channelId: video.channelId },
        asks: notExists(its).mapWith(Boolean),
      })
      .from(autopilotStart)
      .innerJoin(video, eq(video.id, autopilotStart.videoId))
      .where(
        and(
          eq(video.status, "done"),
          isNull(autopilotStart.noAt),
          isNull(autopilotStart.yesAt),
          inArray(
            video.channelId,
            channels.map((c) => c.id),
          ),
          exists(
            db
              .select({ one: sql`1` })
              .from(autopilotDecision)
              .where(
                and(
                  eq(autopilotDecision.videoId, video.id),
                  eq(autopilotDecision.kind, "video_made"),
                  gt(autopilotDecision.at, new Date(now - DAY)),
                ),
              ),
          ),
        ),
      );
    return rows.flatMap((v): Need[] => {
      const c = channels.find((x) => x.id === v.channelId)!;
      const { settings, yeses } = c.facts;
      // Its own message asks for the yes, and says that it is finished.
      const told = settings.before === "yes" || yeses < settings.gentle;
      if (!v.asks && (settings.messages !== "all" || told)) return [];
      const title = `${c.name}: finished`;
      return [
        {
          kind: v.asks ? "ap_finished" : "ap_made",
          about: `${v.id}/${v.asks ? "finished" : "made"}`,
          ...{ at: now, channelId: c.id, title },
          ...{ notNow: quiet(c.id), news: !v.asks },
          card: () =>
            withLinks(
              `${title}\n“${cut(v.title, 200)}”.${v.asks ? " It waits for your yes." : ""}`,
              [],
              [link("Watch it", `/videos/${v.id}/yes`)],
            ),
        },
      ];
    });
  }

  /** Between 08:00 and noon, for the channels of one time zone that want one: a single message for all of them. */
  private async summary(
    { channels, day }: AutopilotNow,
    zone: string,
    now: number,
  ): Promise<Need | undefined> {
    const time = wallClock(zone, now) % DAY;
    const its = channels.filter(
      ({ facts }) =>
        facts.posting.timeZone === zone && facts.settings.messages !== "need",
    );
    if (its.length === 0 || time < 8 * HOUR || time >= 12 * HOUR)
      return undefined;
    const rows = await this.o.db
      .select({
        kind: autopilotDecision.kind,
        channelId: autopilotDecision.channelId,
      })
      .from(autopilotDecision)
      .where(
        and(
          gt(autopilotDecision.at, new Date(now - DAY)),
          inArray(
            autopilotDecision.channelId,
            its.map((c) => c.id),
          ),
        ),
      );
    const n = (...kinds: string[]) =>
      rows.filter((r) => kinds.includes(r.kind)).length;
    const count = (k: number, one: string, many = `${one}s`) =>
      `${k} ${k === 1 ? one : many}`;
    const claude = day.ai.find((a) => a.agent === "claude-cli")?.week;
    const waits = [...day.asks, ...day.steps].filter((w) =>
      its.some((c) => c.id === w.channelId),
    ).length;
    const text = [
      "Good morning. Your summary",
      its.map((c) => c.name).join(", "),
      `In the last 24 hours: ${count(n("video_made"), "video")} made, ${n("video_repaired")} repaired, ${count(n("hour_empty", "hour_missed"), "hour")} left empty.`,
      ...(waits
        ? [`${count(waits, "thing waits", "things wait")} for you.`]
        : []),
      ...(claude != null
        ? [`Claude’s week: ${Math.round(claude)} % used.`]
        : []),
    ].join("\n");
    return {
      ...{
        kind: "ap_day",
        about: `${NOBODY}/day/${dayIn(zone, new Date(now))}/${zone}`,
      },
      ...{ at: now, channelId: null, title: "Your summary" },
      ...{ notNow: () => false, news: true },
      card: (id) =>
        withLinks(
          text,
          [{ text: "Stop everything", data: dataOf(id, "stop") }],
          [
            {
              text: "Open the Autopilot",
              url: `${this.o.studioUrl.replace(/\/+$/, "")}/autopilot`,
            },
          ],
        ),
    };
  }

  // The owner's answers.

  /** One press: checked against what is offered now, under the planner's locks. */
  readonly press = async (press: Press): Promise<void> => {
    const bot = this.o.bot!;
    const read = readAnswer(press.data);
    const [m] = read
      ? await this.o.db
          .select()
          .from(postMessage)
          .where(eq(postMessage.id, read.id))
      : [];
    if (!read || !m) {
      await bot.clear(press.messageId);
      await bot.answer(
        press.id,
        "This message is too old: nothing was done.",
        true,
      );
      return;
    }
    if (read.answer === "stop") {
      const { says, card } = await this.stopped(m.shown);
      await bot.edit(press.messageId, card);
      await bot.answer(press.id, says, true);
      return;
    }
    const refused = m.doneAt
      ? "This was settled already"
      : await this.follow(m, read.answer, read.decision);
    // Sent, and the Studio stopped before that was written down.
    if (m.messageId === null && !m.doneAt)
      await this.o.db
        .update(postMessage)
        .set({ messageId: press.messageId, shown: { text: "", buttons: [] } })
        .where(eq(postMessage.id, m.id));
    await this.run();
    const [after] = await this.o.db
      .select()
      .from(postMessage)
      .where(eq(postMessage.id, m.id));
    // A second copy, sent when an answer got lost, does not follow by itself.
    if (after?.shown && (m.doneAt || after.messageId !== press.messageId))
      await bot.edit(press.messageId, after.shown);
    const says = after?.shown?.text.split("\n")[0] ?? "";
    await bot.answer(
      press.id,
      refused ? `${refused}. Nothing was done.` : says,
      refused !== undefined,
    );
  };

  /** The Stop, and what it says then: what a platform keeps is named, with the way to it. */
  private async stopped(
    shown: Card | null,
  ): Promise<{ says: string; card: Card }> {
    const text = shown?.text ?? "";
    const done =
      "Everything is stopped. Nothing is made or posted until you say so in the Studio.";
    const studioUrl = this.o.studioUrl.replace(/\/+$/, "");
    const see = { text: "Open the Studio", url: `${studioUrl}/autopilot` };
    let left: Left | null = null;
    let failed = false;
    try {
      ({ left } = (await this.o.service.stop(true)).stop);
    } catch {
      failed = true;
      this.o.log.warn({}, "the Stop from Telegram was not answered");
    }
    // It is written down before the platforms are asked, which takes a while:
    // the owner may have let it go on in the Studio meanwhile.
    const [s] = await this.o.db.select({ at: studio.stoppedAt }).from(studio);
    if (!s?.at) {
      const says = failed
        ? "It is not stopped: something went wrong. Press it again, or stop it in the Studio."
        : "It is not stopped now: it was stopped, and went on again in the Studio since.";
      return {
        says,
        // The button stays: it can be pressed again.
        card: {
          buttons: shown?.buttons ?? [],
          text: `${says}\n${text}`.trim(),
        },
      };
    }
    if (left?.length === 0)
      return {
        says: done,
        card: { text: `${done}\n${text}`.trim(), buttons: [] },
      };
    const says = left
      ? `Everything is stopped, but ${left.length === 1 ? "one post" : `${left.length} posts`} could not be taken back yet. ${left.length === 1 ? "It is" : "They are"} named in the message.`
      : "Everything is stopped. It is not known if each platform gave back what it has. Look in the Studio.";
    const named = (left ?? []).slice(0, 8);
    const more = (left?.length ?? 0) - named.length;
    const card = withLinks(
      [
        says,
        ...named.map(
          (l) => `“${cut(l.title, 100)}” on ${PLATFORM_LABELS[l.platform]}`,
        ),
        ...(more > 0 ? [`And ${more} more.`] : []),
        ...(left
          ? [
              "The Studio goes on trying. To be sure, take it back there yourself.",
            ]
          : []),
        text,
      ]
        .join("\n")
        .trim(),
      [],
      [
        ...named.flatMap((l) =>
          l.link
            ? [
                {
                  text: cut(`${PLATFORM_LABELS[l.platform]}: ${l.title}`, 60),
                  url: l.link,
                },
              ]
            : [],
        ),
        see,
      ],
    );
    // One below the other: a title needs the width.
    return {
      says,
      card: { ...card, buttons: card.buttons.flat().map((b) => [b]) },
    };
  }

  /** Undefined: done. Else why not. */
  private async follow(
    m: Row,
    answer: Exclude<Answer, "stop">,
    decision: HourDecision,
  ): Promise<string | undefined> {
    const { planner, db } = this.o;
    const now = this.now();
    const { day, stopped } = await autopilotNow(db, {
      now,
      budget: await this.o.budget(now),
    });
    if (stopped) return "Everything is stopped. Let it go on first";
    const ask = day.asks.find(
      (a) =>
        a.channelId === m.channelId && Date.parse(a.hour) === m.at.getTime(),
    );
    if (!ask) return "This has changed since";
    const seen = { hour: ask.hour, decision };
    try {
      if (answer === "none")
        await planner.leave(ask.channelId, { ...seen, empty: true });
      else {
        const wanted = ask.options.find(
          (t) => topicHash(t) === answer.slice(1),
        );
        if (!wanted) return "This topic is not offered any more";
        const { title, topicId } = wanted;
        if (answer.startsWith("n"))
          await planner.refuse(ask.channelId, { ...seen, title, topicId });
        else
          await planner.pick(ask.channelId, {
            ...{ ...seen, title, topicId },
            // What the message promised holds, whatever has changed since.
            ...(m.shown?.text.includes(PROMISE) && { seeFirst: true }),
          });
      }
      return undefined;
    } catch (error) {
      if (!(error instanceof ConflictError || error instanceof NotFoundError))
        throw error;
      return error.message.replace(/\.$/, "");
    }
  }
}

type Left = Awaited<ReturnType<AutopilotService["stop"]>>["stop"]["left"];
type Picked = { title: string };
type Link = (text: string, path: string) => { text: string; url: string };

const asText = ({ text, buttons }: Card) =>
  [text, ...buttons.flat().flatMap((b) => ("url" in b ? b.url : []))].join(
    "\n",
  );

const pageOf = (n: AutopilotNote, link: Link) =>
  n.videoId
    ? link("Open the video", `/videos/${n.videoId}`)
    : link("See it", "/autopilot");

const PROMISE = "you see it before it goes out";
const goneLine = (title: string) =>
  `Your topic “${cut(title, 200)}” cannot be made any more.`;

/** The question about a topic: its three buttons, or yes and no to a sensitive one. */
function askCard(
  id: string,
  a: AutopilotAsk,
  at: { name: string; dayName: string; zone: string },
  link: Link,
): Card {
  const until = when(new Date(a.until), at.zone);
  const [first] = a.options;
  const data = (answer: Answer) => dataOf(id, answer, a.decision);
  const page = [link("Open in the Studio", "/autopilot")];
  const gone = a.gone
    ? [goneLine(a.gone.title) + (a.gone.why ? ` ${a.gone.why}` : "")]
    : [];
  if (a.sensitive)
    return withLinks(
      [
        `${at.name}: make a video about this?`,
        ...gone,
        `“${cut(first!.title, 200)}”`,
        `${first!.sensitive ?? "It is sensitive."} So the Studio does not decide alone. If you say yes, ${PROMISE}. Without an answer by ${until} the hour stays empty.`,
      ].join("\n"),
      [
        { text: "Yes, make it", data: data(`t${topicHash(first!)}`) },
        { text: "Leave it out", data: data(`n${topicHash(first!)}`) },
      ],
      page,
    );
  const text = [
    `${at.name}: pick ${a.gone ? "another" : "the"} topic for ${at.dayName}`,
    ...gone,
    ...a.options.map(
      (t, i) =>
        `${i + 1}. ${cut(t.title, 200)}${t.points === null ? "" : ` (${t.points} points)`}${t.sensitive ? ". Sensitive" : ""}`,
    ),
    `Answer by ${until}, or the hour stays empty.`,
  ].join("\n");
  const card = withLinks(text, [], page);
  // One below the other: a title needs the width.
  const rows: Button[][] = a.options.map((t, i) => [
    {
      text: cut(`${i + 1}. ${t.title}`, 60),
      data: data(`t${topicHash(t)}`),
    },
  ]);
  return {
    ...card,
    buttons: [
      ...rows,
      [{ text: "None of these", data: data("none") }],
      ...card.buttons,
    ],
  };
}

/** The owner has read it on the page: it is not shown there again, nor told later. */
export async function noteSeen(
  db: Db,
  { key, until }: NoteSeen,
  at: { now: number; budget: Budget },
) {
  const { day, resets } = await autopilotNow(db, at);
  const its = day.notes.find((n) => n.key === key);
  if (!its) throw new NotFoundError("This note is gone already.");
  const reset = resets.get(key);
  const same = (before: { at: Date; doneAt: Date | null }) =>
    sameMatter(before, its.kind, reset, at.now);
  // The page can be older than the reset: the owner saw the note before this one.
  if (reset !== undefined && !until) throw new ConflictError(LOAD_AGAIN);
  if (until && !same({ at: new Date(until), doneAt: null }))
    throw new ConflictError("This has changed since. Look at it again.");
  if (its.kind === "asleep") {
    // The posting page says the same: one "OK" is for both.
    await db
      .update(postingRun)
      .set({ awayFrom: null, awayTo: null })
      .where(eq(postingRun.awayFrom, new Date(+key.split("/")[1]!)));
    return { seen: true };
  }
  await db.transaction(async (tx) => {
    const open = await tx
      .select()
      .from(postMessage)
      .where(
        and(
          ...[eq(postMessage.kind, "ap_note"), eq(postMessage.about, key)],
          isNull(postMessage.doneAt),
        ),
      )
      .for("update");
    // One about the window before is over, and the next pass says so.
    const row = open.find(same);
    if (row)
      await tx
        .update(postMessage)
        .set({ muted: true })
        .where(eq(postMessage.id, row.id));
    else
      await tx
        .insert(postMessage)
        .values({
          ...{ kind: "ap_note", about: key, title: "", muted: true },
          ...{ platforms: [], seen: {}, createdAt: new Date(at.now) },
          at: new Date(reset ?? at.now),
          channelId: its.channelId ?? NOBODY,
        })
        .onConflictDoNothing();
  });
  return { seen: true };
}
