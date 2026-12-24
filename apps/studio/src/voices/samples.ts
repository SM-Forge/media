import type {
  VoiceConfig,
  VoiceSample,
  VoiceSampleCreate,
} from "@media/schema";
import { and, desc, eq, inArray, isNotNull } from "drizzle-orm";
import type { Db } from "../db/client.js";
import {
  asset,
  channel,
  voice,
  voiceSample,
  voiceVersion,
} from "../db/schema.js";
import { ConflictError, NotFoundError, RejectedError } from "../errors.js";
import type { AssetService } from "../storage/assets.js";
import type { ObjectStore } from "../storage/object-store.js";

/** The samples of a cloned voice must be uploaded `voice_sample` assets. */
export async function requireSamples(
  db: Db,
  assets: AssetService | undefined,
  voice: VoiceConfig,
): Promise<void> {
  if (voice.source === "library") return;
  const ids = [...new Set(voice.sampleAssetIds)];
  const rows = await db
    .select({ id: asset.id })
    .from(asset)
    .where(and(inArray(asset.id, ids), eq(asset.kind, "voice_sample")));
  if (rows.length !== ids.length)
    throw new RejectedError(
      "sampleAssetIds must be uploaded voice_sample assets",
    );
  await requireAssets(assets).verify(ids);
}

export function requireAssets(assets: AssetService | undefined): AssetService {
  if (!assets)
    throw Object.assign(new Error("object storage is not configured"), {
      statusCode: 503,
    });
  return assets;
}

/** The samples a voice cannot do without. */
export function samplesOf(config: VoiceConfig): string[] {
  if (config.source === "library") return [];
  const { reference } = config.settings ?? {};
  return [...config.sampleAssetIds, ...(reference ? [reference] : [])];
}

/** The recordings of the owner's voice (PRD FR-VO-6): personal data, in the private bucket only. */
export class SampleService {
  constructor(
    private readonly db: Db,
    private readonly storage: {
      assets?: AssetService | undefined;
      store?: ObjectStore | undefined;
    },
  ) {}

  /** Every uploaded sample, the newest first. */
  async list(): Promise<VoiceSample[]> {
    const rows = await this.db
      .select({
        id: asset.id,
        createdAt: asset.createdAt,
        name: voiceSample.name,
        durationMs: voiceSample.durationMs,
        quality: voiceSample.quality,
      })
      .from(asset)
      .leftJoin(voiceSample, eq(voiceSample.assetId, asset.id))
      .where(and(eq(asset.kind, "voice_sample"), isNotNull(asset.verifiedAt)))
      .orderBy(desc(asset.createdAt), desc(asset.id));
    const users = await this.users();
    return rows.map((r) => ({
      ...r,
      createdAt: r.createdAt.toISOString(),
      usedBy: [...(users.get(r.id) ?? [])],
    }));
  }

  /** Keeps an upload as a sample, once its bytes are there. */
  async add({ assetId, ...about }: VoiceSampleCreate): Promise<VoiceSample> {
    const [row] = await this.db
      .select({ kind: asset.kind })
      .from(asset)
      .where(eq(asset.id, assetId));
    if (row?.kind !== "voice_sample")
      throw new RejectedError("assetId must be a voice_sample asset");
    await requireAssets(this.storage.assets).verify([assetId]);
    await this.db
      .insert(voiceSample)
      .values({ assetId, ...about })
      .onConflictDoUpdate({ target: voiceSample.assetId, set: about });
    return (await this.list()).find((s) => s.id === assetId)!;
  }

  /** Deletes a sample no voice needs, its recording included (an explicit owner action, TRD §9). */
  async remove(id: string): Promise<void> {
    const store = this.storage.store;
    if (!store) requireAssets(undefined);
    const users = (await this.users()).get(id);
    if (users)
      throw new ConflictError(`the sample is used by ${[...users].join(", ")}`);
    const [row] = await this.db
      .delete(asset)
      .where(and(eq(asset.id, id), eq(asset.kind, "voice_sample")))
      .returning({ key: asset.objectKey });
    if (!row) throw new NotFoundError(`unknown sample ${id}`);
    await store!.remove([row.key]);
  }

  /** The names of the saved voices and of the channels that need each sample. */
  private async users(): Promise<Map<string, Set<string>>> {
    const saved = await this.db
      .select({ name: voice.name, config: voiceVersion.config })
      .from(voiceVersion)
      .innerJoin(voice, eq(voice.id, voiceVersion.voiceId));
    const channels = await this.db
      .select({ name: channel.name, config: channel.voice })
      .from(channel);
    const users = new Map<string, Set<string>>();
    for (const { name, config } of [...saved, ...channels])
      for (const id of samplesOf(config))
        users.set(id, (users.get(id) ?? new Set()).add(name));
    return users;
  }
}
