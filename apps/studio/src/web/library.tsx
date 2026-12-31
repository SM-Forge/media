import {
  COMMERCIAL_LICENCE_KINDS,
  LICENCES,
  SoundMemory,
  type ChannelSummary,
  type LibraryItem,
  type LibraryItemKind,
} from "@media/schema";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, useNavigate } from "@tanstack/react-router";
import { Suspense, useState, type FormEvent } from "react";
import { useApi } from "./api.js";
import { Problems } from "./channel-form.js";
import { Icon, type IconName } from "./icons.js";
import { useBan } from "./sounds.js";
import { QueryState } from "./status.js";
import { EmptyState, Modal, PageHead, useUi } from "./ui.js";
import { lazyPart } from "./update.js";

const route = getRouteApi("/library");
// With Remotion and the scenes, in the chunk the preview uses.
const SceneCatalogue = lazyPart(() =>
  import("./scene-catalogue.js").then((m) => m.SceneCatalogue),
);

const Drawings = lazyPart(() =>
  import("./scene-catalogue.js").then((m) => m.Drawings),
);

const KINDS = {
  scene: ["Scenes", "clapper"],
  font: ["Fonts", "type"],
  icon: ["Icons", "smile"],
  music: ["Music", "music"],
  sfx: ["Sound effects", "volume"],
  caption_style: ["Caption styles", "captions"],
  palette: ["Palettes", "palette"],
  prompt: ["Prompts", "message"],
  drawing: ["Drawings", "pencil"],
} as const satisfies Record<LibraryItemKind, readonly [string, IconName]>;
const ALL_KINDS = Object.keys(KINDS) as LibraryItemKind[];
/** Scenes are code of the Studio, and drawings come from its videos: not from this form. */
const ADDED: LibraryItemKind[] = ALL_KINDS.filter(
  (k) => k !== "scene" && k !== "drawing",
);
const OTHER = "__other__";

