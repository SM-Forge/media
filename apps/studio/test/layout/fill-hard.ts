import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  asLibraryConfig,
  narration,
  type ScriptOutput,
  STEP_KINDS,
  type StepKind,
} from "@media/schema";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { vi } from "vitest";
import {
  account,
  asset,
  autopilotStart,
  blindTest,
  channel,
  channelPosting,
  event,
  libraryItem,
  post,
  step,
  trendTopic,
  video,
  videoComment,
  voice,
  voiceVersion,
} from "../../src/db/schema.js";
import { NEW_CHANNEL } from "../../src/web/channel-form.js";
import { addPosted } from "../helpers/statistics-world.js";
import { thumbnailOutput } from "../helpers/thumbnail.js";
import type { Lab } from "../phone/browser.js";
import { fill } from "../phone/fill.js";

// What a page has to survive (docs/DESIGN.md), on top of what the phone's test
// has: four channels, names of 60 letters and one of them without a space, two
// titles that differ at the end only, numbers of seven digits, all platforms,
// and a video at each step.

const WORD = "Donaudampfschifffahrtselektrizitaetenhauptbetriebswerkbauunt";
/** As wide as a name of one word gets. */
export const LONG_NAME = WORD.toUpperCase();
const NAMES = [
  "Everything about terminals, shells and the tools around them",
  WORD,
  "Git, step by step, for people who are afraid of losing work",
];
const TITLE =
  "The command that shows which program listens on a port and how to stop it without a restart on";
const HOUR = 3_600_000;

/** What the worker's tests make. */
const fixture = (name: string): unknown =>
  JSON.parse(
    readFileSync(
      new URL(`../../../worker/test/fixtures/${name}.json`, import.meta.url),
      "utf8",
    ),
  );

export interface Hard {
  /** Pages that `check.ts` does not find by itself. */
  pages: string[];
  /** A post by hand on four platforms, open in the calendar. */
  byHand: string;
  /** The page of one topic. */
  topic: string;
  /** Where a voice with a long name is: on a channel, and in a blind test. */
  voices: string[];
}

/** The clock of this Studio and of its pages: a Wednesday, before noon. What is
    late, and in which week a post is, must not depend on the day of the test. */
export const NOW = "2025-06-11T09:00:00Z";
const stop = () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
};
/** The store refuses a signature that is not of today. */
const today = async <T>(work: () => Promise<T>): Promise<T> => {
  vi.useRealTimers();
  try {
    return await work();
  } finally {
    stop();
  }
};

/** Postgres has a clock of its own: what it dated itself, it dated today. */
async function redate({ db }: Lab) {
  const { rows } = await db.execute<{ t: string; c: string }>(
    sql`select table_name t, column_name c from information_schema.columns
        where table_schema = 'public' and data_type = 'timestamp with time zone'`,
  );
  for (const { t, c } of rows) {
    const [table, column] = [sql.identifier(t), sql.identifier(c)];
    await db.execute(
      sql`update ${table} set ${column} = ${column} - (now() - ${NOW}::timestamptz)
          where ${column} > '2026-01-01'`,
    );
  }
}

/** Voices with long names: one that a channel speaks with, and the two of a
    finished blind test. */
async function nameVoices({ api, db }: Lab): Promise<string[]> {
  const [made] = await db
    .insert(voice)
    .values({ name: LONG_NAME, language: "en" })
    .returning();
  const [version] = await db
    .insert(voiceVersion)
    .values({
      ...{ voiceId: made!.id, version: 1 },
      config: asLibraryConfig("af_heart"),
    })
    .returning();
  const speaker = (await api.channels()).find((c) => c.slug === "hard-0")!;
  await db
    .update(channel)
    .set({ voiceVersionId: version!.id })
    .where(eq(channel.id, speaker.id));
  const [test] = await db
    .select()
    .from(blindTest)
    .where(isNotNull(blindTest.finishedAt));
  await db
    .update(blindTest)
    .set({ entries: test!.entries.map((e) => ({ ...e, name: LONG_NAME })) })
    .where(eq(blindTest.id, test!.id));
  return [
    `/channels/${speaker.id}?tab=voice`,
    `/voices/blind-test/${test!.id}`,
  ];
}

