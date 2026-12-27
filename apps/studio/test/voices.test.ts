import { createHash, randomUUID } from "node:crypto";
import {
  Channel,
  ClaimedJob,
  DEFAULT_PACE,
  StudioStatus,
  Voice,
  VoiceList,
  VoiceSample,
  VoiceSampleList,
  VoiceTake,
  VoiceTakeList,
  VoiceTestInput,
  type EventPage,
  type VoiceConfig,
} from "@media/schema";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { buildServer } from "../src/index.js";
import { runMigrations } from "../src/db/migrate.js";
import { asset, voiceTake, voiceVersion } from "../src/db/schema.js";
import { JobQueue } from "../src/jobs/queue.js";
import { JobService } from "../src/jobs/service.js";
import { AssetService } from "../src/storage/assets.js";
import type { ObjectStore } from "../src/storage/object-store.js";
import { VoiceService } from "../src/voices/service.js";
import { freshDatabase } from "./helpers/db.js";
import { deleteChannel } from "./helpers/channels.js";
import { channelInput } from "./helpers/fixtures.js";
import { freshStore } from "./helpers/storage.js";

// V12-07a (PRD FR-VO-7, FR-VO-8): named voices whose versions never change, a
// channel that speaks with one of them, and test takes that reuse their
// speech when only the tone changes.
const TOKEN = "voices-token";
const auth = { authorization: `Bearer ${TOKEN}` };
const KOKORO = { source: "library", engine: "kokoro" } as const;
const HEART: VoiceConfig = { ...KOKORO, voice: "af_heart" };
const SIWIS: VoiceConfig = { ...KOKORO, voice: "ff_siwis" };

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let store: ObjectStore;
let queue: JobQueue;
let voices: VoiceService;
let jobs: JobService;
let app: FastifyInstance;
/** Moves the clock of the takes and of the assets. */
let ahead = 0;
const clock = () => new Date(Date.now() + ahead);
const DAY = 86_400_000;

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  store = await freshStore();
  const { db } = fresh.database;
  const assets = new AssetService(db, store, clock);
  queue = new JobQueue(fresh.url, {
    heartbeatSeconds: 10,
    monitorIntervalSeconds: 1,
    expireInSeconds: 60,
    retryDelaySeconds: 1,
  });
  voices = new VoiceService(db, queue, assets, clock);
  jobs = new JobService(db, queue, assets, undefined, voices);
  await jobs.start();
  app = buildServer({
    db,
    jobs,
    voices,
    assets,
    store,
    workerToken: TOKEN,
    claimWaitMs: 1_500,
    claimPollMs: 50,
  });
}, 60_000);

afterAll(async () => {
  await app?.close();
  await queue?.stop();
  store?.destroy();
  await fresh?.drop();
});

const db = () => fresh.database.db;
type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
const call = (method: Method, url: string, payload?: object) =>
  app.inject({ method, url, headers: auth, ...(payload && { payload }) });
async function ok(method: Method, url: string, payload?: object) {
  const r = await call(method, url, payload);
  expect(r.statusCode, r.body).toBeLessThan(300);
  return r.body ? r.json() : undefined;
}

async function newChannel(slug: string, over: object = {}): Promise<Channel> {
  const input = { ...channelInput(slug), topicSources: [], ...over };
  return Channel.parse(await ok("POST", "/api/channels", input));
}
const saveVoice = async (
  name: string,
  voice: VoiceConfig = HEART,
  language = "en",
) => Voice.parse(await ok("POST", "/api/voices", { name, language, voice }));

async function upload(
  kind: "voice_sample" | "brand",
  text: string,
  channelId?: string,
): Promise<string> {
  const bytes = Buffer.from(text);
  const mime = kind === "brand" ? "image/png" : "audio/wav";
  const { assetId, uploadUrl } = await ok("POST", "/api/assets", {
    kind,
    bytes: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    mime,
    ...(channelId && { channelId }),
  });
  const put = await fetch(uploadUrl, {
    method: "PUT",
    body: new Uint8Array(bytes),
    headers: { "content-type": mime },
  });
  expect(put.status).toBe(200);
  return assetId;
}
const clone = (
  sampleAssetIds: string[],
  over: Partial<Extract<VoiceConfig, { source: "clone" }>> = {},
): VoiceConfig => ({
  source: "clone",
  engine: "chatterbox",
  sampleAssetIds,
  ...over,
});

