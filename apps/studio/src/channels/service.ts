import { createHash, randomUUID } from "node:crypto";
import { Readable, pipeline } from "node:stream";
import { isDeepStrictEqual } from "node:util";
import { createGunzip, createGzip } from "node:zlib";
import {
  ASSET_TTL,
  CHANNEL_EXPORT_FORMAT,
  ChannelExport,
  type Channel,
  type ChannelInput,
  type ChannelSave,
  type ChannelSaved,
  type ChannelUpdate,
  type Platform,
  type PlatformStops,
  type ExportedAsset,
  type EventType,
  ChannelAvatar,
  withChange,
  sameAvatar,
  voiceIssues,
} from "@media/schema";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { recordEvent } from "../activity/events.js";
import { settleHours } from "../autopilot/settle.js";
import type { Tx } from "../pipeline/steps.js";
import type { Db } from "../db/client.js";
import {
  asset,
  autopilotChannel,
  channel,
  libraryItem,
  voice,
  voiceVersion,
} from "../db/schema.js";
import {
  ConflictError,
  LOAD_AGAIN,
  errorCode,
  NotFoundError,
  RejectedError,
} from "../errors.js";
import {
  becameOf,
  stopPosts,
  stopsOf,
  unlessMeanwhile,
  type Taken,
} from "../posting/platform-list.js";
import type { Sending } from "../posting/sending.js";
import { PREFIX, type AssetService } from "../storage/assets.js";
import type { ObjectStore } from "../storage/object-store.js";
import { requireAssets, requireSamples, samplesOf } from "../voices/samples.js";
import { versionFor } from "../voices/versions.js";
import { wearAvatar } from "./avatars.js";
import { BEING_DELETED } from "./delete.js";
import { settingsOf, toChannel, type ChannelRow } from "./row.js";
import { readTar, TarError, writeTar, type TarFile } from "./tar.js";

/** One file in a channel archive is at most this big (voice samples, music). */
export const MAX_ARCHIVE_ENTRY_BYTES = 256 * 1024 * 1024;
const MANIFEST = "manifest.json";
const ASSET_ENTRY = /^assets\/([0-9a-f-]{36})$/;

/** The asset ids a channel's settings point at (logo, voice samples). */
export function referencedAssets(input: ChannelInput): string[] {
  return [
    ...(input.brandKit.logoAssetId ? [input.brandKit.logoAssetId] : []),
    ...samplesOf(input.voice),
  ];
}

const NO_CHANGE = { add: [], off: [] };
const sameList = (a: readonly Platform[], b: readonly Platform[]) =>
  a.length === b.length && a.every((p) => b.includes(p));

/** Channels (PRD FR-CH-1) and their archive (FR-CH-2). */
export class ChannelService {
  constructor(
    private readonly db: Db,
    private readonly storage: {
      store?: ObjectStore | undefined;
      assets?: AssetService | undefined;
      /** Takes back what a platform has of the posts that a change stops. */
      sending?: Pick<Sending, "settle"> | undefined;
    } = {},
    private readonly now: () => Date = () => new Date(),
  ) {}

  private async row(id: string): Promise<ChannelRow> {
    const [row] = await this.db
      .select()
      .from(channel)
      .where(eq(channel.id, id));
    if (!row) throw new NotFoundError(`unknown channel ${id}`);
    return row;
  }

  async get(id: string): Promise<Channel> {
    return toChannel(await this.row(id));
  }

  /**
   * The voice must be one the worker can speak (FR-VO-1); the logo and its
   * samples must be uploaded. A saved voice was checked when it was saved.
   */
  private async check(input: ChannelSave): Promise<void> {
    if (!input.voiceVersionId) {
      const issues = voiceIssues(input.voice, input.language);
      if (issues.length > 0)
        throw new RejectedError(
          "invalid voice",
          issues.map((i) => ({ ...i, path: ["voice", ...i.path] })),
        );
      await requireSamples(this.db, this.storage.assets, input.voice);
    }
    const logo = input.brandKit.logoAssetId;
    if (logo) {
      const [row] = await this.db
        .select({ kind: asset.kind })
        .from(asset)
        .where(eq(asset.id, logo));
      if (row?.kind !== "brand")
        throw new RejectedError("logoAssetId must be an uploaded brand asset");
      await requireAssets(this.storage.assets).verify([logo]);
    }
  }