/** Adds a version of an item; a file (font, track, icon) is uploaded first. */
function AddItem({
  channel,
  kind: startKind,
  onAdded,
  onClose,
}: {
  channel: ChannelSummary | undefined;
  kind: LibraryItemKind;
  onAdded: (item: LibraryItem) => void;
  onClose: () => void;
}) {
  const channelId = channel?.id;
  const api = useApi();
  const queryClient = useQueryClient();
  const [scope, setScope] = useState<"global" | "channel">("global");
  const [kind, setKind] = useState<LibraryItemKind>(
    ADDED.includes(startKind) ? startKind : "music",
  );
  const [key, setKey] = useState("");
  const [version, setVersion] = useState("1");
  const [licence, setLicence] = useState<string>("CC0-1.0");
  const [otherLicence, setOtherLicence] = useState("");
  const [source, setSource] = useState("");
  const [meta, setMeta] = useState("{}");
  const [file, setFile] = useState<File | undefined>();
  const add = useMutation({
    mutationFn: async () => {
      let parsedMeta: Record<string, unknown>;
      try {
        parsedMeta = JSON.parse(meta) as Record<string, unknown>;
      } catch {
        throw new Error("Meta must be a JSON object.");
      }
      const assetId = file
        ? await api.uploadAsset(
            "library",
            file,
            scope === "channel" ? channelId : undefined,
          )
        : null;
      return api.createLibraryItem({
        scope,
        channelId: scope === "channel" ? (channelId ?? null) : null,
        kind,
        key,
        version: Number(version),
        meta: parsedMeta,
        assetId,
        licence: licence === OTHER ? otherLicence : licence,
        source,
      });
    },
    onSuccess: async (item) => {
      await queryClient.invalidateQueries({ queryKey: ["library"] });
      onAdded(item);
    },
  });
  const chosen =
    licence === OTHER ? undefined : LICENCES[licence as keyof typeof LICENCES];
  const needsCommercial = (
    COMMERCIAL_LICENCE_KINDS as readonly string[]
  ).includes(kind);

  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        add.mutate();
      }}
      noValidate
    >
      <div className="modal-body">
        <h2 id="add-item">Add an item</h2>
        <label className="field">
          <span>Scope</span>
          <select
            name="scope"
            value={scope}
            onChange={(e) => setScope(e.target.value as "global" | "channel")}
          >
            <option value="global">Every channel</option>
            {channel && <option value="channel">{channel.name}</option>}
          </select>
        </label>
        <label className="field">
          <span>Kind</span>
          <select
            name="kind"
            value={kind}
            onChange={(e) => setKind(e.target.value as LibraryItemKind)}
          >
            {ADDED.map((k) => (
              <option key={k} value={k}>
                {KINDS[k][0]}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Key</span>
          <input
            name="key"
            value={key}
            onChange={(e) => setKey(e.target.value)}
          />
        </label>
        <label className="field">
          <span>Version</span>
          <input
            name="version"
            type="number"
            min={1}
            value={version}
            onChange={(e) => setVersion(e.target.value)}
          />
        </label>
        <label className="field">
          <span>Licence</span>
          <select
            name="licence"
            value={licence}
            onChange={(e) => setLicence(e.target.value)}
          >
            {Object.entries(LICENCES).map(([id, l]) => (
              <option key={id} value={id}>
                {l.label}
              </option>
            ))}
            <option value={OTHER}>Other…</option>
          </select>
        </label>
        {licence === OTHER && (
          <label className="field">
            <span>Licence name</span>
            <input
              name="otherLicence"
              value={otherLicence}
              onChange={(e) => setOtherLicence(e.target.value)}
            />
          </label>
        )}
        {needsCommercial && !chosen?.commercial && (
          <p className="warn">
            An item of the kind “{KINDS[kind][0]}” needs a licence that allows
            commercial use: the Studio will refuse this one.
          </p>
        )}
        <label className="field">
          <span>Source (URL, or owner / agent)</span>
          <input
            name="source"
            value={source}
            onChange={(e) => setSource(e.target.value)}
          />
        </label>
        <label className="field">
          <span>File (optional)</span>
          <input
            type="file"
            name="file"
            onChange={(e) => setFile(e.target.files?.[0])}
          />
        </label>
        <label className="field">
          <span>Meta (JSON)</span>
          <textarea
            name="meta"
            rows={3}
            value={meta}
            onChange={(e) => setMeta(e.target.value)}
          />
        </label>
        <Problems error={add.error} />
      </div>
      <div className="modal-foot">
        <button type="button" className="btn ghost" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="btn primary" disabled={add.isPending}>
          {add.isPending ? "Adding…" : "Add the item"}
        </button>
      </div>
    </form>
  );
}

/** What the Studio remembers of a recording (FR-SD-4); undefined for the owner's own effects. */
const soundOf = (item: LibraryItem) =>
  item.kind === "sfx" ? SoundMemory.safeParse(item.meta).data : undefined;

/** What the item holds, in one line: its settings are free-form. */
function details(item: LibraryItem): string {
  const { meta } = item;
  const sound = soundOf(item);
  if (sound)
    return [
      sound.collection,
      sound.heardAs.length > 0 && `heard as: ${sound.heardAs.join("; ")}`,
    ]
      .filter(Boolean)
      .join(", ");
  return Object.entries(meta)
    .map(
      ([k, v]) =>
        `${k}: ${typeof v === "object" ? JSON.stringify(v) : String(v)}`,
    )
    .join(", ");
}

function Items({
  items,
  inUse,
  channels,
  onDelete,
  onAllow,
}: {
  items: readonly LibraryItem[];
  inUse: ReadonlySet<string>;
  channels: ReadonlyMap<string, string>;
  onDelete: (item: LibraryItem) => void;
  /** Takes the ban of a sound back. */
  onAllow: (item: LibraryItem, sound: SoundMemory) => void;
}) {
  /** Why a channel does not use it: its own item, or a newer version. */
  const unused = (i: LibraryItem) =>
    inUse.has(i.id)
      ? undefined
      : i.scope === "global" &&
          items.some((o) => o.scope === "channel" && o.key === i.key)
        ? "replaced by the channel’s own"
        : "older version";
  return (
    <div className="table-room">
      <table className="library folds">
        <thead>
          <tr>
            <th scope="col">Item</th>
            <th scope="col" className="l-for">
              For
            </th>
            <th scope="col" className="l-licence">
              Licence and source
            </th>
            <th scope="col" className="t-bin">
              <span className="sr-only">Delete</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {items.map((i) => {
            const why = unused(i);
            const sound = soundOf(i);
            const about = [i.assetId && "File", details(i)]
              .filter(Boolean)
              .join(", ");
            return (
              <tr key={i.id} className={why && "unused"}>
                <td>
                  {sound ? (
                    <span title={i.key}>{sound.title}</span>
                  ) : (
                    <span className="mono">{i.key}</span>
                  )}
                  <small className="muted">
                    {[`Version ${i.version}`, why].filter(Boolean).join(", ")}
                  </small>
                  {sound?.banned && (
                    <small className="sound-banned">
                      <span>Never again</span>
                      <button
                        type="button"
                        className="btn ghost sm"
                        aria-label={`Allow again: ${sound.title}`}
                        onClick={() => onAllow(i, sound)}
                      >
                        Allow again
                      </button>
                    </small>
                  )}
                  {about && (
                    <small className="muted two-lines" title={about}>
                      {about}
                    </small>
                  )}
                </td>
                <td>
                  <span className={`chip scope-${i.scope}`}>
                    {i.channelId
                      ? (channels.get(i.channelId) ?? "One channel")
                      : "Every channel"}
                  </span>
                </td>
                <td>
                  {licenceLabel(i.licence)}
                  <small className="muted two-lines" title={i.source}>
                    {i.source}
                  </small>
                </td>
                <td>
                  <button
                    type="button"
                    className="btn ghost sm icon-only"
                    aria-label={`Delete ${i.key}, version ${i.version}`}
                    title="Delete"
                    onClick={() => onDelete(i)}
                  >
                    <Icon name="trash" size={13} />
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

const licenceLabel = (licence: string) =>
  Object.hasOwn(LICENCES, licence)
    ? LICENCES[licence as keyof typeof LICENCES].label
    : licence;

/** What videos are made of (PRD FR-LIB-1…4), as one channel sees it. */
export function LibraryPage() {
  const api = useApi();
  const { channel, kind = "scene" } = route.useSearch();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { confirm, toast } = useUi();
  const [adding, setAdding] = useState(false);
  const query = { channelId: channel };
  const channels = useQuery({
    queryKey: ["channels", "live"],
    queryFn: () => api.channels(),
  });
  const items = useQuery({
    queryKey: ["library", "all", channel ?? "global"],
    queryFn: () => api.library(query),
  });
  const used = useQuery({
    queryKey: ["library", "resolved", channel ?? "global"],
    queryFn: () => api.libraryResolved(query),
  });
  const remove = useMutation({
    mutationFn: (item: LibraryItem) => api.deleteLibraryItem(item.id),
    onSuccess: async (_, item) => {
      await queryClient.invalidateQueries({ queryKey: ["library"] });
      toast({
        text: "The item is deleted",
        detail: `${item.key}@${item.version}`,
      });
    },
  });
  const ban = useBan();
  const askToDelete = async (item: LibraryItem) => {
    const sound = soundOf(item);
    const yes = await confirm({
      title: sound
        ? `Forget the sound “${sound.title}”?`
        : `Delete ${item.key}@${item.version}?`,
      body: sound
        ? "The Studio forgets that you kept or banned it. The recording itself stays, and may be chosen again."
        : "It is deleted for good, and videos that use this version cannot be rendered again.",
      confirm: "Delete the item",
      danger: true,
    });
    if (yes) remove.mutate(item);
  };
  const go = (to: { channel?: string | undefined; kind?: LibraryItemKind }) =>
    void navigate({ to: "/library", search: (was) => ({ ...was, ...to }) });
  const here = channels.data?.find((c) => c.id === channel);
  const shown = items.data?.filter((i) => i.kind === kind) ?? [];

  return (
    <section>
      <PageHead
        title="Library"
        actions={
          <button type="button" className="btn" onClick={() => setAdding(true)}>
            <Icon name="plus" size={13} />
            Add an item
          </button>
        }
      >
        What videos are made of: items for every channel, and each
        channel&apos;s own. A channel&apos;s own item replaces the one with the
        same key.
      </PageHead>
      <div className="toolbar">
        <label>
          As seen by{" "}
          <select
            className="input"
            name="channel"
            value={channel ?? ""}
            onChange={(e) => go({ channel: e.target.value || undefined })}
          >
            <option value="">Every channel</option>
            {channels.data?.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <Problems error={remove.error ?? ban.error} />
      <div className="lib">
        <nav className="lib-nav" aria-label="Kinds of items">
          {ALL_KINDS.map((k) => (
            <button
              key={k}
              type="button"
              aria-current={k === kind ? "true" : undefined}
              onClick={() => go({ kind: k })}
            >
              <Icon name={KINDS[k][1]} />
              <span>{KINDS[k][0]}</span>
              {k !== "scene" && items.data && (
                <small>{items.data.filter((i) => i.kind === k).length}</small>
              )}
            </button>
          ))}
        </nav>
        <div>
          {kind === "scene" ? (
            <Suspense
              fallback={<QueryState shape="scenes" pending error={null} />}
            >
              <SceneCatalogue channelId={channel} />
            </Suspense>
          ) : (
            <>
              <QueryState
                pending={
                  items.isPending || (used.isPending && shown.length > 0)
                }
                shape="library"
                error={items.error ?? used.error}
                retry={() => {
                  void items.refetch();
                  void used.refetch();
                }}
              />
              {items.data && shown.length === 0 && (
                <EmptyState
                  icon={KINDS[kind][1]}
                  title={`No ${KINDS[kind][0].toLowerCase()} yet.`}
                >
                  {kind === "drawing"
                    ? "When you approve a finished video, the drawings the agent made for it are kept here."
                    : kind === "sfx"
                      ? "When you approve a finished video, its sounds are kept here, and so are the ones you never want to hear again."
                      : "“Add an item” adds the first one. An item with a file, such as a music track, is uploaded with it."}
                </EmptyState>
              )}
              {kind === "drawing" && shown.length > 0 && (
                <Suspense
                  fallback={<QueryState shape="scenes" pending error={null} />}
                >
                  <Drawings
                    items={shown}
                    onDelete={(i) => void askToDelete(i)}
                  />
                </Suspense>
              )}
              {kind !== "drawing" && used.data && shown.length > 0 && (
                <Items
                  items={shown}
                  inUse={new Set(used.data.map((i) => i.id))}
                  channels={new Map(channels.data?.map((c) => [c.id, c.name]))}
                  onDelete={(i) => void askToDelete(i)}
                  onAllow={(
                    { key, source, licence },
                    { title, collection, credit, page },
                  ) =>
                    ban.mutate({
                      about: {
                        ...{ sound: key, title, collection, source, licence },
                        ...{ credit, page },
                      },
                      banned: false,
                    })
                  }
                />
              )}
              {(COMMERCIAL_LICENCE_KINDS as readonly string[]).includes(
                kind,
              ) && (
                <p className="muted">
                  {KINDS[kind][0]} must have a licence that allows commercial
                  use.
                </p>
              )}
            </>
          )}
        </div>
      </div>
      {adding && (
        <Modal labelledBy="add-item" onClose={() => setAdding(false)}>
          <AddItem
            channel={here}
            kind={kind}
            onClose={() => setAdding(false)}
            onAdded={(item) => {
              setAdding(false);
              toast({
                text: "The item is added",
                detail: `${item.key}@${item.version}`,
              });
              go({ kind: item.kind });
            }}
          />
        </Modal>
      )}
    </section>
  );
}
