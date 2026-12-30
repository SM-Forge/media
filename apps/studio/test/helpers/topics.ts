import type { Db } from "../../src/db/client.js";
import { trendScan, trendTopic } from "../../src/db/schema.js";
import { topicTimeline } from "../../src/trends/history.js";

/** Says that a video of a test was made from a topic; returns what its history says. */
export async function fromTopic(
  db: Db,
  channelId: string,
  videoId: string,
): Promise<() => Promise<string[]>> {
  const [scan] = await db
    .insert(trendScan)
    .values({
      channelId,
      date: "2026-12-30",
      status: "done",
      input: {} as never,
    })
    .returning();
  await db.insert(trendTopic).values({
    scanId: scan!.id,
    channelId,
    videoId,
    status: "used",
    rank: 1,
    title: "Its topic",
    url: "https://example.org/topic",
    source: { type: "hacker_news" },
    signal: "a signal",
    score: 50,
    why: "why",
    angle: "angle",
    keys: ["url:example.org/topic"],
  });
  return async () =>
    (await topicTimeline(db, { channelId, videoId })).entries
      .map((e) => `${e.actor} ${e.kind}`)
      .reverse();
}