  /** The columns `input` sets: a saved voice brings its own settings. */
  private async columns(tx: Tx, input: ChannelSave) {
    const { voiceVersionId, ...settings } = input;
    if (!voiceVersionId) return settings;
    const { v } = await versionFor(tx, voiceVersionId, input.language);
    return { ...settings, voice: v.config, voiceVersionId };
  }

  private async write<T>(op: () => Promise<T>, slug: string): Promise<T> {
    try {
      return await op();
    } catch (error) {
      if (errorCode(error) === "23505")
        throw new ConflictError(`a channel with the slug ${slug} exists`);
      throw error;
    }
  }

  async create(input: ChannelSave): Promise<Channel> {
    await this.check(input);
    const row = await this.write(
      () =>
        this.db.transaction(async (tx) => {
          const [created] = await tx
            .insert(channel)
            .values(await this.columns(tx, input))
            .returning();
          if (input.avatar) await wearAvatar(tx, created!.id, input.avatar);
          await ownerDid(tx, "channel_created", created!);
          return created!;
        }),
      input.slug,
    );
    return toChannel(row);
  }

  /** How many posts the channel stops without these platforms (FR-PO-12). */
  async stops(id: string, off: Platform[]): Promise<PlatformStops> {
    const { platforms } = await this.row(id);
    return stopsOf(
      this.db,
      id,
      platforms.filter((p) => off.includes(p)),
    );
  }

  /**
   * Replaces the settings. The slug names the channel's storage folder, so it
   * never changes. A platform that is taken off stops its open posts, in the
   * same transaction (FR-PO-12); the answer says what became of each. Of the
   * list only what the owner changed is changed: their page can show an old one.
   */
  async update(
    id: string,
    { platformChange, ...input }: ChannelUpdate,
  ): Promise<ChannelSaved> {
    const current = await this.row(id);
    if (current.deletingAt) throw new ConflictError(BEING_DELETED);
    if (input.slug !== current.slug)
      throw new RejectedError("the slug of a channel cannot change");
    await this.check(input);
    const worn = current.avatar && ChannelAvatar.parse(current.avatar);
    let taken: Taken[] = [];
    const save = async (tx: Tx) => {
      const columns = await this.columns(tx, input);
      const [now] = await tx
        .select({ platforms: channel.platforms })
        .from(channel)
        .where(eq(channel.id, id))
        .for("no key update");
      const list = now!.platforms;
      const platforms = withChange(list, platformChange ?? NO_CHANGE);
      if (!platformChange && !sameList(list, input.platforms))
        throw new ConflictError(LOAD_AGAIN);
      if (platforms.length === 0)
        throw new ConflictError(
          "The channel would have no platform left: its list has changed meanwhile. Load the page again.",
        );
      const off = list.filter((p) => !platforms.includes(p));
      taken = off.length > 0 ? await stopPosts(tx, id, off) : [];
      const [row] = await tx
        .update(channel)
        .set({
          // Another voice than the saved one, or in another language, is the
          // channel's own.
          ...((input.language !== current.language ||
            !isDeepStrictEqual(input.voice, current.voice)) && {
            voiceVersionId: null,
          }),
          ...columns,
          platforms,
        })
        .where(eq(channel.id, id))
        .returning();
      if (input.avatar && !(worn && sameAvatar(worn, input.avatar)))
        await wearAvatar(tx, id, input.avatar);
      await ownerDid(tx, "channel_updated", row!);
      return toChannel(row!);
    };
    const saved = await unlessMeanwhile(() => this.db.transaction(save));
    if (taken.length === 0) return saved;
    await this.storage.sending?.settle({ channelId: id });
    return { ...saved, stopped: await becameOf(this.db, taken) };
  }

