import {
  COMMERCIAL_LICENCE_KINDS,
  LICENCES,
  type LibraryItemKind,
} from "@media/schema";

/** The fields resolution needs; rows and API items both have them. */
export interface ResolvableItem {
  scope: "global" | "channel";
  kind: LibraryItemKind;
  key: string;
  version: number;
}

/**
 * PRD FR-LIB-3: music, sfx and font items need a licence that allows
 * commercial use. Returns why an item is refused, or undefined.
 */
export function licenceProblem(
  kind: LibraryItemKind,
  licence: string,
): string | undefined {
  if (!(COMMERCIAL_LICENCE_KINDS as readonly string[]).includes(kind))
    return undefined;
  const known = Object.hasOwn(LICENCES, licence)
    ? LICENCES[licence as keyof typeof LICENCES]
    : undefined;
  if (known?.commercial) return undefined;
  return `a ${kind} item needs a licence that allows commercial use; ${licence} does not`;
}

const sameName =
  (kind: LibraryItemKind, key: string) =>
  (i: ResolvableItem): boolean =>
    i.kind === kind && i.key === key;

const latest = <T extends ResolvableItem>(items: T[]): T | undefined =>
  items.reduce<T | undefined>(
    (best, i) => (!best || i.version > best.version ? i : best),
    undefined,
  );

/**
 * PRD FR-LIB-1 and FR-LIB-4. `items` are the global items plus one channel's.
 * - Unpinned: a channel item overrides every global item with the same
 *   `(kind, key)`; within the winning scope, the latest version.
 * - Pinned (`key@version` in a storyboard): that exact version, the channel's
 *   first, so old videos still render after newer versions or overrides.
 */
export function resolveItem<T extends ResolvableItem>(
  items: T[],
  kind: LibraryItemKind,
  key: string,
  version?: number,
): T | undefined {
  const named = items.filter(sameName(kind, key));
  const channel = named.filter((i) => i.scope === "channel");
  const global = named.filter((i) => i.scope === "global");
  if (version !== undefined)
    return (
      channel.find((i) => i.version === version) ??
      global.find((i) => i.version === version)
    );
  return latest(channel) ?? latest(global);
}

/** What a channel sees: one item per `(kind, key)`, resolved as above, sorted by kind then key. */
export function resolveLibrary<T extends ResolvableItem>(items: T[]): T[] {
  const names = new Map<string, T>();
  for (const i of items) names.set(`${i.kind}\u0000${i.key}`, i);
  return [...names.values()]
    .map((i) => resolveItem(items, i.kind, i.key) as T)
    .sort((a, b) =>
      a.kind === b.kind
        ? a.key.localeCompare(b.key)
        : a.kind.localeCompare(b.kind),
    );
}