export async function fillHard(real: Lab): Promise<Hard> {
  stop();
  const lab: Lab = {
    ...real,
    api: {
      ...real.api,
      uploadAsset: (...all) => today(() => real.api.uploadAsset(...all)),
    },
    speak: () => today(real.speak),
  };
  const { api, db } = lab;
  await fill(lab);
  const ids: string[] = [];
  for (const [i, name] of NAMES.entries())
    ids.push(
      (
        await api.createChannel({
          ...NEW_CHANNEL,
          slug: `hard-${i}`,
          name,
          platforms: ["instagram", "tiktok", "facebook", "youtube_shorts"],
          ctaKeyword: "INTERNATIONALISATION",
        })
      ).id,
    );
  // The sample's finished video has an output for each step that has one here.
  const [done] = await db
    .select({ id: video.id })
    .from(video)
    .innerJoin(channel, eq(channel.id, video.channelId))
    .where(eq(video.status, "done"))
    .innerJoin(step, eq(step.videoId, video.id))
    .orderBy(video.createdAt)
    .limit(1);
  const made = await db.select().from(step).where(eq(step.videoId, done!.id));
  const picture = randomUUID;
  const outputs = new Map<StepKind, { input: unknown; output: unknown }>([
    [
      "thumbnail",
      {
        input: {},
        output: thumbnailOutput(
          [picture(), picture(), picture()],
          [picture(), picture(), picture()],
        ),
      },
    ],
    ...made.map((s) => [s.kind, { input: s.input, output: s.output }] as const),
  ]);
  // The sample's film has no files and no words. A preview and a final that play
  // need them: only then is there a film on the page, and something beside it.
  const file = await lab.api.uploadAsset(
    "reference",
    new Blob(["a film"], { type: "video/mp4" }),
  );
  const said = fixture("script/en-script") as ScriptOutput;
  const plan = fixture("storyboard/plan") as { plan: { channelId: string } };
  const words = narration(said)
    .split(" ")
    .map((text, i) => ({
      ...{ text, highlight: false },
      ...{ startMs: i * 330, endMs: i * 330 + 310 },
    }));
  const take = { durationMs: words.length * 330, integratedLufs: -14 };
  const filmed: typeof outputs = new Map([
    ...outputs,
    [
      "storyboard",
      {
        input: {
          ...{ channelId: plan.plan.channelId, language: "en", script: said },
          ...{ styleMd: "", captionStyle: "pop", comment: null },
          agentOrder: ["claude-cli"],
        },
        output: plan,
      },
    ],
    [
      "voice",
      {
        input: {},
        output: { ...take, audioAssetId: file, longestGapMs: 300, words },
      },
    ],
    [
      "preview",
      { input: {}, output: { storyboardStepVersion: 1, voiceStepVersion: 1 } },
    ],
    [
      "final",
      {
        input: {},
        output: {
          ...{ ...take, videoAssetId: file, truePeakDb: -1.4 },
          checks: {
            ran: ["picture"],
            findings: [{ check: "picture", atMs: 5_000, what: TITLE }],
          },
        },
      },
    ],
  ]);
  const pages: string[] = [];
  let byHand = "";
  /** A video whose steps before `at` are approved, and `at` is as `status` says. */
  const stopAt = async (
    channelId: string,
    at: StepKind,
    status: "waiting_owner" | "running" | "failed",
    title: string,
    made = outputs,
  ) => {
    const [v] = await db
      .insert(video)
      .values({ channelId, title, topic: { type: "text", text: title } })
      .returning();
    const kinds = STEP_KINDS.slice(0, STEP_KINDS.indexOf(at) + 1);
    await db.insert(step).values(
      kinds.map((kind) => ({
        videoId: v!.id,
        kind,
        version: 1,
        status:
          kind === at || (at === "voice" && kind === "storyboard")
            ? status
            : ("approved" as const),
        input: made.get(kind)?.input ?? {},
        output:
          kind === at && status !== "waiting_owner"
            ? null
            : (made.get(kind)?.output ?? null),
        ...(kind === at &&
          status === "failed" && {
            failure: { reason: "invalid_output" as const, detail: WORD },
          }),
      })),
    );
    return v!.id;
  };
  for (const [i, kind] of STEP_KINDS.slice(1).entries()) {
    const id = await stopAt(
      ids[i % ids.length]!,
      kind,
      "waiting_owner",
      `${TITLE} ${kind === "voice" ? "Linux" : `a Mac, part ${i}`}`,
      kind === "preview" || kind === "final" ? filmed : outputs,
    );
    if (kind === "preview" || kind === "final") {
      const [at] = await db
        .select({ id: step.id })
        .from(step)
        .where(and(eq(step.videoId, id), eq(step.kind, kind)));
      await db.insert(videoComment).values(
        [TITLE, WORD].map((text, n) => ({
          ...{ videoId: id, stepId: at!.id, atMs: 5_100 + n * 9_000, text },
          context: { scene: null, words: "" },
        })),
      );
    }
    pages.push(`/videos/${id}?step=${kind}`);
  }
  const running = await stopAt(ids[0]!, "script", "running", WORD);
  const failed = await stopAt(ids[1]!, "storyboard", "failed", TITLE);
  // One that waits for its hour: no step yet, and a button beside its status.
  // Its title is short: the long ones are in the inbox often enough.
  await db.insert(video).values({
    channelId: ids[2]!,
    title: "Made at night",
    topic: { type: "text", text: TITLE },
    startAt: new Date(Date.now() + 9 * HOUR),
  });
  // `as` says nothing to the page: it gives them lines of their own on the list.
  pages.push(`/videos/${running}?step=script&as=running`);
  pages.push(`/videos/${failed}?step=storyboard&as=failed`);
  for (const [i, channelId] of ids.entries()) {
    const id = await addPosted(db, channelId, {
      title: `${TITLE} ${i ? "Linux" : "a Mac"}`,
      age: 9 + i,
      times: 1_234,
      on: ["instagram", "tiktok", "facebook", "youtube_shorts"],
      // Eight digits on each platform, the widest there are.
      ...(i === 0 && {
        numbers: {
          instagram: { views: 45_010_872 },
          tiktok: { views: 12_483_920 },
          facebook: { views: 20_948_066 },
          youtube_shorts: { views: 38_400_688 },
        },
      }),
    });
    if (i === 0) pages.push(`/videos/${id}?view=statistics`);
  }
  // One that the Autopilot made: one yes for all its posts.
  const byItself = await stopAt(
    ids[0]!,
    "publish_pack",
    "waiting_owner",
    TITLE,
  );
  await db.update(video).set({ status: "done" }).where(eq(video.id, byItself));
  await db
    .update(step)
    .set({ status: "approved" })
    .where(eq(step.videoId, byItself));
  await db.insert(autopilotStart).values({
    channelId: ids[0]!,
    videoId: byItself,
    startedAt: new Date(),
    hour: new Date(Date.now() + 9 * HOUR),
  });
  pages.push(`/videos/${byItself}/yes`);
  // A week with posts by hand, on every platform, some of them late.
  for (const [i, hours] of [-30, -6, 5, 29, 53].entries()) {
    const [v] = await db
      .insert(video)
      .values({
        channelId: ids[i % ids.length]!,
        title: `${TITLE} day ${i}`,
        topic: { type: "text", text: TITLE },
        status: "done",
      })
      .returning();
    await db.insert(post).values(
      (["instagram", "tiktok", "facebook", "youtube_shorts"] as const).map(
        (platform) => ({
          videoId: v!.id,
          platform,
          plannedAt: new Date(Date.now() + hours * HOUR),
        }),
      ),
    );
    if (i === 2) {
      pages.push(`/posts/${v!.id}/tiktok`);
      byHand = `/calendar?video=${v!.id}&platform=tiktok`;
    }
  }
  // Sample channels wear an avatar.
  const wearing = (await api.channels()).find(
    (c) => c.slug === "sample-terminal-tips",
  );
  if (wearing) pages.push(`/avatars/${wearing.id}`);
  pages.push(
    `/channels/${ids[1]}?tab=statistics`,
    `/channels/${ids[1]}?tab=videos`,
  );
  pages.push(
    "/videos?show=needs_you",
    "/topics?channel=all",
    "/channels?archived=true",
  );
  // The library: an item of every channel, and one channel's own instead of it.
  // Not through the API: it would say so in the inbox.
  await db.insert(libraryItem).values(
    [null, ids[1]!].map((channelId) => ({
      scope: channelId ? ("channel" as const) : ("global" as const),
      channelId,
      kind: "font" as const,
      key: WORD.toLowerCase(),
      version: 1,
      meta: { family: TITLE, about: WORD },
      licence: "OFL-1.1",
      source: `https://example.org/${WORD}/${WORD}`,
    })),
  );
  pages.push(`/library?kind=font&channel=${ids[1]}`);
  const voices = await nameVoices(lab);
  pages.push(voices[0]!);
  // The queue would go by the clock of Postgres, and nothing is made any more.
  await today(() => lab.queue.stop());
  await redate(lab);
  const [one] = await db.select().from(trendTopic).limit(1);
  return {
    pages,
    byHand,
    topic: `/topics/${one!.channelId}/${one!.id}`,
    voices,
  };
}