describe("named voices (FR-VO-8)", () => {
  test("saved, given new versions, renamed; a version never changes", async () => {
    const saved = await saveVoice("Calm");
    expect(saved).toMatchObject({ name: "Calm", language: "en", channels: [] });
    const [first] = saved.versions;
    const url = `/api/voices/${saved.id}`;
    const warm = { ...HEART, settings: { warmth: 2, speed: 1.1 } };
    const next = Voice.parse(
      await ok("POST", `${url}/versions`, { voice: warm }),
    );
    expect(next.versions.map((v) => [v.version, v.config])).toEqual([
      [2, warm],
      [1, HEART],
    ]);
    expect(next.versions[1]).toEqual(first);
    // The same settings again, in another order, are no new version.
    const same = await call("POST", `${url}/versions`, {
      voice: { settings: { speed: 1.1, warmth: 2 }, ...HEART },
    });
    expect([same.statusCode, same.json().error]).toEqual([
      409,
      "nothing changed since version 2",
    ]);
    expect(await ok("PATCH", url, { name: "Calm, warm" })).toMatchObject({
      name: "Calm, warm",
      versions: [{ version: 2 }, { version: 1 }],
    });
    await ok("DELETE", url);
    expect(VoiceList.parse(await ok("GET", "/api/voices"))).toEqual([]);
    expect(
      await db()
        .select()
        .from(voiceVersion)
        .where(eq(voiceVersion.voiceId, saved.id)),
    ).toEqual([]);
    const { events } = (await ok("GET", "/api/events")) as EventPage;
    expect(events.map((e) => [e.type, e.data])).toEqual([
      ["voice_deleted", { name: "Calm, warm" }],
      ["voice_version_saved", { name: "Calm", version: 2 }],
      ["voice_created", { name: "Calm" }],
    ]);
  });

  test("refused: a taken name, a voice of another language, a setting it does not have", async () => {
    const a = await saveVoice("First");
    const b = await saveVoice("Second");
    const again = { name: "First", language: "en", voice: HEART };
    expect((await call("POST", "/api/voices", again)).statusCode).toBe(409);
    expect(
      (await call("PATCH", `/api/voices/${b.id}`, { name: "First" }))
        .statusCode,
    ).toBe(409);
    for (const voice of [
      SIWIS,
      { ...KOKORO, voice: "af_nobody" },
      { ...KOKORO, engine: "piper", voice: "af_heart" },
      { ...HEART, settings: { seed: 4 } },
      { ...HEART, settings: { speed: 4 } },
    ]) {
      const created = await call("POST", "/api/voices", {
        name: "Bad",
        language: "en",
        voice,
      });
      expect(created.statusCode, JSON.stringify(voice)).toBe(422);
      expect(
        (await call("POST", `/api/voices/${a.id}/versions`, { voice }))
          .statusCode,
      ).toBe(422);
    }
    const nobody = `/api/voices/${randomUUID()}`;
    for (const r of [
      await call("PATCH", nobody, { name: "x" }),
      await call("DELETE", nobody),
      await call("POST", `${nobody}/versions`, { voice: HEART }),
    ])
      expect(r.statusCode).toBe(404);
  });

  test("a clone needs uploaded voice samples", async () => {
    const logo = await upload("brand", "a logo");
    for (const id of [randomUUID(), logo]) {
      const r = await call("POST", "/api/voices", {
        name: "Me",
        language: "en",
        voice: clone([id]),
      });
      expect([r.statusCode, r.json().error]).toEqual([
        422,
        "sampleAssetIds must be uploaded voice_sample assets",
      ]);
    }
  });
});

