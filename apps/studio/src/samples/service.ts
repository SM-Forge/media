import { randomUUID } from "node:crypto";
import { topicKeys, type Setup, type StepKind } from "@media/schema";
import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { recordEvent } from "../activity/events.js";
import { studioStatus } from "../activity/runs.js";
import { wearAvatar } from "../channels/avatars.js";
import type { ChannelDeletion } from "../channels/delete.js";
import type { Db } from "../db/client.js";
import {
  channel,
  event,
  post,
  step,
  trendScan,
  trendTopic,
  video,
} from "../db/schema.js";
import { ConflictError, errorCode } from "../errors.js";
import type { Tx } from "../pipeline/steps.js";
import {
  SAMPLE_CHANNELS,
  SAMPLE_HASHTAGS,
  SAMPLE_POSTS,
  SAMPLE_TOPICS,
  SAMPLE_VIDEOS,
  type SampleVideo,
} from "./content.js";

const HOUR = 60 * 60_000;

/** What is set up, and the sample workspace (PRD FR-UI-7). */
export class OnboardingService {
  constructor(
    private readonly db: Db,
    private readonly deletion: ChannelDeletion,
    private readonly telegram: boolean,
  ) {}

  async setup(): Promise<Setup> {
    const channels = await this.db
      .select({
        sample: channel.sample,
        // Saved in Voices, or cloned in the channel's own settings.
        voice: sql<boolean>`${channel.voiceVersionId} IS NOT NULL OR ${channel.voice} ->> 'source' = 'clone'`,
        avatar: sql<boolean>`coalesce(jsonb_typeof(${channel.avatar}) = 'object', false)`,
        archived: isNotNull(channel.archivedAt).mapWith(Boolean),
      })
      .from(channel);
    const own = channels.filter((c) => !c.sample && !c.archived);
    const [done] = await this.db
      .select({ id: video.id })
      .from(video)
      .innerJoin(channel, eq(channel.id, video.channelId))
      .where(and(eq(video.status, "done"), eq(channel.sample, false)))
      .limit(1);
    const [posted] = await this.db
      .select({ id: post.videoId })
      .from(post)
      .innerJoin(video, eq(video.id, post.videoId))
      .innerJoin(channel, eq(channel.id, video.channelId))
      .where(and(isNotNull(post.postedAt), eq(channel.sample, false)))
      .limit(1);
    const { workers } = await studioStatus(this.db);
    return {
      channel: own.length > 0,
      voice: own.some((c) => c.voice),
      avatar: own.some((c) => c.avatar),
      worker: workers.some((w) => w.state !== "offline"),
      telegram: this.telegram,
      video: done !== undefined,
      posted: posted !== undefined,
      sample: channels.some((c) => c.sample),
    };
  }

  async addSample(): Promise<Setup> {
    try {
      await this.db.transaction(async (tx) => {
        const ids = {} as Record<SampleVideo["channel"], string>;
        for (const [key, input] of Object.entries(SAMPLE_CHANNELS)) {
          const [c] = await tx
            .insert(channel)
            .values({ ...input, sample: true })
            .returning({ id: channel.id });
          ids[key as SampleVideo["channel"]] = c!.id;
          await wearAvatar(tx, c!.id, input.avatar!);
        }
        for (const [i, v] of SAMPLE_VIDEOS.entries())
          await addVideo(tx, v, ids[v.channel], SAMPLE_VIDEOS.length - i);
        await addTopics(tx, ids.terminal);
        await recordEvent(tx, { type: "sample_added", actor: "owner" });
      });
    } catch (error) {
      if (errorCode(error) === "23505")
        throw new ConflictError("the sample workspace is already there");
      throw error;
    }
    return this.setup();
  }

  /**
   * Removes the sample channels and all that is in them, and nothing else. A
   * removal that stopped half-way goes on when it is asked for again.
   */
  async removeSample(): Promise<Setup> {
    const samples = await this.db
      .select({ id: channel.id })
      .from(channel)
      .where(eq(channel.sample, true));
    if (samples.length > 0) {
      const ids = samples.map((c) => c.id);
      await this.db.transaction(async (tx) => {
        // Before the videos: an event does not keep its channel without it.
        await tx.delete(event).where(inArray(event.channelId, ids));
        await tx.delete(video).where(inArray(video.channelId, ids));
        await tx
          .update(channel)
          .set({ archivedAt: new Date() })
          .where(and(inArray(channel.id, ids), isNull(channel.archivedAt)));
      });
      for (const id of ids) await this.deletion.finish(id, { quiet: true });
      await recordEvent(this.db, { type: "sample_removed", actor: "owner" });
    }
    return this.setup();
  }
}

