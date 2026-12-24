import {
  COMMERCIAL_LICENCE_KINDS,
  LICENCES,
  LibraryItemKind,
  type LibraryItem,
  type LibraryItemInput,
} from "@media/schema";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, useNavigate } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { useApi } from "./api.js";
import { Problems } from "./channel-form.js";
import { QueryState } from "./status.js";
import { EmptyState, PageHead, useUi } from "./ui.js";

const route = getRouteApi("/library");
const KINDS = LibraryItemKind.options;
const OTHER = "__other__";

/** Adds a version of an item; a file (font, track, icon) is uploaded first. */
function AddItem({ channelId }: { channelId?: string }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const [scope, setScope] = useState<"global" | "channel">("global");
  const [kind, setKind] = useState<LibraryItemInput["kind"]>("music");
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
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["library"] });
      setKey("");
      setFile(undefined);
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
      <fieldset>
        <legend>Add an item</legend>
        <label className="field">
          <span>Scope</span>
          <select
            name="scope"
            value={scope}
            onChange={(e) => setScope(e.target.value as "global" | "channel")}
          >
            <option value="global">Global</option>
            {channelId && <option value="channel">This channel</option>}
          </select>
        </label>
        <label className="field">
          <span>Kind</span>
          <select
            name="kind"
            value={kind}
            onChange={(e) =>
              setKind(e.target.value as LibraryItemInput["kind"])
            }
          >
            {KINDS.map((k) => (
              <option key={k} value={k}>
                {k.replace("_", " ")}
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
            A {kind} item needs a licence that allows commercial use: the Studio
            will refuse this one.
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
      </fieldset>
      <Problems error={add.error} />
      <button type="submit" className="btn primary" disabled={add.isPending}>
        {add.isPending ? "Adding…" : "Add the item"}
      </button>
    </form>
  );
}

export function LibraryPage() {
  const api = useApi();
  const { channel } = route.useSearch();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { confirm } = useUi();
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
    mutationFn: (id: string) => api.deleteLibraryItem(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["library"] }),
  });
  const inUse = new Set(used.data?.map((i) => i.id));
  const askToDelete = async (item: LibraryItem) => {
    const yes = await confirm({
      title: `Delete ${item.key}@${item.version}?`,
      body: "It is deleted for good, and videos that use this version cannot be rendered again.",
      confirm: "Delete the item",
      danger: true,
    });
    if (yes) remove.mutate(item.id);
  };

  return (
    <section>
      <PageHead title="Library">
        What videos are made of: scenes, fonts, icons, music, sounds, caption
        styles, palettes and prompts. A channel&apos;s own item replaces the
        global one with the same key.
      </PageHead>
      <label className="toolbar">
        Seen from{" "}
        <select
          className="input"
          name="channel"
          value={channel ?? ""}
          onChange={(e) =>
            void navigate({
              to: "/library",
              search: e.target.value ? { channel: e.target.value } : {},
            })
          }
        >
          <option value="">Global items only</option>
          {channels.data?.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </label>
      <QueryState
        pending={items.isPending}
        error={items.error}
        retry={items.refetch}
      />
      <Problems error={remove.error} />
      {items.data?.length === 0 && (
        <EmptyState icon="layers" title="No items yet.">
          Add the first one with the form below. Items that need a file, such as
          music, are uploaded with it.
        </EmptyState>
      )}
      {items.data && items.data.length > 0 && (
        <table>
          <thead>
            <tr>
              <th scope="col">Item</th>
              <th scope="col">Scope</th>
              <th scope="col">Licence</th>
              <th scope="col">Source</th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {items.data.map((i) => (
              <tr key={i.id}>
                <td>
                  {i.kind.replace("_", " ")} {i.key}@{i.version}
                  {inUse.has(i.id) && <span className="status"> in use</span>}
                  {i.assetId && <span className="muted"> (file)</span>}
                </td>
                <td>{i.scope}</td>
                <td>{i.licence}</td>
                <td className="muted">{i.source}</td>
                <td>
                  <button
                    type="button"
                    className="btn"
                    aria-label={`Delete ${i.kind} ${i.key}@${i.version}`}
                    onClick={() => void askToDelete(i)}
                  >
                    Delete
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <AddItem key={channel ?? "global"} channelId={channel} />
    </section>
  );
}