describe("samples of the owner's voice (FR-VO-6)", () => {
  const about = { name: "Quiet room", durationMs: 31_000, quality: "clean" };
  const listed = async () =>
    VoiceSampleList.parse(await ok("GET", "/api/voice-samples"));

  test("named after the upload, listed with who needs it, removed with its recording", async () => {
    const id = await upload("voice_sample", "a recording");
    const added = VoiceSample.parse(
      await ok("POST", "/api/voice-samples", { assetId: id, ...about }),
    );
    expect(added).toMatchObject({ id, ...about, usedBy: [] });

    const v = await saveVoice("Sampled", clone([id]));
    const c = await newChannel("sampled", { voice: clone([id]) });
    expect((await listed()).find((s) => s.id === id)!.usedBy).toEqual([
      "Sampled",
      "Dev Shorts",
    ]);
    const refused = await call("DELETE", `/api/voice-samples/${id}`);
    expect([refused.statusCode, refused.json().error]).toEqual([
      409,
      "the sample is used by Sampled, Dev Shorts",
    ]);

    await ok("DELETE", `/api/voices/${v.id}`);
    await ok("PUT", `/api/channels/${c.id}`, {
      ...channelInput("sampled"),
      topicSources: [],
      voice: HEART,
    });
    const [row] = await db().select().from(asset).where(eq(asset.id, id));
    await ok("DELETE", `/api/voice-samples/${id}`);
    expect((await listed()).some((s) => s.id === id)).toBe(false);
    expect(await store.size(row!.objectKey)).toBeUndefined();
    expect((await call("DELETE", `/api/voice-samples/${id}`)).statusCode).toBe(
      404,
    );
  });

  test("a sample from before the Voice Lab is listed without a name", async () => {
    const id = await upload("voice_sample", "an older one");
    await saveVoice("Older", clone([id]));
    expect((await listed()).find((s) => s.id === id)).toMatchObject({
      name: null,
      durationMs: null,
      quality: null,
      usedBy: ["Older"],
    });
  });

  test("refused: another kind of file, a short one, a file that never arrived", async () => {
    const logo = await upload("brand", "another logo");
    const { assetId: missing } = await ok("POST", "/api/assets", {
      kind: "voice_sample",
      bytes: 4,
      sha256: "a".repeat(64),
      mime: "audio/wav",
    });
    const id = await upload("voice_sample", "too short");
    for (const body of [
      { assetId: logo, ...about },
      { assetId: randomUUID(), ...about },
      { assetId: missing, ...about },
      { assetId: id, ...about, durationMs: 5_000 },
    ]) {
      const r = await call("POST", "/api/voice-samples", body);
      expect(r.statusCode, r.body).toBe(422);
    }
  });
});