const NO_FILE = () => randomUUID();

async function addVideo(
  tx: Tx,
  v: SampleVideo,
  channelId: string,
  hoursAgo: number,
): Promise<void> {
  const at = new Date(Date.now() - hoursAgo * HOUR);
  const topic = { type: "text" as const, text: v.topic };
  const c = SAMPLE_CHANNELS[v.channel];
  const [created] = await tx
    .insert(video)
    .values({
      channelId,
      title: v.title,
      topic,
      status: v.finished ? "done" : "in_progress",
      createdAt: at,
    })
    .returning({ id: video.id });
  const videoId = created!.id;
  const common = { agentOrder: c.agentOrder, comment: null };
  const steps: [StepKind, object, object][] = [
    ["topic", {}, { title: v.title, topic }],
    [
      "research",
      { title: v.title, topic, language: c.language, ...common },
      v.brief,
    ],
  ];
  if (v.script)
    steps.push([
      "script",
      {
        title: v.title,
        language: c.language,
        brief: v.brief,
        styleMd: c.styleMd,
        ctaKeyword: c.ctaKeyword,
        ...common,
      },
      v.script,
    ]);
  if (v.script && v.storyboard)
    steps.push([
      "storyboard",
      {
        channelId,
        language: c.language,
        script: v.script,
        styleMd: c.styleMd,
        captionStyle: c.brandKit.captionStyle,
        avatar: true,
        presenter: false,
        ...common,
      },
      v.storyboard(channelId),
    ]);
  if (v.finished)
    // A sample has no files: the pages say so where one would play.
    steps.push(
      ["voice", {}, { audioAssetId: NO_FILE() }],
      ["preview", {}, { storyboardStepVersion: 1, voiceStepVersion: 1 }],
      [
        "final",
        {},
        {
          videoAssetId: NO_FILE(),
          durationMs: 34_000,
          integratedLufs: -14,
          truePeakDb: -1.5,
        },
      ],
      [
        "publish_pack",
        {},
        {
          coverTitle: "Stop pressing the up arrow",
          posts: SAMPLE_POSTS,
          hashtags: SAMPLE_HASHTAGS,
          ctaKeyword: c.ctaKeyword,
          zipAssetId: NO_FILE(),
          coverAssetId: NO_FILE(),
        },
      ],
    );
  await tx.insert(step).values(
    steps.map(([kind, input, output], i) => ({
      videoId,
      kind,
      version: 1,
      status:
        v.finished || i < steps.length - 1
          ? ("approved" as const)
          : ("waiting_owner" as const),
      input,
      output,
      createdAt: at,
    })),
  );
  if (v.finished)
    await tx.insert(post).values([
      {
        videoId,
        platform: "instagram",
        plannedAt: at,
        postedAt: at,
        link: "https://example.com/sample-post",
      },
      {
        videoId,
        platform: "tiktok",
        plannedAt: new Date(at.getTime() + 24 * HOUR),
      },
    ]);
}

async function addTopics(tx: Tx, channelId: string): Promise<void> {
  const now = new Date();
  const c = SAMPLE_CHANNELS.terminal;
  const source = c.topicSources[0]!;
  const [scan] = await tx
    .insert(trendScan)
    .values({
      channelId,
      date: now.toISOString().slice(0, 10),
      status: "done",
      input: {
        channel: { name: c.name, language: c.language, brief: c.topicBrief },
        sources: c.topicSources,
        exclude: [],
        pastTitles: [],
        agentOrder: c.agentOrder,
        date: now.toISOString().slice(0, 10),
      },
      candidates: SAMPLE_TOPICS.length,
      sources: [
        { source, status: "ok", items: SAMPLE_TOPICS.length, detail: "" },
      ],
      completedAt: now,
    })
    .returning({ id: trendScan.id });
  await tx.insert(trendTopic).values(
    SAMPLE_TOPICS.map((t, i) => ({
      ...t,
      scanId: scan!.id,
      channelId,
      rank: i + 1,
      source,
      signal: "a made-up signal",
      keys: topicKeys(t),
    })),
  );
}