/** A week with every kind of post the calendar knows, some with a thumbnail,
    and more finished videos than fit. After the look at all pages: they are
    news in the inbox too. */
export async function fillWeek({ api, db }: Lab): Promise<{
  /** Its panel has a warning: the access ends before its hour. */
  warned: string;
  /** Nobody knows whether it is online: each platform has a status and a button. */
  asked: string;
  /** The same of one that failed. */
  failed: string;
  /** The hours of a channel that has some. */
  hours: string;
}> {
  const by = (await api.channels()).find((c) => c.slug === "hard-2")!;
  // Any file: this Studio's clock is not the store's, so no page gets a picture,
  // only the room for it.
  const [spare] = await db
    .select()
    .from(asset)
    .where(eq(asset.kind, "reference"))
    .limit(1);
  const film = async (videoId: string) => {
    const id = randomUUID();
    await db.insert(asset).values({
      ...{ ...spare!, id, kind: "final", videoId },
      objectKey: `60d/${id}`,
      sha256: id.replaceAll("-", "").repeat(2),
    });
    return id;
  };
  const on = ["instagram", "facebook", "youtube_shorts"] as const;
  await db
    .insert(channelPosting)
    .values({
      channelId: by.id,
      hours: [{ time: "21:00", days: [1, 2, 3, 4, 5, 6, 7] }],
      timeZone: "Europe/Paris",
      before: "yes",
    })
    .onConflictDoNothing();
  await db
    .insert(account)
    .values(
      on.map((platform) => ({
        ...{ channelId: by.id, platform, externalId: platform },
        ...{ name: LONG_NAME, sealed: "" },
        connectedAt: new Date(NOW),
        checkedAt: new Date(NOW),
        // Before the last posts of the week: their panel has a warning.
        endsAt: new Date(Date.parse(NOW) + 40 * HOUR),
      })),
    )
    .onConflictDoNothing();
  const finished = async (n: number) => {
    const [v] = await db
      .insert(video)
      .values({
        channelId: by.id,
        title: n % 2 ? `${TITLE} kind ${n}` : `${WORD} ${n}`,
        topic: { type: "text", text: TITLE },
        status: "done",
        createdAt: new Date(Date.parse(NOW) - n * HOUR),
      })
      .returning();
    const final = await film(v!.id);
    await db.insert(step).values(
      STEP_KINDS.map((kind) => ({
        ...{ videoId: v!.id, kind, version: 1 },
        status: "approved" as const,
        input: {},
        output:
          kind === "final"
            ? { durationMs: 40_000, videoAssetId: final }
            : kind === "thumbnail"
              ? thumbnailOutput(spare!.id, spare!.id)
              : kind === "publish_pack"
                ? {
                    coverTitle: WORD,
                    posts: {
                      instagram: { caption: TITLE },
                      facebook: { text: TITLE },
                      tiktok: { caption: TITLE },
                      youtube_shorts: { title: "Ports", description: TITLE },
                    },
                    hashtags: ["#git", "#devtips", "#terminal"],
                    ctaKeyword: null,
                    coverAssetId: randomUUID(),
                    zipAssetId: randomUUID(),
                  }
                : null,
      })),
    );
    return v!.id;
  };
  const kinds: [hours: number, its: Partial<typeof post.$inferInsert>][] = [
    [-50, { state: "sending", postedAt: new Date(NOW) }],
    [-26, { state: "failed", problem: "film_refused" }],
    [-2, { state: "ask", problem: "unsure" }],
    [0.5, { state: "planned", approvedAt: new Date(NOW) }],
    [1, { state: "stopped" }],
    [-0.1, { state: "sending" }],
    [30, { state: "planned" }],
    [54, { state: "planned" }],
    [78, { state: "hand" }],
    [102, { state: "planned" }],
  ];
  let warned = "";
  let asked = "";
  let failed = "";
  for (const [n, [hours, its]] of kinds.entries()) {
    const videoId = await finished(n);
    const panel = `/calendar?video=${videoId}&platform=instagram`;
    if (hours === 54) warned = panel;
    if (its.state === "ask") asked = panel;
    if (its.state === "failed") failed = panel;
    await db.insert(post).values(
      on.map((platform) => ({
        ...{ videoId, platform, channelId: by.id },
        plannedAt: new Date(Date.parse(NOW) + hours * HOUR),
        ...its,
      })),
    );
  }
  // Without a date.
  for (let n = 10; n < 18; n += 1) await finished(n);
  await db.insert(event).values(
    [[...on], [on[2]]].map((platforms) => ({
      ...{ type: "post_published" as const, actor: "system" as const },
      ...{ channelId: by.id, at: new Date(NOW), data: { platforms } },
    })),
  );
  return { warned, asked, failed, hours: `/channels/${by.id}?tab=posting` };
}