describe("the voice of a channel (FR-VO-8)", () => {
  test("a new channel can speak with a saved version from the start", async () => {
    const [version] = (await saveVoice("First words")).versions;
    const body = {
      ...channelInput("from-the-start"),
      topicSources: [],
      voiceVersionId: version!.id,
    };
    const made = await ok("POST", "/api/channels", body);
    expect(made).toMatchObject({ voiceVersionId: version!.id, voice: HEART });

    const french = await call("POST", "/api/channels", {
      ...body,
      slug: "other-language",
      language: "fr",
    });
    expect([french.statusCode, french.json().error]).toEqual([
      422,
      "First words speaks en; the channel is in fr",
    ]);
    const unknown = randomUUID();
    const missing = await call("POST", "/api/channels", {
      ...body,
      slug: "no-such-voice",
      voiceVersionId: unknown,
    });
    expect([missing.statusCode, missing.json().error]).toEqual([
      422,
      `unknown voice version ${unknown}`,
    ]);
  });

  test("it speaks with one version; its other settings keep the link, another voice ends it", async () => {
    const v = await saveVoice("Narrator");
    const c = await newChannel("narrated");
    expect(c.voiceVersionId).toBeNull();
    const one = v.versions[0]!.id;
    const url = `/api/channels/${c.id}`;
    const linked = await ok("PUT", `${url}/voice`, { versionId: one });
    expect(linked).toMatchObject({ voiceVersionId: one, voice: HEART });

    // A new version changes no channel by itself.
    const bright = { ...HEART, settings: { clarity: 1 } };
    const { versions } = await ok("POST", `/api/voices/${v.id}/versions`, {
      voice: bright,
    });
    expect(await ok("GET", url)).toMatchObject({ voiceVersionId: one });
    await ok("PUT", `${url}/voice`, { versionId: versions[0].id });

    const kept = {
      ...channelInput("narrated"),
      topicSources: [],
      voice: bright,
      name: "Narrated",
    };
    expect(await ok("PUT", url, kept)).toMatchObject({
      voiceVersionId: versions[0].id,
      voice: bright,
    });
    const listed = VoiceList.parse(await ok("GET", "/api/voices"));
    expect(listed.find((x) => x.id === v.id)!.channels).toEqual([
      { id: c.id, name: "Narrated", version: 2 },
    ]);
    const used = await call("DELETE", `/api/voices/${v.id}`);
    expect([used.statusCode, used.json().error]).toEqual([
      409,
      "the voice is used by Narrated: give them another voice first",
    ]);

    expect(await ok("PUT", url, { ...kept, voice: HEART })).toMatchObject({
      voiceVersionId: null,
    });
    // The channel's settings can name the saved voice themselves (FR-CH-4).
    const named = { ...kept, voice: HEART, voiceVersionId: versions[0].id };
    expect(await ok("PUT", url, named)).toMatchObject({
      voiceVersionId: versions[0].id,
      voice: bright,
    });
    // A clone speaks both languages, but a saved voice is for one.
    const both = clone([await upload("voice_sample", "both", c.id)]);
    const me = await saveVoice("Me", both);
    await ok("PUT", `${url}/voice`, { versionId: me.versions[0]!.id });
    expect(
      await ok("PUT", url, { ...kept, voice: both, language: "fr" }),
    ).toMatchObject({ voice: both, voiceVersionId: null });
    await ok("DELETE", `/api/voices/${v.id}`);
  });

  test("a French channel takes a French library voice, and no English one (FR-VO-1)", async () => {
    const c = await newChannel("en-francais", { language: "fr", voice: SIWIS });
    const fr = await saveVoice("Siwis", SIWIS, "fr");
    const en = await saveVoice("Heart");
    const url = `/api/channels/${c.id}/voice`;
    await ok("PUT", url, { versionId: fr.versions[0]!.id });
    const wrong = await call("PUT", url, { versionId: en.versions[0]!.id });
    expect([wrong.statusCode, wrong.json().error]).toEqual([
      422,
      "Heart speaks en; the channel is in fr",
    ]);
    expect(
      (await call("PUT", url, { versionId: randomUUID() })).statusCode,
    ).toBe(422);
    expect(
      (
        await call("PUT", `/api/channels/${randomUUID()}/voice`, {
          versionId: fr.versions[0]!.id,
        })
      ).statusCode,
    ).toBe(404);
    const refused = await call("POST", "/api/channels", {
      ...channelInput("english-voice"),
      topicSources: [],
      language: "fr",
    });
    expect(refused.json()).toMatchObject({
      error: "invalid voice",
      issues: [
        { path: ["voice", "voice"], message: "af_heart speaks en, not fr" },
      ],
    });
  });

  test("the export carries the named voice; the import finds it again or makes it", async () => {
    const c = await newChannel("travels");
    const sample = await upload("voice_sample", "my voice", c.id);
    const mine = clone([sample], {
      delivery: "clone",
      settings: { reference: sample, seed: 9 },
    });
    const v = await saveVoice("Me, live", mine);
    await ok("PUT", `/api/channels/${c.id}/voice`, {
      versionId: v.versions[0]!.id,
    });
    const archive = (await call("GET", `/api/channels/${c.id}/export`))
      .rawPayload;
    const restore = async () => {
      const r = await app.inject({
        method: "POST",
        url: "/api/channels/import",
        headers: { "content-type": "application/gzip" },
        payload: archive,
      });
      expect(r.statusCode, r.body).toBe(201);
      return Channel.parse(r.json());
    };
    const drop = async (id: string) => {
      await ok("POST", `/api/channels/${id}/archive`);
      expect((await deleteChannel(app, id)).statusCode).toBe(204);
    };

    // The sample was the channel's; the saved voice still needs it.
    await drop(c.id);
    const [kept] = await db().select().from(asset).where(eq(asset.id, sample));
    expect(kept).toMatchObject({ channelId: null });
    expect(await store.size(kept!.objectKey)).toBe(8);
    expect(await restore()).toMatchObject({
      voice: mine,
      voiceVersionId: v.versions[0]!.id,
    });

    // The voice has changed since: the channel gets its own, under a free name.
    await drop(c.id);
    await db().delete(voiceVersion).where(eq(voiceVersion.voiceId, v.id));
    await db()
      .insert(voiceVersion)
      .values({ voiceId: v.id, version: 1, config: HEART });
    const back = await restore();
    const list = VoiceList.parse(await ok("GET", "/api/voices"));
    const made = list.find((x) => x.name === "Me, live (2)")!;
    expect(made.versions).toMatchObject([{ version: 1, config: mine }]);
    expect(back.voiceVersionId).toBe(made.versions[0]!.id);
  });
});

