import type {
  AssetKind,
  StorageOverview,
  StoragePart,
  StorageVideo,
} from "@media/schema";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useApi } from "./api.js";
import { QueryState } from "./status.js";
import { expiryDay, size, useFreeFiles, useKeepFilm } from "./storage-parts.js";
import { PageHead } from "./ui.js";

const KINDS: Record<AssetKind, string> = {
  final: "Films",
  publish_pack: "Covers and publish packs",
  thumbnail: "Thumbnails",
  thumbnail_jpeg: "Thumbnails, copies to keep",
  visual: "Pictures and clips",
  sound: "Sounds of one video",
  voice_take: "Voices",
  frames: "Still pictures",
  reference: "Reference videos",
  voice_sample: "Recordings of your voice",
  brand: "Logos and channel pictures",
  channel_export: "Saved channels",
  library: "Library: music, sounds, drawings",
};
/** The longest lists start with these. */
const SHOWN = 10;

const sum = (parts: readonly StoragePart[]) =>
  parts.reduce((total, p) => total + p.bytes, 0);
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** The parts by one of their properties, the largest group first. */
function grouped<K>(
  parts: readonly StoragePart[],
  by: (part: StoragePart) => K,
): { key: K; parts: StoragePart[]; bytes: number }[] {
  const groups = new Map<K, StoragePart[]>();
  for (const p of parts) {
    const key = by(p);
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }
  return [...groups]
    .map(([key, of]) => ({ key, parts: of, bytes: sum(of) }))
    .sort((a, b) => b.bytes - a.bytes);
}

/** `Expires 12 Feb`, `Expires from 3 Jan to 12 Feb`, or that it stays. */
function expires(parts: readonly StoragePart[]): string {
  const days = parts
    .flatMap((p) => [p.firstExpiry, p.lastExpiry])
    .filter((d) => d !== null)
    .sort((a, b) => a.localeCompare(b));
  if (days.length === 0) return "Stays until you delete it";
  const first = expiryDay(days[0]!);
  const last = expiryDay(days.at(-1)!);
  const some = parts.some((p) => p.firstExpiry === null);
  return `Expires ${first === last ? first : `from ${first} to ${last}`}${some ? "; some of it stays" : ""}`;
}

