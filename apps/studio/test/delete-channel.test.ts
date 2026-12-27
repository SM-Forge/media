import { randomUUID } from "node:crypto";
import type { StepKind, VoiceConfig } from "@media/schema";
import { count, eq, inArray, like, sql } from "drizzle-orm";
import {
  afterAll,
  afterEach,
  beforeAll,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import {
  asset,
  avatarVersion,
  blindTest,
  channel,
  channelReference,
  event,
  jobRun,
  libraryItem,
  objectDeletion,
  post,
  step,
  styleRun,
  trendScan,
  trendTopic,
  video,
  videoComment,
  voice,
  voiceSample,
  voiceTake,
  voiceVersion,
} from "../src/db/schema.js";
import { ChannelDeletion } from "../src/channels/delete.js";
import { PipelineService } from "../src/pipeline/service.js";
import { StartService } from "../src/pipeline/starts.js";
import { VideoService } from "../src/videos/service.js";
import { channelInput } from "./helpers/fixtures.js";
import { startLab } from "./helpers/lab.js";

// V12-93: a channel goes with all its content, and nothing else does.

let lab: Awaited<ReturnType<typeof startLab>>;
beforeAll(async () => {
  lab = await startLab();
}, 60_000);
afterEach(() => vi.restoreAllMocks());
afterAll(async () => lab?.stop());

type Kind =
  "final" | "visual" | "library" | "brand" | "reference" | "voice_sample";
const HOUR = 3_600_000;
const topic = { type: "text" as const, text: "A made-up topic" };

let made = 0;
async function newChannel(over: Partial<typeof channel.$inferInsert> = {}) {
  made += 1;
  const slug = `made-up-${made}`;
  const [c] = await lab.db
    .insert(channel)
    .values({ ...channelInput(slug), name: `Made up ${made}`, ...over })
    .returning();
  return c!;
}
type Row = Awaited<ReturnType<typeof newChannel>>;

/** A file with its object; `c` undefined: of no channel. */
async function file(kind: Kind, c?: Row, videoId?: string) {
  const mime = kind === "reference" ? "video/mp4" : "audio/wav";
  const { assetId, uploadUrl } = await lab.assets.create(
    { kind, bytes: 4, sha256: "a".repeat(64), mime },
    { videoId, channelId: c?.id, channelSlug: c?.slug },
  );
  const put = await fetch(uploadUrl, {
    method: "PUT",
    body: "file",
    headers: { "content-type": mime },
  });
  expect(put.ok).toBe(true);
  await lab.assets.verify([assetId]);
  return assetId;
}
async function newVideo(
  c: Row,
  status: "in_progress" | "done" | "rejected",
  steps: [StepKind, typeof step.$inferInsert.status, object?][] = [],
  over: Partial<typeof video.$inferInsert> = {},
) {
  const [v] = await lab.db
    .insert(video)
    .values({ channelId: c.id, title: "Made up", topic, status, ...over })
    .returning();
  if (steps.length)
    await lab.db.insert(step).values(
      steps.map(([kind, status, output]) => ({
        videoId: v!.id,
        kind,
        status,
        version: 1,
        output,
      })),
    );
  return v!.id;
}
const clone = (...sampleAssetIds: string[]): VoiceConfig =>
  ({ source: "clone", engine: "chatterbox", sampleAssetIds }) as VoiceConfig;
async function newVoice(name: string, config: VoiceConfig) {
  const [v] = await lab.db
    .insert(voice)
    .values({ name, language: "en" })
    .returning();
  const [version] = await lab.db
    .insert(voiceVersion)
    .values({ voiceId: v!.id, version: 1, config })
    .returning();
  return { id: v!.id, versionId: version!.id };
}
const item = (assetId: string, key: string, c?: Row) => ({
  scope: c ? ("channel" as const) : ("global" as const),
  channelId: c?.id,
  kind: "sfx" as const,
  key,
  version: 1,
  licence: "CC0",
  source: "owner",
  assetId,
});
const rows = async (ids: string[]) =>
  (
    await lab.db
      .select({ id: asset.id })
      .from(asset)
      .where(inArray(asset.id, ids))
  ).map((a) => a.id);
async function objects(under = ""): Promise<string[]> {
  const keys: string[] = [];
  for await (const o of lab.store.list("", AbortSignal.timeout(10_000)))
    if (o.Key?.includes(under)) keys.push(o.Key);
  return keys.sort();
}
const remove = (c: Row, voiceIds: string[] = []) =>
  lab.api.deleteChannel(c.id, { name: c.name, voiceIds });
const gone = async (c: Row) =>
  (await lab.db.select().from(channel).where(eq(channel.id, c.id))).length ===
  0;

/** All that a channel can hold, and what others share with it. */
async function full(c: Row, other: Row) {
  const { db } = lab;
  const films: string[] = [];
  const making = await lab.api.createVideo({
    channelId: c.id,
    title: "Being made",
    topic,
  });
  await lab.api.createVideo({
    channelId: c.id,
    title: "Waits for its hour",
    topic,
    startAt: new Date(Date.now() + 5 * HOUR).toISOString(),
  });
  for (const status of [
    "pending",
    "waiting_owner",
    "failed",
    "stale",
    "paused_usage_limit",
  ] as const)
    await newVideo(c, "in_progress", [
      ["topic", "approved"],
      ["research", status],
    ]);
  const done: string[] = [];
  for (let i = 0; i < 3; i += 1) {
    const id = await newVideo(c, "done");
    const film = await file("final", c, id);
    films.push(film);
    await db.insert(step).values({
      videoId: id,
      kind: "final",
      version: 1,
      status: "approved",
      output: { videoAssetId: film },
    });
    done.push(id);
  }
  await newVideo(c, "rejected", [["research", "failed"]]);
  // Planned, posted, and a film past its days.
  await lab.api.planPosts(done[0]!, {
    platforms: ["instagram"],
    plannedAt: new Date(Date.now() + HOUR).toISOString(),
  });
  await db.insert(post).values({
    videoId: done[1]!,
    platform: "tiktok",
    plannedAt: new Date(),
    postedAt: new Date(),
    link: "https://example.com/p",
  });
  await lab.api.keepFilm(done[2]!, true);
  const [final] = await db
    .select()
    .from(step)
    .where(eq(step.videoId, done[1]!));
  await db.insert(videoComment).values({
    videoId: done[1]!,
    stepId: final!.id,
    atMs: 1,
    text: "Private",
    context: { scene: null, words: "" },
  });
  // Shared by two videos of this channel only.
  const inside = await file("visual", c, done[0]);
  await db
    .update(step)
    .set({ input: { picture: inside } })
    .where(eq(step.videoId, done[1]!));

  const reference = await file("reference", c);
  await db
    .insert(channelReference)
    .values({ assetId: reference, channelId: c.id, name: "One" });
  await db.insert(styleRun).values({
    channelId: c.id,
    status: "paused_usage_limit",
    input: { referenceAssetIds: [reference], agentOrder: ["claude-cli"] },
  });
  const ownSound = await file("library", c);
  await db.insert(libraryItem).values(item(ownSound, `own-${c.slug}`, c));
  const logo = await file("brand", c);
  await db
    .update(channel)
    .set({ brandKit: { ...c.brandKit, logoAssetId: logo } })
    .where(eq(channel.id, c.id));
  await db.insert(avatarVersion).values({
    channelId: c.id,
    version: 1,
    avatar: { seed: "a", look: {}, presence: "scenes" } as never,
  });
  await lab.trends.scan(c.id);

  // Used elsewhere: they stay.
  const [picture, sound, theirLogo, globalSound] = [
    await file("visual", c, done[0]),
    await file("library", c, done[1]),
    await file("brand", c),
    await file("library", c),
  ];
  await newVideo(other, "done", [
    ["storyboard", "approved", { props: JSON.stringify({ picture }) }],
  ]);
  await db
    .insert(libraryItem)
    .values([
      item(sound, `theirs-${c.slug}`, other),
      item(globalSound, `global-${c.slug}`),
    ]);
  await db
    .update(channel)
    .set({ brandKit: { ...other.brandKit, logoAssetId: theirLogo } })
    .where(eq(channel.id, other.id));
  return {
    making,
    inside,
    goes: [...films, inside, reference, ownSound, logo],
    stays: [picture, sound, theirLogo, globalSound],
  };
}

/** Every row of the other channels and of nobody, and the objects of these files. */
async function rest(other: Row) {
  const { db } = lab;
  const n = async (q: Promise<{ n: number }[]>) => (await q)[0]!.n;
  return {
    channel: await db.select().from(channel).where(eq(channel.id, other.id)),
    videos: await db
      .select()
      .from(video)
      .where(eq(video.channelId, other.id))
      .orderBy(video.id),
    steps: await db
      .select()
      .from(step)
      .innerJoin(video, eq(video.id, step.videoId))
      .where(eq(video.channelId, other.id))
      .orderBy(step.id),
    items: await n(
      db
        .select({ n: count() })
        .from(libraryItem)
        .where(eq(libraryItem.channelId, other.id)),
    ),
    global: await n(
      db
        .select({ n: count() })
        .from(libraryItem)
        .where(eq(libraryItem.scope, "global")),
    ),
    files: await n(
      db
        .select({ n: count() })
        .from(asset)
        .where(eq(asset.channelId, other.id)),
    ),
    events: await n(
      db
        .select({ n: count() })
        .from(event)
        .where(eq(event.channelId, other.id)),
    ),
    objects: await objects(`/${other.slug}/`),
  };
}

test("deletes a channel whole, and nothing of the others", async () => {
  const { db, api } = lab;
  const other = await newChannel();
  const c = await newChannel({
    topicSources: [{ type: "hacker_news" }] as never,
  });
  const { goes, stays } = await full(c, other);
  const otherVideo = await newVideo(other, "done");
  await file("final", other, otherVideo);
  const theirs = await api.createVideo({
    channelId: other.id,
    title: "Theirs",
    topic,
  });
  const before = await rest(other);
  await lab.store.write("backups/postgres/made-up.dump", Buffer.from("x"), "a");

  const plan = await api.channelDeletion(c.id);
  expect(plan).toMatchObject({
    videos: 11,
    making: 7,
    planned: 1,
    posted: 1,
    keptFilms: 1,
    references: 1,
    libraryItems: 1,
    files: goes.length,
    bytes: goes.length * 4,
    recordings: 0,
    voices: [],
  });
  // Asking changes nothing.
  expect(await rows([...goes, ...stays])).toHaveLength(11);
  const jobs = (
    await db.execute<{ id: string; data: object }>(
      sql`select id, data from pgboss.job where state in ('created','active','retry')`,
    )
  ).rows;
  expect(jobs).toHaveLength(3);

  await remove(c);

  expect(await gone(c)).toBe(true);
  for (const [table, column] of [
    [video, video.channelId],
    [trendScan, trendScan.channelId],
    [trendTopic, trendTopic.channelId],
    [styleRun, styleRun.channelId],
    [channelReference, channelReference.channelId],
    [avatarVersion, avatarVersion.channelId],
    [libraryItem, libraryItem.channelId],
    [asset, asset.channelId],
    [event, event.channelId],
  ] as const)
    expect(await db.select().from(table).where(eq(column, c.id))).toEqual([]);
  expect(await db.select().from(post)).toEqual([]);
  expect(await db.select().from(videoComment)).toEqual([]);
  // The only work left is the other channel's.
  const live = (
    await db.execute<{ data: { stepId: string } }>(
      sql`select data from pgboss.job where state in ('created','active','retry')`,
    )
  ).rows;
  const [research] = (await api.video(theirs.id)).steps.slice(-1);
  expect(live.map((j) => j.data.stepId)).toEqual([research!.id]);

  expect(await rows(goes)).toEqual([]);
  expect((await rows(stays)).sort()).toEqual([...stays].sort());
  const left = await objects(`/${c.slug}/`);
  expect(left).toHaveLength(stays.length);
  for (const id of stays) {
    expect(left.some((key) => key.endsWith(id))).toBe(true);
    expect((await fetch(await api.assetUrl(id))).status).toBe(200);
  }
  expect(await objects("backups/")).toEqual(["backups/postgres/made-up.dump"]);
  expect(await rest(other)).toEqual(before);

  // One line, with the name it had.
  const said = await db
    .select()
    .from(event)
    .where(like(event.type, "channel%"));
  expect(said).toEqual([
    expect.objectContaining({
      type: "channel_deleted",
      actor: "owner",
      channelId: null,
      data: { name: c.name },
    }),
  ]);
  expect(
    await db.select().from(event).where(eq(event.type, "video_deleted")),
  ).toEqual([]);
  await remove(other);
  // Asked again: there is no such channel.
  await expect(remove(c)).rejects.toMatchObject({ status: 404 });
});

test("its name must match, the sample channel is refused, an archived one goes", async () => {
  const c = await newChannel({ archivedAt: new Date() });
  await expect(
    lab.api.deleteChannel(c.id, { name: "Another" }),
  ).rejects.toMatchObject({ status: 422 });
  const [row] = await lab.db.select().from(channel).where(eq(channel.id, c.id));
  expect(row!.deletingAt).toBeNull();
  await remove(c);
  expect(await gone(c)).toBe(true);
  const sample = await newChannel({ sample: true });
  await expect(remove(sample)).rejects.toMatchObject({ status: 409 });
  await lab.db.delete(channel).where(eq(channel.id, sample.id));
});

test("FR-VO-8: a voice stays with its recording unless the owner says so", async () => {
  const { db, api } = lab;
  const other = await newChannel();
  const c = await newChannel();
  const [spoken, chosen, shared, lonely, labOnly] = [
    await file("voice_sample", c),
    await file("voice_sample"),
    await file("voice_sample", c),
    await file("voice_sample", c),
    await file("voice_sample"),
  ];
  const kept = await newVoice("Kept", clone(spoken));
  const goes = await newVoice("Goes", clone(chosen));
  const both = await newVoice("Both", clone(shared));
  await newVoice("Not of this channel", clone(labOnly));
  await db
    .update(channel)
    .set({ voice: clone(spoken), voiceVersionId: kept.versionId })
    .where(eq(channel.id, c.id));
  for (const v of [goes, both])
    await newVideo(c, "done", [], { voiceVersionId: v.versionId });
  await db
    .update(channel)
    .set({ voice: clone(shared), voiceVersionId: both.versionId })
    .where(eq(channel.id, other.id));
  await db.insert(voiceSample).values(
    [spoken, chosen, lonely].map((assetId) => ({
      assetId,
      name: "A recording",
      durationMs: 1_000,
      quality: "clean" as const,
    })),
  );
  // It was tried: what is made does not need the recording any more.
  const [heard] = await db
    .insert(blindTest)
    .values({
      language: "en",
      entries: [
        { name: "Goes v1", voice: clone(chosen), versionId: goes.versionId },
      ],
      rounds: [],
    })
    .returning();
  await db.insert(voiceTake).values({
    voiceId: goes.id,
    language: "en",
    text: "Hello",
    config: clone(chosen),
    pace: {} as never,
    status: "failed",
    speechKey: "k",
  });

  const plan = await api.channelDeletion(c.id);
  expect(plan.voices.map((v) => v.name)).toEqual(["Goes", "Kept"]);
  // The recording no voice has.
  expect(plan.recordings).toBe(1);
  await expect(remove(c, [both.id])).rejects.toThrow(
    "Another channel uses Both",
  );
  expect(await gone(c)).toBe(false);

  await remove(c, [goes.id]);
  expect((await api.voices()).map((v) => v.name).sort()).toEqual([
    "Both",
    "Kept",
    "Not of this channel",
  ]);
  expect(
    (await rows([spoken, chosen, shared, lonely, labOnly])).sort(),
  ).toEqual([spoken, shared, labOnly].sort());
  for (const id of [spoken, shared, labOnly])
    expect((await fetch(await api.assetUrl(id))).status).toBe(200);
  expect(await objects(chosen)).toEqual([]);
  expect(await db.select().from(blindTest)).toHaveLength(1);
  await db.delete(blindTest).where(eq(blindTest.id, heard!.id));
  await db.delete(voiceTake);
});

test("a voice another channel takes during the deletion stays", async () => {
  const { db } = lab;
  const [c, other] = [await newChannel(), await newChannel()];
  const recording = await file("voice_sample", c);
  const v = await newVoice("Taken late", clone(recording));
  const original = ChannelDeletion.prototype.finish;
  vi.spyOn(ChannelDeletion.prototype, "finish").mockImplementationOnce(
    async function (this: ChannelDeletion, ...args) {
      await db
        .update(channel)
        .set({ voice: clone(recording), voiceVersionId: v.versionId })
        .where(eq(channel.id, other.id));
      return original.apply(this, args);
    },
  );
  await remove(c, [v.id]);
  expect(await gone(c)).toBe(true);
  expect(await rows([recording])).toEqual([recording]);
  expect(await db.select().from(voice).where(eq(voice.id, v.id))).toHaveLength(
    1,
  );
});

test("nothing new starts once it is marked, whatever comes at that moment", async () => {
  const { db, api, jobs } = lab;
  const c = await newChannel({
    topicSources: [{ type: "hacker_news" }] as never,
  });
  const v = await api.createVideo({ channelId: c.id, title: "V", topic });
  const done = await newVideo(c, "done");
  const gate = await newVideo(c, "in_progress", [
    ["topic", "approved"],
    ["research", "waiting_owner", {}],
  ]);
  const hour = await api.createVideo({
    channelId: c.id,
    title: "Later",
    topic,
    startAt: new Date(Date.now() + HOUR).toISOString(),
  });
  const { id: scanId } = await lab.trends.scan(c.id);
  const [t] = await db
    .insert(trendTopic)
    .values({
      scanId,
      channelId: c.id,
      rank: 1,
      title: "T",
      url: "https://example.org/t",
      source: { type: "hacker_news" } as never,
      signal: "",
      score: 1,
      why: "",
      angle: "",
      keys: [],
    })
    .returning();
  // A worker has a job of it.
  const claimed = [];
  for (let i = 0; i < 2; i += 1)
    claimed.push(await jobs.claim({ waitMs: 1_000, pollMs: 10 }));
  expect(claimed.map((j) => j?.kind).sort()).toEqual([
    "research",
    "trend_scan",
  ]);

  // Held between the stop and the first video that goes.
  let reached!: () => void;
  let release!: () => void;
  const stopped = new Promise<void>((r) => (reached = r));
  const go = new Promise<void>((r) => (release = r));
  const original = VideoService.prototype.deleteMany;
  vi.spyOn(VideoService.prototype, "deleteMany").mockImplementationOnce(
    async function (this: VideoService, ...args) {
      reached();
      await go;
      return original.apply(this, args);
    },
  );
  onTestFinished(release);
  const deletion = remove(c);
  await stopped;

  const refused = [
    api.createVideo({ channelId: c.id, title: "New", topic }),
    api.videoFromTopic(t!.id, undefined),
    api.scanTopics(c.id),
    api.writeStyle(c.id),
    api.planPosts(done, {
      platforms: ["instagram"],
      plannedAt: new Date(Date.now() + HOUR).toISOString(),
    }),
    api.setArchived(c.id, false),
    api.updateChannel(c.id, channelInput(c.slug) as never),
    api.createLibraryItem({
      ...item(randomUUID(), "late", c),
      channelId: c.id,
    } as never),
  ];
  for (const r of await Promise.allSettled(refused))
    expect(r.status, JSON.stringify(r)).toBe("rejected");
  const upload = await lab.post("/api/assets", {
    kind: "library",
    bytes: 1,
    sha256: "a".repeat(64),
    mime: "audio/wav",
    channelId: c.id,
  });
  expect(upload.statusCode).toBe(409);
  // An approval, the hour that comes, the repair pass and the next claim.
  const [waits] = await db
    .select()
    .from(step)
    .where(sql`${step.videoId} = ${gate} and ${step.kind} = 'research'`);
  await expect(
    api.gate(waits!.id, { action: "approve" }),
  ).rejects.toMatchObject({ status: 409 });
  const pipeline = new PipelineService(db, jobs);
  const starts = new StartService(db, pipeline);
  expect(await starts.due(new Date(Date.now() + 2 * HOUR))).toEqual([]);
  await expect(starts.now(hour.id)).rejects.toThrow();
  expect(await pipeline.repair()).toEqual([]);
  expect(await jobs.claim({ waitMs: 0, pollMs: 1 })).toBeUndefined();
  // The worker hears it at its next heartbeat, and its late reports change nothing.
  for (const job of claimed) {
    const beat = await lab.post(`/api/worker/jobs/${job!.id}/heartbeat`, {
      attempt: 1,
    });
    expect(beat.statusCode).toBe(409);
    expect(
      await jobs.fail(job!.id, { reason: "error", detail: "late", attempt: 1 }),
    ).toEqual({ status: "ignored" });
  }
  // It does not look whole, nor alive.
  expect((await api.channels()).some((x) => x.id === c.id)).toBe(false);
  const listed = (await api.channels({ archived: true })).find(
    (x) => x.id === c.id,
  );
  expect(listed?.deletingAt).not.toBeNull();
  expect((await api.video(v.id)).status).toBe("rejected");

  release();
  await deletion;
  expect(await gone(c)).toBe(true);
  expect(await db.select().from(jobRun)).toEqual([]);
});

test("creating, planning, claiming and uploading against the deletion: no deadlock, nothing left", async () => {
  const { db, api, jobs } = lab;
  for (let round = 0; round < 6; round += 1) {
    const c = await newChannel({
      topicSources: [{ type: "hacker_news" }] as never,
    });
    const done: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      const id = await newVideo(c, "done");
      await file("final", c, id);
      done.push(id);
      await api.createVideo({ channelId: c.id, title: `V${i}`, topic });
    }
    const all = await Promise.allSettled([
      ...done.map((id) =>
        api.planPosts(id, {
          platforms: ["instagram"],
          plannedAt: new Date(Date.now() + HOUR).toISOString(),
        }),
      ),
      jobs.claim({ waitMs: 200, pollMs: 5 }),
      api.createVideo({ channelId: c.id, title: "Late", topic }),
      remove(c),
      jobs.claim({ waitMs: 200, pollMs: 5 }),
      lab.trends.scan(c.id),
      file("library", c),
      api.createVideo({ channelId: c.id, title: "Later", topic }),
      file("final", c, done[0]),
      remove(c),
    ]);
    const reasons = all.flatMap((r) =>
      r.status === "rejected" ? [String(r.reason)] : [],
    );
    expect(reasons.join("\n")).not.toMatch(/deadlock|internal error/);
    expect(await gone(c), reasons.join("\n")).toBe(true);
    // An upload that landed after the last look at the bucket is queued.
    const queued = new Set(
      (await db.select().from(objectDeletion)).map((q) => q.objectKey),
    );
    for (const key of await objects(`/${c.slug}/`))
      expect(queued.has(key), key).toBe(true);
    expect(
      await db
        .select()
        .from(asset)
        .where(like(asset.objectKey, `%/${c.slug}/%`)),
    ).toEqual([]);
  }
  expect(await jobs.claim({ waitMs: 0, pollMs: 1 })).toBeUndefined();
}, 60_000);