  async setArchived(id: string, archived: boolean): Promise<Channel> {
    const before = await this.row(id);
    return this.db.transaction(async (tx) => {
      const now = this.now();
      if (archived) {
        await tx
          .select({ id: channel.id })
          .from(channel)
          .where(eq(channel.id, id))
          .for("no key update");
        await settleHours(tx, id, now.getTime());
      }
      // The Autopilot plans nothing meanwhile, so those hours are none it missed.
      else if (before.archivedAt)
        await tx
          .update(autopilotChannel)
          .set({ plannedThrough: now, pending: {} })
          .where(
            and(
              eq(autopilotChannel.channelId, id),
              eq(autopilotChannel.on, true),
            ),
          );
      const [row] = await tx
        .update(channel)
        .set({ archivedAt: archived ? now : null })
        // Checked in the update: a deletion that begins now stays begun.
        .where(and(eq(channel.id, id), isNull(channel.deletingAt)))
        .returning();
      if (!row) throw new ConflictError(BEING_DELETED);
      await ownerDid(
        tx,
        archived ? "channel_archived" : "channel_restored",
        row!,
      );
      return toChannel(row!);
    });
  }

  private requireStore(): ObjectStore {
    if (!this.storage.store)
      throw Object.assign(new Error("object storage is not configured"), {
        statusCode: 503,
      });
    return this.storage.store;
  }

  /** The archive's manifest and the assets whose bytes go with it. */
  async manifest(id: string): Promise<{
    manifest: ChannelExport;
    objects: { id: string; key: string; bytes: number }[];
  }> {
    const row = await this.row(id);
    const settings = settingsOf(row);
    const [namedVoice = null] = row.voiceVersionId
      ? await this.db
          .select({ name: voice.name, version: voiceVersion.version })
          .from(voiceVersion)
          .innerJoin(voice, eq(voice.id, voiceVersion.voiceId))
          .where(eq(voiceVersion.id, row.voiceVersionId))
      : [];
    const items = await this.db
      .select()
      .from(libraryItem)
      .where(
        and(eq(libraryItem.scope, "channel"), eq(libraryItem.channelId, id)),
      )
      .orderBy(
        asc(libraryItem.kind),
        asc(libraryItem.key),
        asc(libraryItem.version),
      );
    const ids = [
      ...new Set([
        ...referencedAssets(settings),
        ...items.flatMap((i) => (i.assetId ? [i.assetId] : [])),
      ]),
    ];
    const rows =
      ids.length === 0
        ? []
        : await this.db
            .select()
            .from(asset)
            .where(inArray(asset.id, ids))
            .orderBy(asc(asset.id));
    const missing = ids.filter((i) => !rows.some((r) => r.id === i));
    if (missing.length > 0)
      throw new ConflictError(
        `the channel points at assets that no longer exist: ${missing.join(", ")}`,
      );
    return {
      manifest: {
        format: CHANNEL_EXPORT_FORMAT,
        version: 1,
        exportedAt: this.now().toISOString(),
        channel: settings,
        namedVoice,
        libraryItems: items.map((i) => ({
          id: i.id,
          kind: i.kind,
          key: i.key,
          version: i.version,
          meta: i.meta,
          assetId: i.assetId,
          licence: i.licence,
          source: i.source,
        })),
        assets: rows.map((r) => ({
          id: r.id,
          kind: r.kind,
          mime: r.mime,
          bytes: r.bytes,
          sha256: r.sha256,
        })),
      },
      objects: rows.map((r) => ({
        id: r.id,
        key: r.objectKey,
        bytes: r.bytes,
      })),
    };
  }

  /**
   * The channel archive (PRD FR-CH-2): a `.tar.gz` with `manifest.json`, then
   * `assets/<id>` for every asset it lists. Streamed: assets are never held
   * in memory. Every object is checked before the first byte is sent.
   */
  async export(
    id: string,
    onError: (error: Error) => void = () => undefined,
  ): Promise<{ filename: string; stream: Readable }> {
    const { manifest, objects } = await this.manifest(id);
    const store = objects.length > 0 ? this.requireStore() : undefined;
    for (const o of objects) {
      const size = await store!.size(o.key);
      if (size !== o.bytes)
        throw new ConflictError(`the object of asset ${o.id} is missing`);
    }
    const body = Buffer.from(JSON.stringify(manifest, null, 2) + "\n");
    async function* files(): AsyncGenerator<TarFile> {
      yield { name: MANIFEST, size: body.byteLength, body };
      for (const o of objects)
        yield {
          name: `assets/${o.id}`,
          size: o.bytes,
          body: await store!.read(o.key),
        };
    }
    const mtime = Math.floor(this.now().getTime() / 1000);
    const gzip = createGzip();
    pipeline(Readable.from(writeTar(files(), mtime)), gzip, (error) => {
      if (error) onError(error);
    });
    return {
      filename: `${manifest.channel.slug}.media-channel.tar.gz`,
      stream: gzip,
    };
  }

