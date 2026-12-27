import type {
  LibraryItem,
  LibraryItemInput,
  LibraryItemKind,
  LibraryQuery,
  SoundAbout,
} from "@media/schema";
import { and, asc, desc, eq, ne, or } from "drizzle-orm";
import { recordEvent } from "../activity/events.js";
import { BEING_DELETED } from "../channels/delete.js";
import type { Db } from "../db/client.js";
import { asset, channel, libraryItem } from "../db/schema.js";
import {
  licenceProblem,
  resolveItem,
  resolveLibrary,
} from "../domain/index.js";
import { ConflictError, NotFoundError, RejectedError } from "../errors.js";
import { banSound } from "../pipeline/sounds.js";
import type { AssetService } from "../storage/assets.js";
import type { ObjectStore } from "../storage/object-store.js";

type Row = typeof libraryItem.$inferSelect;

function toItem(row: Row): LibraryItem {
  return {
    id: row.id,
    scope: row.scope,
    channelId: row.channelId,
    kind: row.kind,
    key: row.key,
    version: row.version,
    meta: row.meta,
    assetId: row.assetId,
    licence: row.licence,
    source: row.source,
    createdAt: row.createdAt.toISOString(),
  };
}

const unavailable = (what: string) =>
  Object.assign(new Error(`${what} is not configured`), { statusCode: 503 });

/** Libraries (PRD FR-LIB-1…4): global and channel items, resolution, the licence rule. */
export class LibraryService {
  constructor(
    private readonly db: Db,
    private readonly storage: {
      assets?: AssetService | undefined;
      store?: ObjectStore | undefined;
    } = {},
  ) {}

  /** Global items, plus one channel's when `channelId` is given. */
  private async rows(query: LibraryQuery): Promise<Row[]> {
    const scope = query.channelId
      ? or(
          eq(libraryItem.scope, "global"),
          eq(libraryItem.channelId, query.channelId),
        )
      : eq(libraryItem.scope, "global");
    return this.db
      .select()
      .from(libraryItem)
      .where(
        and(scope, query.kind ? eq(libraryItem.kind, query.kind) : undefined),
      )
      .orderBy(
        asc(libraryItem.kind),
        asc(libraryItem.key),
        desc(libraryItem.scope), // enum order: channel items first
        desc(libraryItem.version),
      );
  }

  async list(query: LibraryQuery): Promise<LibraryItem[]> {
    return (await this.rows(query)).map(toItem);
  }

  /** What one channel (or, without one, the global scope) sees: one item per (kind, key). */
  async resolved(query: LibraryQuery): Promise<LibraryItem[]> {
    return resolveLibrary(await this.rows(query)).map(toItem);
  }

  async resolve(
    channelId: string | undefined,
    kind: LibraryItemKind,
    key: string,
    version?: number,
  ): Promise<LibraryItem> {
    const found = resolveItem(
      await this.rows({ channelId, kind }),
      kind,
      key,
      version,
    );
    if (!found)
      throw new NotFoundError(
        `no ${kind} item ${key}${version === undefined ? "" : `@${version}`}`,
      );
    return toItem(found);
  }

  async create(input: LibraryItemInput): Promise<LibraryItem> {
    const problem = licenceProblem(input.kind, input.licence);
    if (problem) throw new RejectedError(problem);
    if (input.channelId) {
      const [c] = await this.db
        .select({ deletingAt: channel.deletingAt })
        .from(channel)
        .where(eq(channel.id, input.channelId));
      if (!c) throw new RejectedError("unknown channelId");
      if (c.deletingAt) throw new ConflictError(BEING_DELETED);
    }
    if (input.assetId) {
      const [a] = await this.db
        .select({ kind: asset.kind })
        .from(asset)
        .where(eq(asset.id, input.assetId));
      if (a?.kind !== "library")
        throw new RejectedError("assetId must be an uploaded library asset");
      if (!this.storage.assets) throw unavailable("object storage");
      await this.storage.assets.verify([input.assetId]);
    }
    try {
      return await this.db.transaction(async (tx) => {
        const [row] = await tx.insert(libraryItem).values(input).returning();
        await recordEvent(tx, {
          type: "library_item_added",
          actor: "owner",
          channelId: row!.channelId ?? undefined,
          data: { name: nameOf(row!) },
        });
        return toItem(row!);
      });
    } catch (error) {
      if ((error as { cause?: { code?: string } }).cause?.code === "23505")
        throw new ConflictError(
          `${input.kind} ${input.key}@${input.version} already exists in this scope; add a new version`,
        );
      throw error;
    }
  }

  /** FR-SD-4. */
  async ban(about: SoundAbout, banned: boolean): Promise<void> {
    await banSound(this.db, about, banned);
  }

  /**
   * Deletes an item, and its file when no other item uses it (an explicit
   * owner action, TRD §9). Videos that pinned this version can no longer be
   * rendered again: the page asks for a confirmation.
   */
  async remove(id: string): Promise<void> {
    const [row] = await this.db
      .select()
      .from(libraryItem)
      .where(eq(libraryItem.id, id));
    if (!row) throw new NotFoundError(`unknown library item ${id}`);
    let key: string | undefined;
    if (row.assetId) {
      const [shared] = await this.db
        .select({ id: libraryItem.id })
        .from(libraryItem)
        .where(
          and(eq(libraryItem.assetId, row.assetId), ne(libraryItem.id, id)),
        )
        .limit(1);
      if (!shared) {
        const [a] = await this.db
          .select({ key: asset.objectKey })
          .from(asset)
          .where(eq(asset.id, row.assetId));
        key = a?.key;
        if (key && !this.storage.store) throw unavailable("object storage");
      }
    }
    await this.db.transaction(async (tx) => {
      await tx.delete(libraryItem).where(eq(libraryItem.id, id));
      if (key) await tx.delete(asset).where(eq(asset.id, row.assetId!));
      await recordEvent(tx, {
        type: "library_item_deleted",
        actor: "owner",
        channelId: row.channelId ?? undefined,
        data: { name: nameOf(row) },
      });
    });
    if (key) await this.storage.store!.remove([key]);
  }
}

/** For the activity log: "music intro@2". */
const nameOf = (i: { kind: string; key: string; version: number }) =>
  `${i.kind.replace("_", " ")} ${i.key}@${i.version}`.slice(0, 200);
