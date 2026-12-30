import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  narration,
  type NumbersProblem,
  type PostingPlatform,
  type PostNumbers,
  type ScriptOutput,
} from "@media/schema";
import type { Db } from "../../src/db/client.js";
import {
  account,
  accountFollowers,
  channel,
  channelPosting,
  post,
  postNumbers,
  postNumbersDay,
  step,
  video,
} from "../../src/db/schema.js";
import { channelInput } from "./fixtures.js";

// Channels with numbers, as the Studio would have stored them (PRD FR-ST-2).

const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
export const ALL = ["instagram", "facebook", "youtube_shorts"] as const;
/** What a usual video has in the end. */
const USUAL: Record<PostingPlatform, number> = {
  tiktok: 2_000,
  instagram: 4_000,
  facebook: 800,
  youtube_shorts: 5_000,
};
const its = (platform: PostingPlatform) => `account-${platform}`;

export async function addChannel(
  db: Db,
  name: string,
  accounts: Partial<
    Record<PostingPlatform, "connected" | "sign_in" | "refused">
  > = {
    instagram: "connected",
    facebook: "connected",
    youtube_shorts: "connected",
  },
  hours = [{ time: "18:00", days: [1, 3, 5] }],
): Promise<string> {
  const [c] = await db
    .insert(channel)
    .values({
      ...channelInput(name.toLowerCase().replaceAll(" ", "-")),
      name,
      platforms: [...ALL, "tiktok"],
    })
    .returning();
  const channelId = c!.id;
  await db
    .insert(channelPosting)
    .values({ channelId, hours, timeZone: "Europe/Paris" });
  const platforms = Object.keys(accounts) as PostingPlatform[];
  if (platforms.length > 0)
    await db.insert(account).values(
      platforms.map((platform) => ({
        channelId,
        platform,
        externalId: its(platform),
        name,
        sealed: "sealed",
        state: accounts[platform]!,
        connectedAt: new Date(),
        checkedAt: new Date(),
      })),
    );
  return channelId;
}

export async function addFollowers(
  db: Db,
  channelId: string,
  platform: PostingPlatform,
  counts: (number | null)[],
  lastAt = Date.now(),
) {
  await db.insert(accountFollowers).values(
    counts.map((followers, i) => {
      const at = new Date(lastAt - (counts.length - 1 - i) * DAY);
      return {
        channelId,
        platform,
        externalId: its(platform),
        day: at.toISOString().slice(0, 10),
        at,
        followers,
      };
    }),
  );
}

const fixture = (name: string) =>
  JSON.parse(
    readFileSync(
      join(__dirname, `../../../worker/test/fixtures/${name}.json`),
      "utf8",
    ),
  );

/** The final step of a video that lasts 42 s, with all that it was made of. */
export function finalStep(videoAssetId: string = randomUUID()) {
  const script = fixture("script/en-script") as ScriptOutput;
  const said = narration(script).split(" ");
  const durationMs = 42_000;
  const { brandKit } = channelInput();
  return {
    kind: "final" as const,
    version: 1,
    status: "approved" as const,
    input: {
      plan: fixture("storyboard/plan").plan,
      script,
      voice: {
        audioAssetId: randomUUID(),
        durationMs,
        integratedLufs: -14,
        longestGapMs: 300,
        words: said.map((text, i) => {
          const each = durationMs / said.length;
          return {
            text,
            startMs: Math.round(i * each),
            endMs: Math.round(i * each + each * 0.9),
            highlight: false,
          };
        }),
      },
      brandKit,
      zone: { top: 0, bottom: 0, left: 0, right: 0 },
    },
    output: { videoAssetId, durationMs, integratedLufs: -14, truePeakDb: -1.5 },
  };
}

/** Loses most at the start, and again at three quarters. */
export const CURVE = Array.from({ length: 41 }, (_, i) =>
  Math.max(0.1, (i === 0 ? 1 : 0.86) - i * 0.008 - (i > 30 ? 0.14 : 0)),
);

