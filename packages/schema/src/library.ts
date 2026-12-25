import { z } from "zod";
import { Id, LibraryItemKind, LibraryScope } from "./common.js";

/**
 * Licences the Studio knows (PRD FR-LIB-3). `commercial` says whether the
 * licence allows use in videos that may earn money: music, sfx and font
 * items need one that does. Anything not listed counts as "does not".
 * CC BY-ND is out: setting music to a video is an adaptation.
 */
export const LICENCES = {
  own: { label: "Made by the owner", commercial: true },
  "CC0-1.0": { label: "CC0 1.0 (public domain)", commercial: true },
  "CC-BY-4.0": { label: "CC BY 4.0 (credit the author)", commercial: true },
  "CC-BY-3.0": { label: "CC BY 3.0 (credit the author)", commercial: true },
  "CC-BY-SA-4.0": { label: "CC BY-SA 4.0", commercial: true },
  "OFL-1.1": { label: "SIL Open Font License 1.1", commercial: true },
  "Apache-2.0": { label: "Apache 2.0", commercial: true },
  MIT: { label: "MIT", commercial: true },
  "Sonniss-GDC": {
    label: "Sonniss GameAudioGDC (in videos, never as sounds)",
    commercial: true,
  },
  "public-domain": { label: "Public domain", commercial: true },
  Pixabay: { label: "Pixabay Content License", commercial: true },
  "CC-BY-NC-4.0": { label: "CC BY-NC 4.0 (non-commercial)", commercial: false },
  "CC-BY-NC-SA-4.0": {
    label: "CC BY-NC-SA 4.0 (non-commercial)",
    commercial: false,
  },
  "CC-BY-ND-4.0": { label: "CC BY-ND 4.0 (no adaptations)", commercial: false },
  "personal-use-only": { label: "Personal use only", commercial: false },
  unknown: { label: "Unknown", commercial: false },
} as const satisfies Record<string, { label: string; commercial: boolean }>;
export type KnownLicence = keyof typeof LICENCES;

/** Item kinds whose licence must allow commercial use (FR-LIB-3). */
export const COMMERCIAL_LICENCE_KINDS = ["music", "sfx", "font"] as const;

export const LibraryKey = z
  .string()
  .max(60)
  .regex(/^[a-z][a-z0-9-]*$/, "lowercase letters, digits and dashes");

const LibraryItemFields = z.strictObject({
  scope: LibraryScope,
  /** Set exactly when scope is `channel`. */
  channelId: Id.nullable(),
  kind: LibraryItemKind,
  key: LibraryKey,
  version: z.number().int().min(1),
  meta: z.record(z.string(), z.unknown()),
  /** The item's file (font, music track, icon…); null for data-only items. */
  assetId: Id.nullable(),
  licence: z.string().min(1).max(60),
  /** Where it came from: a URL, or "owner" / "agent" for own work. */
  source: z.string().min(1).max(500),
});

/** A new library item (FR-LIB-1…3). Items are versioned: a change is a new version. */
export const LibraryItemInput = LibraryItemFields.refine(
  (i) => (i.scope === "channel") === (i.channelId !== null),
  {
    message: "channelId is set for channel items, and only for them",
    path: ["channelId"],
  },
);
export type LibraryItemInput = z.infer<typeof LibraryItemInput>;

export const LibraryItem = LibraryItemFields.extend({
  id: Id,
  createdAt: z.iso.datetime(),
});
export type LibraryItem = z.infer<typeof LibraryItem>;
export const LibraryList = z.array(LibraryItem);

export const LibraryQuery = z.strictObject({
  /** The channel whose items to add to the global ones; global only when absent. */
  channelId: Id.optional(),
  kind: LibraryItemKind.optional(),
});
export type LibraryQuery = z.infer<typeof LibraryQuery>;

export const LibraryResolveQuery = z.strictObject({
  channelId: Id.optional(),
  kind: LibraryItemKind,
  key: LibraryKey,
  version: z.coerce.number().int().min(1).optional(),
});