test.each(["stop", "videos", "finish", "bucket"] as const)(
  "stopped at %s, it goes on when it is asked again",
  async (stage) => {
    const { db, api, jobs } = lab;
    const other = await newChannel();
    const c = await newChannel({
      topicSources: [{ type: "hacker_news" }] as never,
    });
    const { goes, stays } = await full(c, other);
    // Two batches.
    for (let i = 0; i < 12; i += 1) await newVideo(c, "done");
    const before = await rest(other);
    const crash = new Error("the Studio stopped here");
    if (stage === "stop")
      vi.spyOn(jobs, "stopVideos").mockRejectedValueOnce(crash);
    if (stage === "videos") {
      const original = VideoService.prototype.deleteMany;
      let calls = 0;
      vi.spyOn(VideoService.prototype, "deleteMany").mockImplementation(
        async function (this: VideoService, ...args) {
          calls += 1;
          const keys = await original.apply(this, args);
          // The second batch is undone with its transaction.
          if (calls === 2) throw crash;
          return keys;
        },
      );
    }
    if (stage === "finish")
      vi.spyOn(ChannelDeletion.prototype, "finish").mockRejectedValueOnce(
        crash,
      );
    if (stage === "bucket")
      vi.spyOn(lab.store, "remove").mockRejectedValue(crash);

    if (stage === "bucket") {
      await remove(c);
      expect(await gone(c)).toBe(true);
      expect(await objects(`/${c.slug}/`)).toHaveLength(
        goes.length + stays.length,
      );
      vi.restoreAllMocks();
      // The daily job ends it, also after a restart.
      await lab.assets.sweep();
    } else {
      await expect(remove(c)).rejects.toMatchObject({ status: 500 });
      vi.restoreAllMocks();
      const half = await api.channel(c.id);
      expect(half.deletingAt).not.toBeNull();
      await expect(api.setArchived(c.id, false)).rejects.toThrow(
        "being deleted",
      );
      const left = (await api.channelDeletion(c.id)).videos;
      expect(left).toBe({ stop: 23, videos: 3, finish: 0 }[stage]);
      // The other channel works meanwhile.
      expect(await rest(other)).toEqual(before);
      await remove(c);
      expect(await gone(c)).toBe(true);
    }
    expect(await rows(goes)).toEqual([]);
    expect(await objects(`/${c.slug}/`)).toHaveLength(stays.length);
    expect(await rest(other)).toEqual(before);
  },
  30_000,
);