function Shares({
  title,
  rows,
  total,
}: {
  title: string;
  rows: { name: string; note?: string; bytes: number }[];
  total: number;
}) {
  return (
    <section className="card" aria-label={title}>
      <div className="card-head">
        <h2>{title}</h2>
      </div>
      <ul className="rows">
        {rows.map((r) => (
          <li key={r.name} className="space-share">
            <span>{r.name}</span>
            <b>{size(r.bytes)}</b>
            <i aria-hidden="true">
              <i style={{ width: `${(r.bytes / total) * 100}%` }} />
            </i>
            {r.note && <small>{r.note}</small>}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Total({ space }: { space: StorageOverview }) {
  const { bytes, limitBytes, alertBytes, heading } = space;
  return (
    <section className="card" aria-label="Total">
      <div className="storage">
        <p>
          <b>{size(bytes)}</b>{" "}
          <span className="muted">of {size(limitBytes)} free of charge</span>
        </p>
        <div className="storage-bar" aria-hidden="true">
          <i
            className="part-60d"
            style={{ width: `${Math.min(100, (bytes / limitBytes) * 100)}%` }}
          />
        </div>
        {bytes >= alertBytes && (
          <p className="warn">
            Almost full. Delete the files of videos you no longer need.
          </p>
        )}
        {heading ? (
          <p className={heading.bytes > limitBytes ? "warn" : undefined}>
            At the pace of the last {heading.days} days it settles near{" "}
            <b>{size(heading.bytes)}</b> in about two months, when as much
            expires as is made.
            {heading.bytes > limitBytes &&
              ` That is more than the free ${size(limitBytes)}.`}
          </p>
        ) : (
          <p className="muted">
            It is too early to say where this is heading: that takes two weeks
            of videos.
          </p>
        )}
        <p className="muted">
          The daily copies of the database are stored apart. They are not
          counted here, and nothing on this page can delete them.
        </p>
      </div>
    </section>
  );
}

/** Why its files cannot be deleted now. */
function held(v: StorageVideo): string | undefined {
  if (v.status === "in_progress") return "Being made";
  if (v.planned) return "In the calendar";
  return v.kept ? "Film kept" : undefined;
}

function VideoRow({
  video: v,
  parts,
  bytes,
  channel,
  chosen,
  onChoose,
  keep,
}: {
  video: StorageVideo;
  parts: StoragePart[];
  bytes: number;
  channel: string;
  chosen: boolean;
  onChoose: (on: boolean) => void;
  keep: ReturnType<typeof useKeepFilm>;
}) {
  const why = held(v);
  const film = parts.some((p) => p.kind === "final");
  return (
    <li className="space-video">
      <label className="space-pick">
        <input
          type="checkbox"
          checked={chosen}
          disabled={why !== undefined}
          aria-label={`Choose “${v.title}”`}
          onChange={(e) => onChoose(e.target.checked)}
        />
      </label>
      <div className="space-text">
        <Link
          className="space-title"
          to="/videos/$videoId"
          params={{ videoId: v.id }}
        >
          {v.title}
        </Link>
        <small>
          {[channel, v.status === "rejected" && "Discarded", why]
            .filter(Boolean)
            .join(" · ")}
        </small>
        <details>
          <summary>{expires(parts)}</summary>
          <ul>
            {parts.map((p) => (
              <li key={p.kind}>
                {KINDS[p.kind]}: {size(p.bytes)}.{" "}
                {p.kind === "final" && v.kept ? "Kept" : expires([p])}
              </li>
            ))}
          </ul>
        </details>
      </div>
      <b className="space-size">{size(bytes)}</b>
      {film && v.status === "done" && (
        <button
          type="button"
          className="btn sm"
          disabled={keep.pending}
          aria-label={`${v.kept ? "Stop keeping" : "Keep"} the film of “${v.title}”`}
          onClick={() => keep.set(v.id, !v.kept)}
        >
          {v.kept ? "Stop keeping" : "Keep film"}
        </button>
      )}
    </li>
  );
}

function Videos({ space }: { space: StorageOverview }) {
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [all, setAll] = useState(false);
  const free = useFreeFiles(() => setPicked(new Set()));
  const keep = useKeepFilm();
  const names = new Map(space.channels.map((c) => [c.id, c.name]));
  const byId = new Map(space.videos.map((v) => [v.id, v]));
  const groups = grouped(space.parts, (p) => p.videoId);
  const rows = groups.flatMap((g) => {
    const video = g.key && byId.get(g.key);
    return video ? [{ ...g, video }] : [];
  });
  const apart = groups.find((g) => g.key === null);
  // One that was planned or deleted since is not chosen any more.
  const chosen = rows.filter((r) => picked.has(r.video.id) && !held(r.video));
  const discarded = rows.filter((r) => r.video.status === "rejected");
  const ids = (of: typeof rows) => of.map((r) => r.video.id);
  const total = (of: typeof rows) =>
    size(of.reduce((bytes, r) => bytes + r.bytes, 0));
  const pick = (id: string, on: boolean) => {
    const next = new Set(picked);
    if (on) next.add(id);
    else next.delete(id);
    setPicked(next);
  };
  return (
    <section className="card" aria-label="By video">
      <div className="card-head space-head">
        <h2>By video</h2>
        {discarded.length > 0 && (
          <button
            type="button"
            className="btn sm danger"
            disabled={free.pending}
            onClick={() =>
              free.ask(
                ids(discarded),
                count(discarded.length, "discarded video"),
              )
            }
          >
            Free the discarded ones ({total(discarded)})
          </button>
        )}
      </div>
      {rows.length === 0 && (
        <p className="card-note">No video has files at the moment.</p>
      )}
      <ul className="rows">
        {rows.slice(0, all ? undefined : SHOWN).map((r) => (
          <VideoRow
            key={r.video.id}
            video={r.video}
            parts={r.parts}
            bytes={r.bytes}
            channel={names.get(r.parts[0]!.channelId ?? "") ?? ""}
            chosen={chosen.includes(r)}
            onChoose={(on) => pick(r.video.id, on)}
            keep={keep}
          />
        ))}
      </ul>
      {!all && rows.length > SHOWN && (
        <p className="card-note">
          <button type="button" className="btn sm" onClick={() => setAll(true)}>
            Show all {rows.length} videos
          </button>
        </p>
      )}
      {apart && (
        <p className="card-note">
          {size(apart.bytes)} more belong to no video: the library, logos,
          channel pictures, recordings and tries of a voice. You delete those
          where they are.
        </p>
      )}
      {chosen.length > 0 && (
        <div className="space-chosen">
          <span>
            {count(chosen.length, "video")} chosen, {total(chosen)}
          </span>
          <button
            type="button"
            className="btn danger"
            disabled={free.pending}
            onClick={() =>
              free.ask(
                ids(chosen),
                chosen.length === 1
                  ? `“${chosen[0]!.video.title}”`
                  : `${chosen.length} videos`,
              )
            }
          >
            {chosen.length === 1 ? "Delete its files" : "Delete their files"}
          </button>
        </div>
      )}
    </section>
  );
}

/** What takes the space, and freeing it (V12-94). */
export function StoragePage() {
  const api = useApi();
  const storage = useQuery({ queryKey: ["storage"], queryFn: api.storage });
  const space = storage.data;
  const names = new Map(space?.channels.map((c) => [c.id, c.name]));
  return (
    <section className="settings space">
      <PageHead title="Storage">
        What takes the space, and when it expires. You can delete the files of a
        video and still have its texts, or keep a film for good.
      </PageHead>
      <QueryState
        pending={storage.isPending}
        shape="settings"
        error={storage.error}
        retry={storage.refetch}
      />
      {space && (
        <>
          <Total space={space} />
          <Videos space={space} />
          {space.bytes > 0 && (
            <div className="space-cols">
              <Shares
                title="By channel"
                total={space.bytes}
                rows={grouped(space.parts, (p) => p.channelId).map((g) => ({
                  name:
                    g.key === null
                      ? "Shared by all channels"
                      : (names.get(g.key) ?? "A deleted channel"),
                  bytes: g.bytes,
                }))}
              />
              <Shares
                title="By kind"
                total={space.bytes}
                rows={grouped(space.parts, (p) => p.kind).map((g) => ({
                  name: KINDS[g.key],
                  note: expires(g.parts),
                  bytes: g.bytes,
                }))}
              />
            </div>
          )}
        </>
      )}
    </section>
  );
}
