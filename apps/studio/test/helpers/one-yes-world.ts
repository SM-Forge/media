import type {
  AutopilotChanges,
  Platform,
  PostingPlatform,
} from "@media/schema";
import { asc, eq } from "drizzle-orm";
import { vi } from "vitest";
import { planByItself } from "../../src/autopilot/one-yes.js";
import {
  account,
  autopilotChannel,
  autopilotDecision,
  autopilotStart,
  channelPosting,
  step,
  video,
} from "../../src/db/schema.js";
import { readData } from "../../src/notify/post-cards.js";
import {
  AT,
  HOUR,
  MINUTE,
  postingWorld,
  type PostingWorld,
} from "./posting-world.js";

// A channel with an Autopilot, for the tests of the one yes (#401, ADR-M27). The
// hour is 18:00 in Paris, on Wednesday 6 January; simulated platforms and Telegram.

export const ON: readonly PostingPlatform[] = ["instagram", "youtube_shorts"];
export const DAY = 24 * HOUR;
export let world: PostingWorld;
export let studio: ReturnType<PostingWorld["studio"]>;
export let id: string;
export const db = () => world.db;

export const open = async () => {
  world = await postingWorld();
};
export const close = () => world.drop();
/** The video the helpers are about, where none is named. */
export const use = (videoId: string) => (id = videoId);

/** Another process of the Studio; `alive` as in `PostingWorld.studio`. */
export const restart = (alive?: () => boolean) =>
  (studio = world.studio(alive));

/** A channel that posts at 18:00, and its Autopilot. `gentle` 0: no first videos. */
export async function begin(
  its: AutopilotChanges = {},
  more: Partial<typeof channelPosting.$inferInsert> = {},
) {
  await db().delete(autopilotDecision);
  await db().delete(autopilotStart);
  await world.begin(ON, {
    hours: [{ time: "18:00", days: [1, 2, 3, 4, 5, 6, 7] }],
    before: "nothing",
    ...more,
  });
  await db().delete(video);
  await db()
    .insert(autopilotChannel)
    .values({
      channelId: world.channelId,
      on: true,
      changes: { gentle: 0, ...its },
    })
    .onConflictDoNothing();
  vi.setSystemTime(AT - 20 * HOUR);
  studio = world.studio();
}

/** The Autopilot has made one for this hour, and it is finished now. */
export async function finished(title = "First text", hour: number | null = AT) {
  const videoId = await world.finished(title);
  await db()
    .insert(autopilotStart)
    .values({
      channelId: world.channelId,
      videoId,
      startedAt: new Date(),
      hour: hour === null ? null : new Date(hour),
    });
  await finish(videoId, title);
  return videoId;
}
/** Its last step passed, as `advance` does it. */
export const finish = (videoId = id, title = "First text") =>
  db().transaction(async (tx) => {
    await tx.update(video).set({ status: "done" }).where(eq(video.id, videoId));
    await tx
      .update(step)
      .set({ status: "approved" })
      .where(eq(step.videoId, videoId));
    await (await planByItself(tx, {
      id: videoId,
      channelId: world.channelId,
      title,
    }))!();
  });

export const offer = (of = id) => studio.oneYes.offer(of);
export const yes = async (of = id) => {
  const { seen, hour } = await offer(of);
  return studio.oneYes.yes(of, { seen, at: hour! });
};
export const row = (platform: PostingPlatform = "instagram", of = id) =>
  world.row(platform, of);
/** The Studio runs at these minutes from the hour. */
export async function run(...minutes: number[]) {
  for (const m of minutes) {
    vi.setSystemTime(AT + m * MINUTE);
    await studio.sending.run();
    await world.work(studio.sending);
    await studio.messages.run();
  }
}
export const AROUND = [-5, -4, -2, 0, 1, 2, 3, 5, 8, 12];
export const isOut = async (of = id) =>
  (await row("instagram", of))?.postedAt != null;
export const log = async () =>
  (
    await db()
      .select({ kind: autopilotDecision.kind })
      .from(autopilotDecision)
      .orderBy(asc(autopilotDecision.at), asc(autopilotDecision.id))
  ).map((d) => d.kind);
export const texts = () => world.chat.map((m) => m.card.text);
export async function press(
  answer: "yes" | "stop" | "now",
  n = world.chat.length,
) {
  const message = world.chat[n - 1]!;
  const data = message.card.buttons
    .flat()
    .flatMap((b) => ("data" in b ? b.data : []))
    .find((d) => readData(d)?.answer === answer)!;
  const its = { id: `p${n}`, messageId: message.id, data };
  await studio.messages.press(its, { together: [its], waitedMs: 0 });
}

export const rewrite = async (title: string) => {
  await db()
    .update(step)
    .set({
      output: {
        coverTitle: "One",
        posts: Object.fromEntries(
          (
            [
              ["instagram", { caption: title }],
              ["facebook", { text: title }],
              ["tiktok", { caption: title }],
              ["youtube_shorts", { title, description: title }],
            ] as [Platform, object][]
          ).map((p) => p),
        ),
        hashtags: ["#git", "#devtips", "#terminal"],
        ctaKeyword: null,
      },
    })
    .where(eq(step.kind, "publish_pack"));
};
export const draw = async () => {
  const jpegAssetId = await world.film(id, "thumbnail_jpeg");
  await db()
    .update(step)
    .set({ output: { options: [{ jpegAssetId }], choice: { option: 0 } } })
    .where(eq(step.kind, "thumbnail"));
};
export const refilm = async () => {
  const videoAssetId = await world.film(id);
  await db()
    .update(step)
    .set({ output: { durationMs: 41_000, videoAssetId } })
    .where(eq(step.kind, "final"));
};
export const reconnect = async () => {
  await db().update(account).set({ externalId: "another" });
};

/** Pause after the claim commits, before the sender starts its platform call. */
export function beforePublish(work: () => Promise<void>) {
  const sender = studio.sending as unknown as {
    call(claim: { call: string; platform: string }): Promise<unknown>;
  };
  const call = sender.call.bind(sender);
  const spy = vi.spyOn(sender, "call").mockImplementation(async (claim) => {
    if (claim.call === "publish" && claim.platform === "instagram") {
      spy.mockRestore();
      await work();
    }
    return call(claim);
  });
  return spy;
}
