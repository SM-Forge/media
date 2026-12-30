import {
  phaseOf,
  PLATFORM_LABELS,
  type Platform,
  type PostingSettings,
} from "@media/schema";
import type { PostStanding } from "../autopilot/standing.js";
import type { post, PostMessageKind } from "../db/schema.js";
import { wallClock } from "../domain/posting.js";
import {
  isExposed,
  isUnsure,
  leftOf,
  mayStillPublish,
} from "../posting/planning.js";
import type { Button, Card } from "./telegram.js";

// What a message about a post says (PRD FR-NT-3): the question while it is one,
// and after that what became of it. Both come from the state of now, so it does
// not matter who decided, or where.

type Row = typeof post.$inferSelect;
export type Rules = PostingSettings & { stopped: boolean };

export interface PostRow {
  row: Row;
  title: string;
  channel: string;
  channelId: string;
  rules: Rules;
  /** The channel does not post there: nothing is asked about letting it go out (FR-PO-12). */
  offList?: boolean;
  /** Of a video the Autopilot began: `row` and `rules` already follow it. */
  standing?: PostStanding | undefined;
  /** Where the owner can take it back on the platform. */
  manage: string | null;
}

export type Answer = "yes" | "now" | "stop";
const PREFIX = "post";
export const dataOf = (id: string, answer: Answer) =>
  `${PREFIX}:${id}:${answer}`;
export function readData(
  data: string,
): { id: string; answer: Answer } | undefined {
  const [, id, answer] =
    /^post:([0-9a-f-]{36}):(yes|now|stop)$/.exec(data) ?? [];
  return id ? { id, answer: answer as Answer } : undefined;
}