  /**
   * Restores a channel from its archive. The slug must be free. Ids are kept
   * when free, so export → delete → import gives the same channel; an asset
   * that still exists with the same bytes is reused, not uploaded again.
   */
  async import(source: Readable): Promise<Channel> {
    const gunzip = createGunzip();
    pipeline(source, gunzip, () => undefined);
    const uploaded: string[] = [];
    try {
      return await this.importEntries(
        readTar(gunzip, MAX_ARCHIVE_ENTRY_BYTES),
        uploaded,
      );
    } catch (error) {
      if (uploaded.length > 0)
        await this.storage.store?.remove(uploaded).catch(() => undefined);
      if (error instanceof TarError)
        throw new RejectedError(`not a channel archive: ${error.message}`);
      if (errorCode(error)?.startsWith("Z_"))
        throw new RejectedError(
          "not a channel archive: not gzip data, or cut short",
        );
      throw error;
    }
  }

  private async importEntries(
    entries: AsyncGenerator<{ name: string; body: Buffer }>,
    uploaded: string[],
  ): Promise<Channel> {
    const first = await entries.next();
    if (first.done || first.value.name !== MANIFEST)
      throw new RejectedError(
        `not a channel archive: ${MANIFEST} must come first`,
      );
    let json: unknown;
    try {
      json = JSON.parse(first.value.body.toString("utf8"));
    } catch {
      throw new RejectedError(`not a channel archive: ${MANIFEST} is not JSON`);
    }
    const parsed = ChannelExport.safeParse(json);
    if (!parsed.success)
      throw new RejectedError("invalid channel archive", parsed.error.issues);
    const manifest = parsed.data;
    const { id: wantedId, ...input } = manifest.channel;

    const listed = new Map(manifest.assets.map((a) => [a.id, a]));
    if (listed.size !== manifest.assets.length)
      throw new RejectedError("the archive lists an asset twice");
    for (const ref of [
      ...referencedAssets(input),
      ...manifest.libraryItems.flatMap((i) => (i.assetId ? [i.assetId] : [])),
    ])
      if (!listed.has(ref))
        throw new RejectedError(`the archive misses the asset ${ref}`);
    for (const a of manifest.assets)
      if (ASSET_TTL[a.kind] !== "keep")
        throw new RejectedError(`a ${a.kind} asset cannot be restored`);

    const [taken] = await this.db
      .select({ id: channel.id })
      .from(channel)
      .where(eq(channel.slug, input.slug));
    if (taken)
      throw new ConflictError(`a channel with the slug ${input.slug} exists`);

    // Reuse identical assets still in place; give a new id to any id now taken by other bytes.
    const existing =
      listed.size === 0
        ? []
        : await this.db
            .select()
            .from(asset)
            .where(inArray(asset.id, [...listed.keys()]));
    const ids = new Map<string, string>();
    const toUpload = new Map<string, ExportedAsset>();
    for (const a of manifest.assets) {
      const row = existing.find((r) => r.id === a.id);
      if (row && row.sha256 === a.sha256 && row.bytes === a.bytes)
        ids.set(a.id, a.id);
      else {
        ids.set(a.id, row ? randomUUID() : a.id);
        toUpload.set(a.id, a);
      }
    }
    const store = toUpload.size > 0 ? this.requireStore() : undefined;

    const keys = new Map<string, string>();
    const seen = new Set<string>();
    for await (const entry of entries) {
      const id = ASSET_ENTRY.exec(entry.name)?.[1];
      if (!id || !listed.has(id) || seen.has(id))
        throw new RejectedError(
          `unexpected file in the archive: ${entry.name}`,
        );
      seen.add(id);
      const wanted = toUpload.get(id);
      if (!wanted) continue; // reused: the bytes are already in storage
      const sha256 = createHash("sha256").update(entry.body).digest("hex");
      if (entry.body.byteLength !== wanted.bytes || sha256 !== wanted.sha256)
        throw new RejectedError(`assets/${id} does not match the manifest`);
      const key = `${PREFIX.keep}${input.slug}/${ids.get(id)}`;
      await store!.write(key, entry.body, wanted.mime);
      uploaded.push(key);
      keys.set(id, key);
    }
    for (const id of toUpload.keys())
      if (!keys.has(id))
        throw new RejectedError(`the archive misses assets/${id}`);

    const map = (id: string) => ids.get(id) as string;
    const settings: ChannelInput = {
      ...input,
      brandKit: {
        ...input.brandKit,
        logoAssetId: input.brandKit.logoAssetId
          ? map(input.brandKit.logoAssetId)
          : null,
      },
      voice:
        input.voice.source === "clone"
          ? {
              ...input.voice,
              sampleAssetIds: input.voice.sampleAssetIds.map(map),
              ...(input.voice.settings && {
                settings: {
                  ...input.voice.settings,
                  ...(input.voice.settings.reference && {
                    reference: map(input.voice.settings.reference),
                  }),
                },
              }),
            }
          : input.voice,
    };
    const now = this.now();
    const row = await this.write(
      () =>
        this.db.transaction(async (tx) => {
          const [free] = await tx
            .select({ id: channel.id })
            .from(channel)
            .where(eq(channel.id, wantedId));
          const [created] = await tx
            .insert(channel)
            .values({
              ...settings,
              id: free ? randomUUID() : wantedId,
              voiceVersionId: manifest.namedVoice
                ? await savedVoice(tx, manifest.namedVoice.name, settings)
                : null,
            })
            .returning();
          const channelId = created!.id;
          if (settings.avatar) await wearAvatar(tx, channelId, settings.avatar);
          if (toUpload.size > 0)
            await tx.insert(asset).values(
              [...toUpload.values()].map((a) => ({
                id: map(a.id),
                kind: a.kind,
                objectKey: keys.get(a.id) as string,
                ttlClass: "keep" as const,
                bytes: a.bytes,
                sha256: a.sha256,
                mime: a.mime,
                verifiedAt: now,
                channelId,
                createdAt: now,
              })),
            );
          if (manifest.libraryItems.length > 0) {
            const itemIds = manifest.libraryItems.map((i) => i.id);
            const takenItems = new Set(
              (
                await tx
                  .select({ id: libraryItem.id })
                  .from(libraryItem)
                  .where(inArray(libraryItem.id, itemIds))
              ).map((r) => r.id),
            );
            await tx.insert(libraryItem).values(
              manifest.libraryItems.map((i) => ({
                ...i,
                id: takenItems.has(i.id) ? randomUUID() : i.id,
                assetId: i.assetId ? map(i.assetId) : null,
                scope: "channel" as const,
                channelId,
              })),
            );
          }
          await ownerDid(tx, "channel_imported", created!);
          return created!;
        }),
      input.slug,
    );
    return toChannel(row);
  }
}