describe("test takes (FR-VO-7)", () => {
  const TEXT = "Undo a commit in ten seconds.";
  const take = async (voice: VoiceConfig = HEART, over: object = {}) =>
    VoiceTake.parse(
      await ok("POST", "/api/voice-takes", {
        language: "en",
        text: TEXT,
        voice,
        ...over,
      }),
    );
  async function claim(takeId: string) {
    for (let i = 0; i < 40; i += 1) {
      const r = await call("POST", "/api/worker/jobs/claim", {});
      if (r.statusCode !== 200) continue;
      const job = ClaimedJob.parse(r.json().job);
      if (job.kind === "voice_test" && job.takeId === takeId)
        return { ...job, input: VoiceTestInput.parse(job.input) };
    }
    throw new Error(`no job for take ${takeId}`);
  }
  type Job = Awaited<ReturnType<typeof claim>>;
  async function wav(job: Job, text: string): Promise<string> {
    const bytes = Buffer.from(text);
    const { assetId, uploadUrl } = await ok("POST", "/api/worker/assets", {
      kind: "voice_take",
      bytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      mime: "audio/wav",
      jobId: job.id,
    });
    await fetch(uploadUrl, {
      method: "PUT",
      body: new Uint8Array(bytes),
      headers: { "content-type": "audio/wav" },
    });
    return assetId;
  }
  const measured = {
    durationMs: 2_400,
    integratedLufs: -14.1,
    longestGapMs: 210,
    wordsPerMinute: 150,
  };
  /** What the worker does: a new take, and new speech unless some was kept. */
  async function speak(job: Job) {
    const audioAssetId = await wav(job, `take ${job.id}`);
    const kept = job.input.speechAssetId;
    const speechAssetId = kept ?? (await wav(job, `speech ${job.id}`));
    await ok("POST", `/api/worker/jobs/${job.id}/complete`, {
      output: { ...measured, audioAssetId, speechAssetId },
      assetIds: kept ? [audioAssetId] : [audioAssetId, speechAssetId],
    });
    return { audioAssetId, speechAssetId };
  }
  const listed = async (id: string) =>
    VoiceTakeList.parse(await ok("GET", "/api/voice-takes")).find(
      (t) => t.id === id,
    );

  test("spoken without a video, shown while it runs, then listed with its audio", async () => {
    const asked = await take();
    expect(asked).toMatchObject({ status: "queued", output: null });
    const running = async () =>
      StudioStatus.parse(await ok("GET", "/api/status")).jobs.filter(
        (j) => j.takeId === asked.id,
      );
    expect(await running()).toMatchObject([
      { kind: "voice_test", state: "queued", channelId: null, videoId: null },
    ]);
    const job = await claim(asked.id);
    expect(job.input).toEqual({
      language: "en",
      text: TEXT,
      voice: HEART,
      pace: DEFAULT_PACE,
      speechAssetId: null,
    });
    await ok("POST", `/api/worker/jobs/${job.id}/heartbeat`, {
      progress: { phase: "speaking" },
    });
    expect(await running()).toMatchObject([
      { state: "running", phase: "speaking" },
    ]);
    const { audioAssetId } = await speak(job);
    expect(await listed(asked.id)).toMatchObject({
      status: "done",
      output: { ...measured, audioAssetId },
    });
    expect(await running()).toEqual([]);
    const [row] = await db()
      .select()
      .from(asset)
      .where(eq(asset.id, audioAssetId));
    expect(row).toMatchObject({ ttlClass: "14d", videoId: null });
    expect(row!.objectKey).toMatch(/^ttl-14d\/global\//);
    // The same result again changes nothing.
    expect(
      await ok("POST", `/api/worker/jobs/${job.id}/complete`, {
        output: { ...measured, audioAssetId, speechAssetId: audioAssetId },
        assetIds: [audioAssetId],
      }),
    ).toEqual({ status: "ignored" });
  });

  test("the takes made before the voice had a name become its own", async () => {
    const mine = await take();
    const other = await take();
    const v = Voice.parse(
      await ok("POST", "/api/voices", {
        name: "Tried first",
        language: "en",
        voice: HEART,
        takeIds: [mine.id],
      }),
    );
    expect(await listed(mine.id)).toMatchObject({ voiceId: v.id });
    expect(await listed(other.id)).toMatchObject({ voiceId: null });
    // Another voice cannot have them.
    await ok("POST", "/api/voices", {
      name: "Tried later",
      language: "en",
      voice: HEART,
      takeIds: [mine.id],
    });
    expect(await listed(mine.id)).toMatchObject({ voiceId: v.id });
    for (const { id } of [mine, other])
      await ok("DELETE", `/api/voice-takes/${id}`);
  });

  test("changing only the tone reuses the speech; the speed or the text does not", async () => {
    const text = "Squash before you push.";
    const first = await speak(await claim((await take(HEART, { text })).id));
    const input = async (settings: object, over: object = {}) => {
      const asked = await take({ ...HEART, settings }, { text, ...over });
      const job = await claim(asked.id);
      const spoken = await speak(job);
      return { kept: job.input.speechAssetId, asked, spoken };
    };
    const tone = await input({ warmth: 3, clarity: -1, noiseReduction: 6 });
    expect(tone.kept).toBe(first.speechAssetId);
    expect(tone.spoken.audioAssetId).not.toBe(first.audioAssetId);
    expect((await listed(tone.asked.id))!.output!.speechAssetId).toBe(
      first.speechAssetId,
    );
    expect((await input({ speed: 1.2 })).kept).toBeNull();
    expect((await input({}, { text: "Rebase first." })).kept).toBeNull();
    // It must outlive the job: speech about to expire is made again.
    await db()
      .update(asset)
      .set({ expiresAt: new Date(Date.now() + DAY / 2) })
      .where(eq(asset.id, first.speechAssetId));
    expect((await input({ warmth: 1 })).kept).toBeNull();
  });

  test("it is fitted to the pace of the channel that uses the voice (V1-29a)", async () => {
    const v = await saveVoice("Fast");
    const c = await newChannel("fast-channel", {
      styleMd: "- Pace: 195–230 words per minute",
    });
    await ok("PUT", `/api/channels/${c.id}/voice`, {
      versionId: v.versions[0]!.id,
    });
    const asked = await take(HEART, { voiceId: v.id });
    expect((await claim(asked.id)).input.pace).toEqual({
      minWpm: 195,
      maxWpm: 230,
    });
    // Deleting it stops the worker at its next heartbeat.
    await ok("DELETE", `/api/voice-takes/${asked.id}`);
    const unknown = await call("POST", "/api/voice-takes", {
      language: "en",
      text: TEXT,
      voice: HEART,
      voiceId: randomUUID(),
    });
    expect(unknown.statusCode).toBe(422);
  });

  test("a take goes before the jobs that wait, and a stopped one is dropped", async () => {
    const first = await take(HEART, { text: "One." });
    const [queued] = (
      await fresh.database.db.execute<{ priority: number }>(
        `select priority from pgboss.job where data->>'takeId' = '${first.id}'`,
      )
    ).rows;
    expect(queued).toEqual({ priority: 100 });
    await ok("DELETE", `/api/voice-takes/${first.id}`);
    const second = await take(HEART, { text: "Two." });
    const job = await claim(second.id);
    await ok("DELETE", `/api/voice-takes/${second.id}`);
    expect(
      (await call("POST", `/api/worker/jobs/${job.id}/heartbeat`, {}))
        .statusCode,
    ).toBe(409);
    expect(await listed(second.id)).toBeUndefined();
    expect(
      (await call("DELETE", `/api/voice-takes/${second.id}`)).statusCode,
    ).toBe(404);
  });

  test("refused: an invalid voice, a result that misses the targets or names foreign audio", async () => {
    for (const body of [
      { voice: { ...HEART, settings: { stability: 9 } } },
      { voice: SIWIS },
      { voice: clone([randomUUID()]) },
      { voice: HEART, text: " " },
      { voice: HEART, text: "a".repeat(401) },
    ])
      expect(
        (
          await call("POST", "/api/voice-takes", {
            language: "en",
            text: TEXT,
            ...body,
          })
        ).statusCode,
      ).toBe(422);
    const asked = await take(HEART, { text: "Three." });
    const job = await claim(asked.id);
    const audioAssetId = await wav(job, "a take");
    const complete = (output: object) =>
      call("POST", `/api/worker/jobs/${job.id}/complete`, {
        output: {
          ...measured,
          audioAssetId,
          speechAssetId: audioAssetId,
          ...output,
        },
        assetIds: [audioAssetId],
      });
    expect((await complete({ integratedLufs: -20 })).statusCode).toBe(422);
    const foreign = await complete({ speechAssetId: randomUUID() });
    expect(foreign.json().error).toMatch(/^the output names assets the job/);
    expect((await complete({})).statusCode).toBe(200);
  });

  test("a failure is tried again, then shown; a failed take is forgotten after 14 days", async () => {
    const asked = await take(HEART, { text: "Four." });
    const failure = { reason: "error", detail: "kokoro exited with 1" };
    for (const status of ["queued", "queued", "failed"]) {
      const job = await claim(asked.id);
      expect(
        await ok("POST", `/api/worker/jobs/${job.id}/fail`, failure),
      ).toEqual({ status: "recorded", takeStatus: status });
    }
    expect(await listed(asked.id)).toMatchObject({ status: "failed", failure });
    expect(await voices.sweep()).toBe(0);
    ahead = 15 * DAY;
    expect(await voices.sweep()).toBeGreaterThan(0);
    ahead = 0;
    expect(await listed(asked.id)).toBeUndefined();
  }, 40_000);

  test("a job nobody reported on fails its take", async () => {
    const asked = await take(HEART, { text: "Five." });
    await claim(asked.id);
    await jobs.retriesExhausted({ takeId: asked.id });
    expect(await listed(asked.id)).toMatchObject({
      status: "failed",
      failure: { reason: "timeout" },
    });
  });

  test("takes expire with their audio; the owner's samples never do", async () => {
    const sample = await upload("voice_sample", "the owner");
    const asked = await take(clone([sample]), { text: "Six." });
    const { audioAssetId } = await speak(await claim(asked.id));
    ahead = 15 * DAY;
    await new AssetService(db(), store, clock).sweep();
    ahead = 0;
    expect(await listed(asked.id)).toBeUndefined();
    const left = await db().select({ id: asset.id }).from(asset);
    expect(left).toContainEqual({ id: sample });
    expect(left).not.toContainEqual({ id: audioAssetId });
  });

  test("a queue that refuses the job leaves no take behind", async () => {
    const before = (await db().select().from(voiceTake)).length;
    const broken = new VoiceService(db(), {
      send: () => Promise.reject(new Error("no queue")),
      cancel: () => Promise.resolve(),
    });
    await expect(
      broken.startTake({
        language: "en",
        text: "x",
        voice: HEART,
        voiceId: null,
      }),
    ).rejects.toThrow("no queue");
    expect((await db().select().from(voiceTake)).length).toBe(before);
  });
});

test("without a queue the Voice Lab answers 503", async () => {
  const bare = buildServer({ db: db() });
  const r = await bare.inject({ method: "GET", url: "/api/voices" });
  await bare.close();
  expect(r.statusCode).toBe(503);
});
