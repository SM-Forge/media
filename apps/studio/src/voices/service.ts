import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  DEFAULT_PACE,
  paceFromStyle,
  speechKey,
  voiceIssues,
  VoiceTestInput,
  VoiceTestOutput,
  type Channel,
  type ClaimedJob,
  type EventType,
  type Pace,
  type StepFailure,
  type Voice,
  type VoiceConfig,
  type VoiceCreate,
  type VoiceTake,
  type VoiceTakeCreate,
  type VoiceTakeStatus,
} from "@media/schema";
import { direct, type Report } from "../jobs/report.js";
import { and, asc, desc, eq, gt, inArray, isNull, lt } from "drizzle-orm";
import { recordEvent } from "../activity/events.js";
import { ACTIVE_TAKE, endRun, startRun } from "../activity/runs.js";
import { toChannel } from "../channels/row.js";
import { versionFor } from "./versions.js";
import type { Db } from "../db/client.js";
import {
  asset,
  channel,
  video,
  voice,
  voiceTake,
  voiceVersion,
} from "../db/schema.js";
import {
  ConflictError,
  errorCode,
  NotFoundError,
  RejectedError,
} from "../errors.js";
import type { Tx } from "../pipeline/steps.js";
import type { AssetService } from "../storage/assets.js";
import { requireSamples } from "./samples.js";

const DAY_MS = 86_400_000;
/** The takes the Voice Lab lists. */
const TAKE_LIMIT = 200;
/** A take without audio (it failed) is forgotten when one with audio would be (TRD §9). */
export const TAKE_DAYS = 14;

type TakeRow = typeof voiceTake.$inferSelect;
type TakePlace =
  | { blindTestId: string; round: number; entry: number; pace: Pace }
  | { pace?: never };

export type TakeResult =
  | { status: "recorded"; takeStatus: VoiceTakeStatus }
  /** The take is gone or already finished: nothing changed. */
  | { status: "ignored" };

export interface TakeQueue {
  send(payload: { takeId: string }, kind: "voice_test"): Promise<string>;
  cancel(jobId: string): Promise<void>;
}

const toTake = (row: TakeRow): VoiceTake => ({
  id: row.id,
  voiceId: row.voiceId,
  language: row.language,
  text: row.text,
  voice: row.config,
  status: row.status,
  output: row.output ?? null,
  failure: row.failure ?? null,
  createdAt: row.createdAt.toISOString(),
});

/**
 * The Voice Lab (PRD FR-VO-7, FR-VO-8): the voices the owner saved, each with
 * versions that never change; the version a channel speaks with; and short
 * test takes, which the worker speaks like a video's voice.
 */