/** `Wed 6 Jan at 18:00`, where the channel posts. */
export function when(at: Date, timeZone: string): string {
  const parts = new Map(
    new Intl.DateTimeFormat("en-GB", {
      timeZone,
      weekday: "short",
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  );
  const its = (type: Intl.DateTimeFormatPartTypes) => parts.get(type)!;
  return `${its("weekday")} ${its("day")} ${its("month")} at ${its("hour")}:${its("minute")}`;
}

const DAY = 24 * 60 * 60_000;
/** `tomorrow at 17:30`, `tonight at 18:00`, else `on Wed 6 Jan at 18:00`. */
export function soon(at: Date, timeZone: string, now: number): string {
  const day = (t: number) => Math.floor(wallClock(timeZone, t) / DAY);
  const its = when(at, timeZone);
  const time = its.slice(-5);
  const days = day(at.getTime()) - day(now);
  if (days === 1) return `tomorrow at ${time}`;
  if (days !== 0) return `on ${its}`;
  return `${time >= "18:00" ? "tonight" : "today"} at ${time}`;
}

export const on = (platforms: readonly Platform[]) =>
  platforms.map((p) => PLATFORM_LABELS[p]).join(", ");

/** A button where Telegram takes the address, else a line: it refuses `localhost`. */
export function withLinks(
  text: string,
  answers: Button[],
  links: { text: string; url: string }[],
): Card {
  const buttons = links.filter((l) => new URL(l.url).hostname.includes("."));
  const lines = links.filter((l) => !buttons.includes(l)).map((l) => l.url);
  return {
    text: [text, ...lines].join("\n"),
    buttons: [answers, buttons].filter((row) => row.length > 0),
  };
}

export const phaseNow = ({ row, rules }: PostRow, now: number) =>
  phaseOf(
    {
      state: row.state,
      plannedAt: row.plannedAt.toISOString(),
      postedAt: row.postedAt?.toISOString() ?? null,
      approvedAt: row.approvedAt?.toISOString() ?? null,
    },
    rules,
    now,
  );

export interface Subject {
  id: string;
  kind: PostMessageKind;
  at: Date;
  /** The posts it is about, as they are now. */
  posts: PostRow[];
}

const cut = (title: string) =>
  title.length > 200 ? `${title.slice(0, 199)}…` : title;
const about = ([first]: PostRow[], platforms: readonly Platform[]) => [
  `“${cut(first!.title)}”`,
  `${first!.channel} · ${on(platforms)}`,
];
const open = (
  studioUrl: string,
  videoId: string,
  platform: Platform,
): { text: string; url: string } => ({
  text: "Open in the Studio",
  url: `${studioUrl.replace(/\/+$/, "")}/posts/${videoId}/${platform}`,
});

/** What the owner is asked or told. */
export function question(
  { id, kind, at, posts }: Subject,
  studioUrl: string,
  now: number,
): Card {
  const platforms = posts.map((p) => p.row.platform);
  const where = on(platforms);
  const first = posts[0]!;
  const hour = when(at, first.rules.timeZone);
  const answer = (text: string, what: Answer): Button => ({
    text,
    data: dataOf(id, what),
  });
  const link = open(studioUrl, first.row.videoId, platforms[0]!);
  const card = (
    head: string,
    more: string[],
    answers: Button[] = [],
    links = [link],
  ) =>
    withLinks(
      [head, ...about(posts, platforms), ...more].join("\n"),
      answers,
      links,
    );
  const { standing, channel } = first;
  if (standing && (kind === "yes" || kind === "stop")) {
    const its = soon(at, first.rules.timeZone, now);
    const watch = {
      text: "Watch it",
      url: `${studioUrl.replace(/\/+$/, "")}/videos/${first.row.videoId}/yes`,
    };
    const title = `“${cut(first.title)}”`;
    if (kind === "stop")
      return withLinks(
        `${channel}, ${its}\n${title} goes out unless you stop it.\n${where}`,
        [answer("Stop this video", "stop")],
        [watch],
      );
    const changed = standing.is === "waits" && standing.why === "changed";
    const asks =
      at.getTime() > now
        ? `Post it ${its}?`
        : `Its hour was ${its}. Post it now?`;
    return withLinks(
      `${channel}: ${changed ? "changed since your last answer" : "finished"}\n${title}. ${asks}\n${where}`,
      [answer("Yes, post it", "yes"), answer("Not this one", "stop")],
      [watch],
    );
  }
  switch (kind) {
    case "yes":
      return card(
        at.getTime() > now
          ? `May this go out ${hour}?`
          : `Its hour was ${hour}. May it still go out now?`,
        ["", "Nothing goes out without your yes."],
        [answer("Yes, post it", "yes"), answer("Stop, not this one", "stop")],
      );
    case "stop":
      return card(
        `Goes out ${hour} unless you stop it`,
        [],
        [answer("Stop it", "stop")],
      );
    case "late":
      return card(
        `This missed its hour on ${where}`,
        ["", `It was due ${hour}. Post it anyway?`],
        [answer("Post it anyway", "now"), answer("Stop, leave it out", "stop")],
      );
    case "unsure": {
      // True before that hour and after it: nobody looks for the owner.
      const left = leftOf(first.row);
      return left?.at
        ? card(
            `${where} has this with the hour ${when(left.at, first.rules.timeZone)}`,
            [
              "",
              "It goes online there by itself, unless you remove it there: its account was disconnected. The Studio sends nothing before you say in the Studio what became of it.",
            ],
            [],
            [
              ...(left.link
                ? [{ text: `Open on ${where}`, url: left.link }]
                : []),
              link,
            ],
          )
        : card(`Is this online on ${where}?`, [
            "",
            "The Studio cannot tell, and sends nothing before you say so.",
          ]);
    }
    case "failed":
      return card(`This is not on ${where}`, [
        "",
        "The Studio has stopped trying. Its page says why.",
      ]);
    case "stuck":
      return card(
        `The Studio could not stop or change this on ${where}`,
        [
          "",
          ...(standing ? ["It may still go online."] : []),
          "Look there now.",
        ],
        [],
        [
          ...(first.manage
            ? [{ text: `Open on ${where}`, url: first.manage }]
            : []),
          link,
        ],
      );
    default:
      return card(
        posts.some((p) => stoppedBefore(p.row))
          ? `Too late to stop it: this is online on ${where}`
          : `This is online on ${where}`,
        posts.flatMap((p) =>
          p.row.link
            ? [`${PLATFORM_LABELS[p.row.platform]}: ${p.row.link}`]
            : [],
        ),
      );
  }
}

/** The platform was faster than the owner's Stop. */
function stoppedBefore({ story }: Row): boolean {
  const last = story.findLast((l) =>
    [
      "planned",
      "moved",
      "resumed",
      "approved",
      "not_there",
      "stopped",
      "off_list",
    ].includes(l.what),
  );
  return last?.what === "stopped" || last?.what === "off_list";
}

/** In the order in which they matter to the owner. */
const FATES = [
  "stopping",
  "online",
  "going",
  "goes",
  "held",
  "failed",
  "ask",
  "off_list",
  "again",
  "moved",
  "left",
  "stopped",
  "hand",
  "off",
] as const;
type Fate = (typeof FATES)[number];
/** Something will still happen to it: the message follows. */
const OPEN: readonly Fate[] = ["stopping", "going", "goes", "held"];

export function fateOf(p: PostRow | undefined, at: Date, now: number): Fate {
  if (!p) return "off";
  const { row } = p;
  if (row.postedAt) return "online";
  if (row.state === "hand") return "hand";
  if (row.state === "stopped") {
    if (isExposed(row) || row.stuckAt) return "stopping";
    return leftOf(row) ? "left" : "stopped";
  }
  if (p.standing?.is === "waits" && mayStillPublish(row, now))
    return "stopping";
  if (row.plannedAt.getTime() !== at.getTime() && row.plannedAt.getTime() > now)
    return "moved";
  // Its film is being prepared, some minutes early.
  if (row.state === "sending" && row.plannedAt.getTime() > now) return "goes";
  const phase = phaseNow(p, now);
  switch (phase) {
    case "ask":
      return p.offList && !isUnsure(row) ? "off_list" : phase;
    case "failed":
    case "held":
      return phase;
    case "yes":
      return "again";
    case "sending":
    case "late":
      return "going";
    default:
      return "goes";
  }
}

export interface Outcome {
  card: Card;
  /** Nothing more is to come of it. */
  final: boolean;
  fates: Fate[];
}

/** What became of it. `gone`: what is known of a post that is not there any more. */
export function outcome(
  { kind, at, posts }: Subject,
  asked: readonly Platform[],
  gone: { videoId: string; title: string },
  studioUrl: string,
  now: number,
): Outcome {
  const its = asked.map((platform) => {
    const p = posts.find((x) => x.row.platform === platform);
    return { platform, p, fate: fateOf(p, at, now) };
  });
  const say = (fate: Fate, group: typeof its): string => {
    const where = on(group.map((g) => g.platform));
    const p = group[0]!.p;
    const hour = p && when(p.row.plannedAt, p.rules.timeZone);
    switch (fate) {
      case "stopping":
        if (group.some((g) => g.p?.standing && g.p.row.doing === "publish"))
          return `Already being sent on ${where}. It may still go online.`;
        if (group.some((g) => g.p?.standing && g.p.row.state !== "stopped"))
          return `It may still go online on ${where}. Check there now.`;
        return `Stopped, but ${where} has not given it back yet: it may still go online there`;
      case "online":
        return group.some((g) => stoppedBefore(g.p!.row))
          ? `Too late to stop it: this is online on ${where}`
          : `This is online on ${where}`;
      case "going":
        return `Its hour has come: the Studio is posting it`;
      case "goes":
        return p!.row.approvedAt
          ? `You said yes: it goes out ${hour}`
          : `It goes out ${hour}`;
      case "held":
        return "Posting is paused: nothing goes out before you switch it on";
      case "failed":
        return "The Studio has stopped trying";
      case "ask":
        return "The Studio needs your decision again";
      case "off_list":
        return `Nothing goes out on ${where}: it is not on the channel’s list of platforms`;
      case "again":
        return kind === "yes"
          ? "This has changed since: a new message asks you again"
          : "It waits for your yes";
      case "moved":
        return `It has another hour now: ${hour}`;
      case "left":
        return `Stopped, but it can be or come online on ${where}: the Studio cannot see or stop it there`;
      case "stopped":
        return "Stopped: nothing goes out";
      case "hand":
        return "You post this one yourself";
      case "off":
        return "This is not on the calendar any more";
    }
  };
  const groups = FATES.map((fate) => ({
    fate,
    group: its.filter((i) => i.fate === fate),
  })).filter((g) => g.group.length > 0);
  const [top, ...others] = groups;
  const known = posts[0];
  const links = its.flatMap(({ platform, p, fate }) => {
    const url =
      fate === "online"
        ? p!.row.link
        : fate === "stopping"
          ? p!.manage
          : fate === "left"
            ? leftOf(p!.row)!.link
            : null;
    return url ? [`${PLATFORM_LABELS[platform]}: ${url}`] : [];
  });
  return {
    card: withLinks(
      [
        say(top!.fate, top!.group),
        ...(known
          ? about([known], asked)
          : [`“${cut(gone.title)}”`, on(asked)]),
        ...others.map(
          ({ fate, group }) =>
            `${on(group.map((g) => g.platform))}: ${say(fate, group)}`,
        ),
        ...links,
      ].join("\n"),
      [],
      known ? [open(studioUrl, gone.videoId, known.row.platform)] : [],
    ),
    final: its.every((i) => !OPEN.includes(i.fate)),
    fates: its.map((i) => i.fate),
  };
}

/** Its access ends by itself, and only a new sign-in gives another. */
export function endsCard(
  a: {
    channel: string;
    channelId: string;
    platform: Platform;
    /** Null: it goes on, after a new sign-in. */
    ends: { at: Date; timeZone: string; after: number } | null;
  },
  studioUrl: string,
): Card {
  const name = PLATFORM_LABELS[a.platform];
  if (!a.ends)
    return withLinks(
      [`The access to ${name} goes on`, a.channel].join("\n"),
      [],
      [accountsOf(a.channelId, studioUrl)],
    );
  const { at, timeZone, after } = a.ends;
  return withLinks(
    [
      `The access to ${name} ends ${when(at, timeZone)}`,
      a.channel,
      "",
      "Sign in again before then. After it the Studio cannot send, stop or check a post there.",
      ...(after > 0
        ? [
            after === 1
              ? "1 post is planned for later than that."
              : `${after} posts are planned for later than that.`,
          ]
        : []),
    ].join("\n"),
    [],
    [accountsOf(a.channelId, studioUrl)],
  );
}

const accountsOf = (channelId: string, studioUrl: string) => ({
  text: "Open in the Studio",
  url: `${studioUrl.replace(/\/+$/, "")}/channels/${channelId}?tab=accounts`,
});

/** An account that wants the owner, and after that that it does not any more. */
export function accountCard(
  a: {
    channel: string;
    channelId: string;
    platform: Platform;
    state: "sign_in" | "refused" | "well" | "gone";
  },
  studioUrl: string,
): Card {
  const name = PLATFORM_LABELS[a.platform];
  // TikTok is lost at Buffer, not at TikTok (ADR-M33).
  const tiktok = a.platform === "tiktok";
  const head = {
    sign_in: tiktok
      ? "Buffer refused the key for TikTok: it needs a new one"
      : `${name} wants a new sign-in`,
    refused: tiktok
      ? "Buffer cannot reach the TikTok account"
      : `${name} does not let the Studio post`,
    well: `${name} works again`,
    gone: `${name} is not connected any more`,
  }[a.state];
  const waits = a.state === "sign_in" || a.state === "refused";
  return withLinks(
    [
      head,
      a.channel,
      ...(waits ? ["", "Until that is done, nothing goes out there."] : []),
    ].join("\n"),
    [],
    [accountsOf(a.channelId, studioUrl)],
  );
}