const FULL: Record<PostingPlatform, Partial<PostNumbers>> = {
  tiktok: {},
  instagram: { saves: 31, after3s: 0.55 },
  facebook: { watching: CURVE.map((v) => v * 0.9) },
  youtube_shorts: { watching: CURVE },
};

export interface PostStoryOptions {
  title: string;
  /** Days since it went out. */
  age: number;
  /** Times the usual, on every platform or on each. */
  times?: number | Partial<Record<PostingPlatform, number>>;
  on?: readonly PostingPlatform[];
  /** When it was read for the last time, in days since it went out. */
  until?: number;
  problem?: NumbersProblem;
  link?: string | null;
  numbers?: Partial<Record<PostingPlatform, Partial<PostNumbers>>>;
  older?: Partial<Record<keyof PostNumbers, string>>;
  final?: ReturnType<typeof finalStep>;
}

/** A video that is out, read once a day; with `link: null` nobody knows where. */
export async function addPosted(
  db: Db,
  channelId: string,
  o: PostStoryOptions,
): Promise<string> {
  const now = Date.now();
  const postedAt = new Date(now - o.age * DAY);
  const [v] = await db
    .insert(video)
    .values({
      channelId,
      title: o.title,
      topic: { type: "text", text: o.title },
      status: "done",
    })
    .returning();
  const videoId = v!.id;
  await db.insert(step).values({ videoId, ...(o.final ?? finalStep()) });
  for (const platform of o.on ?? ALL) {
    const link =
      o.link === undefined
        ? `https://example.com/${platform}/${videoId}`
        : o.link;
    await db.insert(post).values({
      videoId,
      platform,
      plannedAt: postedAt,
      postedAt,
      link,
    });
    if (link === null) continue;
    const k = typeof o.times === "object" ? o.times[platform] : o.times;
    const total = USUAL[platform] * (k ?? 1);
    const until = Math.min(o.until ?? o.age, 28);
    const ages = Array.from({ length: Math.floor(until) + 1 }, (_, i) =>
      i === 0 ? Math.min(0.5, until) : i,
    ).filter((a) => a > 0 && a <= until);
    const numbers = (age: number): PostNumbers => {
      const views = Math.round((total * age) / (age + 2));
      return {
        views,
        likes: Math.round(views * 0.04),
        comments: Math.round(views * 0.004),
        shares: Math.round(views * 0.01),
        saves: null,
        averageWatchMs: 21_000,
        after3s: null,
        watching: null,
        // TikTok is counted for 30 days (ADR-M33).
        final: platform === "tiktok" ? o.age >= 30 : age >= 2,
      };
    };
    const last = ages.at(-1);
    await db.insert(postNumbers).values({
      videoId,
      platform,
      source: `link:${link}`,
      externalId: its(platform),
      problem: o.problem ?? null,
      older: o.older ?? {},
      ...(last !== undefined && {
        readAt: new Date(postedAt.getTime() + last * DAY),
        ...numbers(last),
        ...(last >= 2 && FULL[platform]),
        ...o.numbers?.[platform],
      }),
    });
    const days = new Map(
      ages.map((age) => {
        const at = new Date(postedAt.getTime() + age * DAY);
        const { watching, ...counts } = numbers(age);
        void watching;
        const day = at.toISOString().slice(0, 10);
        return [day, { videoId, platform, day, at, ...counts }] as const;
      }),
    );
    if (days.size > 0)
      await db.insert(postNumbersDay).values([...days.values()]);
  }
  return videoId;
}

/** So many videos, one every other day, none much better than another. */
export async function addMany(
  db: Db,
  channelId: string,
  count: number,
  over: Partial<PostStoryOptions> = {},
) {
  const ids: string[] = [];
  for (let i = 0; i < count; i += 1)
    ids.push(
      await addPosted(db, channelId, {
        title: `Video ${i + 1}`,
        age: 3.2 + i * 2,
        times: 0.9 + (i % 5) * 0.05,
        ...over,
      }),
    );
  return ids;
}