/**
 * The saved voice of an imported channel (FR-VO-8): the version with the same
 * name and settings if it is here, otherwise a new voice.
 */
async function savedVoice(
  tx: Tx,
  name: string,
  { language, voice: config }: ChannelInput,
): Promise<string> {
  const known = await tx
    .select({ id: voiceVersion.id, config: voiceVersion.config })
    .from(voiceVersion)
    .innerJoin(voice, eq(voice.id, voiceVersion.voiceId))
    .where(and(eq(voice.name, name), eq(voice.language, language)));
  const same = known.find((v) => isDeepStrictEqual(v.config, config));
  if (same) return same.id;
  for (let n = 1; ; n += 1) {
    const suffix = n === 1 ? "" : ` (${n})`;
    const [created] = await tx
      .insert(voice)
      .values({ name: name.slice(0, 60 - suffix.length) + suffix, language })
      .onConflictDoNothing()
      .returning();
    if (!created) continue;
    const [version] = await tx
      .insert(voiceVersion)
      .values({ voiceId: created.id, version: 1, config })
      .returning();
    return version!.id;
  }
}

/** What the owner did with a channel, under the name it had then. */
const ownerDid = (
  tx: Tx,
  type: EventType,
  c: { id?: string; name: string },
): Promise<void> =>
  recordEvent(tx, {
    type,
    actor: "owner",
    channelId: c.id,
    data: { name: c.name.slice(0, 200) },
  });