export class VoiceService {
  constructor(
    private readonly db: Db,
    private readonly queue: TakeQueue,
    private readonly assets?: AssetService,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async list(): Promise<Voice[]> {
    return this.read();
  }

  async create({
    name,
    language,
    voice: config,
    takeIds,
  }: VoiceCreate): Promise<Voice> {
    await requireSamples(this.db, this.assets, config);
    const id = await named(name, () =>
      this.db.transaction(async (tx) => {
        const [row] = await tx
          .insert(voice)
          .values({ name, language })
          .returning();
        await tx
          .insert(voiceVersion)
          .values({ voiceId: row!.id, version: 1, config });
        await tx
          .update(voiceTake)
          .set({ voiceId: row!.id })
          .where(
            and(inArray(voiceTake.id, takeIds), isNull(voiceTake.voiceId)),
          );
        await ownerDid(tx, "voice_created", { name });
        return row!.id;
      }),
    );
    return this.one(id);
  }

  /** The next version. The channels keep the one they use until the owner changes it. */
  async addVersion(id: string, config: VoiceConfig): Promise<Voice> {
    await requireSamples(this.db, this.assets, config);
    await this.db.transaction(async (tx) => {
      const row = await lockVoice(tx, id);
      const issues = voiceIssues(config, row.language);
      if (issues.length > 0) throw new RejectedError("invalid voice", issues);
      const [latest] = await tx
        .select()
        .from(voiceVersion)
        .where(eq(voiceVersion.voiceId, id))
        .orderBy(desc(voiceVersion.version))
        .limit(1);
      if (isDeepStrictEqual(latest!.config, config))
        throw new ConflictError(
          `nothing changed since version ${latest!.version}`,
        );
      const version = latest!.version + 1;
      await tx.insert(voiceVersion).values({ voiceId: id, version, config });
      await ownerDid(tx, "voice_version_saved", { name: row.name, version });
    });
    return this.one(id);
  }

  async rename(id: string, name: string): Promise<Voice> {
    await named(name, async () => {
      const rows = await this.db
        .update(voice)
        .set({ name })
        .where(eq(voice.id, id))
        .returning({ id: voice.id });
      if (rows.length === 0) throw new NotFoundError(`unknown voice ${id}`);
    });
    return this.one(id);
  }

  /** Deletes a voice no channel and no video in progress uses, with its versions. Its samples stay. */
  async remove(id: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const row = await lockVoice(tx, id);
      const users = await tx
        .select({ name: channel.name })
        .from(channel)
        .innerJoin(voiceVersion, eq(voiceVersion.id, channel.voiceVersionId))
        .where(eq(voiceVersion.voiceId, id))
        .orderBy(asc(channel.name));
      if (users.length > 0)
        throw new ConflictError(
          `the voice is used by ${users.map((u) => u.name).join(", ")}: give them another voice first`,
        );
      const videos = await tx
        .select({ title: video.title })
        .from(video)
        .innerJoin(voiceVersion, eq(voiceVersion.id, video.voiceVersionId))
        .where(
          and(eq(voiceVersion.voiceId, id), eq(video.status, "in_progress")),
        )
        .orderBy(asc(video.title));
      if (videos.length > 0)
        throw new ConflictError(
          `the voice speaks in ${videos.map((v) => `“${v.title}”`).join(", ")}: give that video another voice first`,
        );
      await tx.delete(voice).where(eq(voice.id, id));
      await ownerDid(tx, "voice_deleted", { name: row.name });
    });
  }

  /** The channel speaks with this version from its next voice on (FR-VO-8). */
  async assign(channelId: string, versionId: string): Promise<Channel> {
    return this.db.transaction(async (tx) => {
      const [current] = await tx
        .select()
        .from(channel)
        .where(eq(channel.id, channelId))
        .for("update");
      if (!current) throw new NotFoundError(`unknown channel ${channelId}`);
      const chosen = await versionFor(tx, versionId, current.language);
      const [row] = await tx
        .update(channel)
        .set({ voice: chosen.v.config, voiceVersionId: versionId })
        .where(eq(channel.id, channelId))
        .returning();
      await ownerDid(tx, "voice_assigned", {
        name: chosen.name,
        version: chosen.v.version,
        channelId,
      });
      return toChannel(row!);
    });
  }

  /** The test takes that still exist, the newest first. */
  async takes(): Promise<VoiceTake[]> {
    const rows = await this.db
      .select()
      .from(voiceTake)
      // Those of a blind test would say who speaks (FR-VO-9).
      .where(isNull(voiceTake.blindTestId))
      .orderBy(desc(voiceTake.createdAt), desc(voiceTake.id))
      .limit(TAKE_LIMIT);
    return rows.map(toTake);
  }

  /** Asks the worker for a test take, at the pace of the channel that uses the voice. */
  async startTake(
    input: VoiceTakeCreate,
    /** For a blind test: its place there, and the pace both voices get. */
    { pace: given, ...place }: TakePlace = {},
  ): Promise<VoiceTake> {
    await requireSamples(this.db, this.assets, input.voice);
    const { language, text, voice: config, voiceId } = input;
    const pace = given ?? (await this.paceOf(voiceId));
    const [row] = await this.db
      .insert(voiceTake)
      .values({
        ...place,
        voiceId,
        language,
        text,
        config,
        pace,
        speechKey: createHash("sha256")
          .update(speechKey({ language, text, voice: config, pace }))
          .digest("hex"),
        createdAt: this.now(),
      })
      .returning();
    try {
      await this.queue.send({ takeId: row!.id }, "voice_test");
    } catch (error) {
      await this.db.delete(voiceTake).where(eq(voiceTake.id, row!.id));
      throw error;
    }
    return toTake(row!);
  }

  /** Deletes a take and its audio; one that is not finished is stopped. */
  async removeTake(id: string): Promise<void> {
    const jobId = await this.db.transaction(async (tx) => {
      const row = await lockTake(tx, id);
      if (!row) throw new NotFoundError(`unknown take ${id}`);
      const run = await endRun(tx, { takeId: id });
      await tx.delete(voiceTake).where(eq(voiceTake.id, id));
      // The bucket's lifecycle rule deletes the object (TRD §9). The speech
      // may serve another take: it expires by itself.
      if (row.audioAssetId)
        await tx.delete(asset).where(eq(asset.id, row.audioAssetId));
      return run?.jobId;
    });
    if (jobId) await this.queue.cancel(jobId);
  }

  /** Failed takes older than 14 days; the others go with their audio. */
  async sweep(): Promise<number> {
    const rows = await this.db
      .delete(voiceTake)
      .where(
        and(
          isNull(voiceTake.audioAssetId),
          lt(
            voiceTake.createdAt,
            new Date(this.now().getTime() - TAKE_DAYS * DAY_MS),
          ),
        ),
      )
      .returning({ id: voiceTake.id });
    return rows.length;
  }

  /** queued | running → running; undefined means the job is outdated (drop it). */
  async prepare(
    jobId: string,
    takeId: string,
    attempt: number,
    workerId: string,
  ): Promise<ClaimedJob | undefined> {
    return this.db.transaction(async (tx) => {
      const row = await lockTake(tx, takeId);
      if (!row || !ACTIVE_TAKE.includes(row.status)) return undefined;
      const speechAssetId = await this.keptSpeech(tx, row.speechKey);
      await tx
        .update(voiceTake)
        .set({ status: "running", speechAssetId })
        .where(eq(voiceTake.id, takeId));
      await startRun(tx, {
        jobId,
        kind: "voice_test",
        takeId,
        workerId,
        attempt,
      });
      const input: VoiceTestInput = {
        language: row.language,
        text: row.text,
        voice: row.config,
        pace: row.pace,
        speechAssetId,
      };
      return {
        id: jobId,
        kind: "voice_test",
        takeId,
        attempt,
        input,
        ...(row.failure ? { lastFailure: row.failure.detail } : {}),
      };
    });
  }

  async complete(
    takeId: string,
    body: unknown,
    uploaded: readonly string[],
    report: Report = direct,
  ): Promise<TakeResult> {
    const parsed = VoiceTestOutput.safeParse(body);
    if (!parsed.success)
      throw new RejectedError(
        "output does not match the voice_test schema",
        parsed.error.issues,
      );
    const output = parsed.data;
    return this.db.transaction(async (tx) => {
      const row = await lockTake(tx, takeId);
      return report<TakeResult>(tx, async () => {
        await endRun(tx, { takeId });
        if (row?.status !== "running") return { status: "ignored" };
        const known = [...uploaded, row.speechAssetId];
        const foreign = [output.audioAssetId, output.speechAssetId].filter(
          (id) => !known.includes(id),
        );
        if (foreign.length > 0)
          throw new RejectedError(
            `the output names assets the job did not upload: ${foreign.join(", ")}`,
          );
        await tx
          .update(voiceTake)
          .set({
            status: "done",
            output,
            failure: null,
            audioAssetId: output.audioAssetId,
            speechAssetId: output.speechAssetId,
          })
          .where(eq(voiceTake.id, takeId));
        return { status: "recorded", takeStatus: "done" };
      });
    });
  }

  /** A failed attempt: queued again while retries remain, otherwise failed. */
  async failed(
    takeId: string,
    failure: StepFailure,
    retry: boolean,
    report: Report = direct,
  ): Promise<TakeResult> {
    const status = retry ? "queued" : "failed";
    return this.db.transaction(async (tx) => {
      const row = await lockTake(tx, takeId);
      return report<TakeResult>(tx, async () => {
        await endRun(tx, { takeId });
        if (row?.status !== "running") return { status: "ignored" };
        await tx
          .update(voiceTake)
          .set({ status, failure })
          .where(eq(voiceTake.id, takeId));
        return { status: "recorded", takeStatus: status };
      });
    });
  }

  /** The speech of an earlier take with the same key, if it lives long enough to be used. */
  private async keptSpeech(tx: Tx, key: string): Promise<string | null> {
    const [kept] = await tx
      .select({ id: asset.id })
      .from(voiceTake)
      .innerJoin(asset, eq(asset.id, voiceTake.speechAssetId))
      .where(
        and(
          eq(voiceTake.speechKey, key),
          eq(voiceTake.status, "done"),
          gt(asset.expiresAt, new Date(this.now().getTime() + DAY_MS)),
        ),
      )
      .orderBy(desc(asset.expiresAt))
      .limit(1);
    return kept?.id ?? null;
  }

  /** V1-29a: a take is fitted to the pace its channel's videos have. */
  async paceOf(voiceId: string | null): Promise<Pace> {
    if (!voiceId) return DEFAULT_PACE;
    const [known] = await this.db
      .select({ id: voice.id })
      .from(voice)
      .where(eq(voice.id, voiceId));
    if (!known) throw new RejectedError(`unknown voice ${voiceId}`);
    const [user] = await this.db
      .select({ styleMd: channel.styleMd })
      .from(channel)
      .innerJoin(voiceVersion, eq(voiceVersion.id, channel.voiceVersionId))
      .where(eq(voiceVersion.voiceId, voiceId))
      .orderBy(asc(channel.createdAt))
      .limit(1);
    return paceFromStyle(user?.styleMd ?? "") ?? DEFAULT_PACE;
  }

  private async one(id: string): Promise<Voice> {
    const [found] = await this.read(id);
    if (!found) throw new NotFoundError(`unknown voice ${id}`);
    return found;
  }

  /** One voice, or all of them by name. */
  private async read(id?: string): Promise<Voice[]> {
    const voices = await this.db
      .select()
      .from(voice)
      .where(id ? eq(voice.id, id) : undefined)
      .orderBy(asc(voice.name));
    const ids = voices.map((v) => v.id);
    const versions = await this.db
      .select()
      .from(voiceVersion)
      .where(inArray(voiceVersion.voiceId, ids))
      .orderBy(desc(voiceVersion.version));
    const users = await this.db
      .select({
        id: channel.id,
        name: channel.name,
        versionId: channel.voiceVersionId,
      })
      .from(channel)
      .where(
        inArray(
          channel.voiceVersionId,
          versions.map((v) => v.id),
        ),
      )
      .orderBy(asc(channel.name));
    return voices.map((v) => {
      const own = versions.filter((x) => x.voiceId === v.id);
      return {
        id: v.id,
        name: v.name,
        language: v.language,
        versions: own.map((x) => ({
          id: x.id,
          version: x.version,
          config: x.config,
          createdAt: x.createdAt.toISOString(),
        })),
        channels: users.flatMap((u) => {
          const used = own.find((x) => x.id === u.versionId);
          return used
            ? [{ id: u.id, name: u.name, version: used.version }]
            : [];
        }),
      };
    });
  }
}

/** Runs `op`, which stores `name`; a name that is taken is a conflict. */
async function named<T>(name: string, op: () => Promise<T>): Promise<T> {
  try {
    return await op();
  } catch (error) {
    if (errorCode(error) === "23505")
      throw new ConflictError(`a voice named ${name} exists`);
    throw error;
  }
}

async function lockVoice(tx: Tx, id: string) {
  const [row] = await tx
    .select()
    .from(voice)
    .where(eq(voice.id, id))
    .for("update");
  if (!row) throw new NotFoundError(`unknown voice ${id}`);
  return row;
}

async function lockTake(tx: Tx, id: string): Promise<TakeRow | undefined> {
  const [row] = await tx
    .select()
    .from(voiceTake)
    .where(eq(voiceTake.id, id))
    .for("update");
  return row;
}

const ownerDid = (
  tx: Tx,
  type: EventType,
  {
    channelId,
    ...data
  }: { name: string; version?: number; channelId?: string },
): Promise<void> => recordEvent(tx, { type, actor: "owner", channelId, data });
