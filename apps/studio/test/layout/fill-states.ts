import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import type { ScriptOutput, StepKind, StoryboardOutput } from "@media/schema";
import { channel, jobRun, step, video, worker } from "../../src/db/schema.js";
import type { Lab } from "../phone/browser.js";

// #506. States of a video that the pages of fill-hard.ts do not have. They come
// after the look at all pages: each would be one more row in many lists.

const fixture = <T>(name: string): T =>
  JSON.parse(
    readFileSync(
      new URL(`../../../worker/test/fixtures/${name}.json`, import.meta.url),
      "utf8",
    ),
  ) as T;

export interface States {
  /** Rejected while its storyboard and its voice waited. */
  rejected: string;
  /** A storyboard made again, with scenes as short as they get. */
  again: string;
  /** Made again, and failed. */
  failed: string;
  /** The worker shapes the mouth of an avatar. */
  mouth: string;
}

export async function fillStates({ db }: Lab): Promise<States> {
  const [at] = await db
    .select({ id: channel.id })
    .from(channel)
    .where(eq(channel.slug, "hard-2"));
  const createdAt = new Date("2025-06-01T09:00:00Z");
  type Made = Partial<typeof step.$inferInsert> & { kind: StepKind };
  const add = async (
    title: string,
    steps: Made[],
    more: Partial<typeof video.$inferInsert> = {},
  ) => {
    const topic = { type: "text" as const, text: title };
    const [v] = await db
      .insert(video)
      .values({ channelId: at!.id, title, topic, createdAt, ...more })
      .returning();
    return db
      .insert(step)
      .values(
        steps.map((s) => ({
          ...{ version: 1, status: "approved" as const, input: {}, createdAt },
          ...{ ...s, videoId: v!.id },
        })),
      )
      .returning();
  };
  const script = fixture<ScriptOutput>("script/en-script");
  const board = fixture<StoryboardOutput>("storyboard/plan");
  const input = {
    ...{ channelId: board.plan.channelId, language: "en", script },
    ...{ styleMd: "", captionStyle: "pop", comment: null },
    agentOrder: ["claude-cli"],
  };
  // Each scene twice, the second for a moment.
  const scenes = board.plan.scenes.flatMap((s) => [
    { ...s, durationMs: s.durationMs - 900 },
    { ...s, id: `${s.id}-more`, durationMs: 900 },
  ]);
  const short = { ...board, plan: { ...board.plan, scenes } };
  const before: Made[] = [
    { kind: "topic" },
    { kind: "research" },
    { kind: "script", output: script },
  ];
  const first: Made = { kind: "storyboard", input, output: board };
  const waits = { status: "waiting_owner" as const };
  const [rejected] = await add(
    "A video you rejected",
    [
      ...before,
      { ...first, ...waits, comment: "Off topic." },
      { kind: "voice", ...waits },
    ],
    { status: "rejected" },
  );
  const [again] = await add("A storyboard made again", [
    ...before,
    { ...first, ...waits },
    { ...first, ...waits, version: 2, output: short, comment: "Faster." },
  ]);
  const [failed] = await add("A storyboard that failed", [
    ...before,
    { ...first, ...waits },
    {
      ...{ ...first, version: 2, output: null, status: "failed" },
      failure: { reason: "timeout", detail: "It took too long." },
    },
  ]);
  const speaking = await add("A voice for an avatar", [
    ...before,
    first,
    { kind: "voice", status: "running", input: { lipSync: true } },
  ]);
  const now = new Date();
  await db
    .insert(worker)
    .values({ id: "states", lastSeenAt: now })
    .onConflictDoNothing();
  await db.insert(jobRun).values({
    ...{ jobId: speaking.at(-1)!.id, stepId: speaking.at(-1)!.id },
    ...{ kind: "voice", workerId: "states", attempt: 1, phase: "mouth" },
    ...{ startedAt: now, seenAt: now },
  });
  const page = (s: { videoId: string } | undefined, kind: StepKind) =>
    `/videos/${s!.videoId}?step=${kind}`;
  return {
    rejected: page(rejected, "storyboard"),
    again: page(again, "storyboard"),
    failed: page(failed, "storyboard"),
    mouth: page(speaking[0], "voice"),
  };
}
