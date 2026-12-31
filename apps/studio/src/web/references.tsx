import {
  NEVER_COPY,
  STYLE_AREA_LABELS,
  STYLE_LIMITS,
  type Channel,
  type ChannelReferences,
  type Reference,
  type ReferenceCreate,
  type StyleGuide,
  type StyleRun,
} from "@media/schema";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type DragEvent, type ReactNode } from "react";
import { useApi } from "./api.js";
import { Problems } from "./channel-form.js";
import { Icon } from "./icons.js";
import { JobLine, useJobs } from "./jobs.js";
import { whyFailed } from "./labels.js";
import { dayLabel, duration } from "./live.js";
import { QueryState } from "./status.js";
import { useUi } from "./ui.js";

// A STYLE.md from reference videos (PRD FR-CH-5): the upload that the wizard
// and the channel page share, and the References tab with the review.

const [MIN, MAX] = STYLE_LIMITS.references;

/** What is wrong with the chosen files, if anything. */
function refusal(files: readonly File[], count: number): string | undefined {
  if (count + files.length > MAX)
    return `${MAX} videos at most: ${count === 0 ? "choose fewer" : `there is room for ${MAX - count} more`}`;
  const other = files.find((f) => !f.type.startsWith("video/"));
  if (other) return `${other.name} is not a video`;
  const big = files.find((f) => f.size > STYLE_LIMITS.referenceBytes);
  if (big)
    return `${big.name} is too big: ${STYLE_LIMITS.referenceBytes / 1e6} MB at most`;
  return undefined;
}

/** Uploads the chosen files one after the other; `onAdded` gets each one as it is there. */
export function useReferenceUpload(
  count: number,
  onAdded: (reference: ReferenceCreate) => void | Promise<void>,
) {
  const api = useApi();
  const [done, setDone] = useState(0);
  const upload = useMutation({
    mutationFn: async (files: File[]) => {
      const problem = refusal(files, count);
      if (problem) throw new Error(problem);
      setDone(0);
      for (const file of files) {
        const assetId = await api.uploadAsset("reference", file);
        await onAdded({ assetId, name: file.name.trim().slice(0, 120) });
        setDone((n) => n + 1);
      }
    },
  });
  return {
    add: (files: File[]) => files.length > 0 && upload.mutate(files),
    busy: upload.isPending,
    error: upload.error,
    /** `Uploading 2 of 4…` */
    progress: upload.isPending
      ? `Uploading ${Math.min(done + 1, upload.variables.length)} of ${upload.variables.length}…`
      : undefined,
  };
}
export type ReferenceUpload = ReturnType<typeof useReferenceUpload>;

/** Where videos are dropped, or chosen with a click. */
export function ReferenceDrop({ upload }: { upload: ReferenceUpload }) {
  const [over, setOver] = useState(false);
  const drag = (on: boolean) => (e: DragEvent) => {
    e.preventDefault();
    setOver(on);
  };
  return (
    <>
      <label
        className={over ? "dropzone over" : "dropzone"}
        aria-busy={upload.busy}
        onDragOver={drag(true)}
        onDragLeave={drag(false)}
        onDrop={(e) => {
          drag(false)(e);
          if (!upload.busy) upload.add([...e.dataTransfer.files]);
        }}
      >
        <Icon name="upload" size={18} />
        <b>{upload.progress ?? "Drop reference videos, or click to choose"}</b>
        <small>
          MP4 or MOV, {MIN} to {MAX} in all. They stay in your private storage
          and are deleted after 14 days.
        </small>
        <input
          type="file"
          className="sr-only"
          name="references"
          aria-label="Choose reference videos"
          accept="video/*"
          multiple
          disabled={upload.busy}
          onChange={(e) => {
            upload.add([...(e.target.files ?? [])]);
            // The same file can be chosen again after a problem.
            e.target.value = "";
          }}
        />
      </label>
      <Problems error={upload.error} />
    </>
  );
}

/** Whether there are enough of them, in words. */
export function Enough({ count }: { count: number }) {
  if (count >= MIN)
    return (
      <p className="enough">
        <Icon name="check" size={13} />
        Enough to write a STYLE.md
      </p>
    );
  return (
    <p className="hint">
      {count === 0
        ? `At least ${MIN} are needed.`
        : `${MIN - count} more needed.`}
    </p>
  );
}

const ACTIVE = new Set<StyleRun["status"]>([
  "queued",
  "running",
  "paused_usage_limit",
]);

export function ReferencesTab({
  channel,
  onUsed,
}: {
  channel: Channel;
  onUsed: (channel: Channel) => void;
}) {
  const api = useApi();
  const queryClient = useQueryClient();
  const queryKey = ["references", channel.id];
  const known = useQuery({
    queryKey,
    queryFn: () => api.references(channel.id),
    // While a STYLE.md is written, look again every few seconds.
    refetchInterval: ({ state }) =>
      state.data?.run && ACTIVE.has(state.data.run.status) ? 3_000 : false,
  });
  const keep = (now: ChannelReferences) =>
    queryClient.setQueryData(queryKey, now);
  const refresh = () =>
    Promise.all(
      [["references"], ["status"], ["notifications"], ["channels"]].map((key) =>
        queryClient.invalidateQueries({ queryKey: key }),
      ),
    );
  const upload = useReferenceUpload(
    known.data?.references.length ?? 0,
    async (reference) => {
      keep(await api.addReference(channel.id, reference));
    },
  );
  const write = useMutation({
    mutationFn: () => api.writeStyle(channel.id),
    onSettled: refresh,
  });
  if (!known.data)
    return (
      <QueryState
        pending={known.isPending}
        shape="references"
        error={known.error}
        retry={known.refetch}
      />
    );
  const { references, run } = known.data;
  const active = run !== null && ACTIVE.has(run.status);
  const count = references.length;
  return (
    <div className="references">
      {run && active && <Writing run={run} />}
      {run?.status === "failed" && <Failed run={run} />}
      {run?.guide && !run.decision && (
        <Review
          run={run}
          guide={run.guide}
          channel={channel}
          onDone={refresh}
          onUsed={onUsed}
        />
      )}
      <section className="card">
        <div className="card-head">
          <h2>Reference videos</h2>
          <span className="muted">Be inspired, never copy</span>
          <div className="actions">
            <button
              type="button"
              className={
                run?.guide && !run.decision ? "btn sm" : "btn primary sm"
              }
              disabled={
                active ||
                count < MIN ||
                upload.busy ||
                write.isPending ||
                channel.archivedAt !== null
              }
              title={count < MIN ? `Add ${MIN} videos first` : undefined}
              onClick={() => write.mutate()}
            >
              <Icon name="pencil" size={12} />
              {run?.guide ? "Write it again" : "Write a STYLE.md"}
            </button>
          </div>
        </div>
        {count > 0 && (
          <div className="table-room">
            <table className="folds">
              <thead>
                <tr>
                  <th>Reference</th>
                  <th>Length</th>
                  <th>Speech</th>
                  <th title="Cuts, transitions and new screens">Changes</th>
                  <th>First word</th>
                  <th>Loudness</th>
                  <th className="t-bin">
                    <span className="sr-only">Remove</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {references.map((r) => (
                  <ReferenceRow
                    key={r.id}
                    reference={r}
                    number={(run?.referenceIds.indexOf(r.id) ?? -1) + 1}
                    busy={active && run.referenceIds.includes(r.id)}
                    onRemoved={refresh}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
        {!active && (
          <div className="card-body">
            <Problems error={write.error} />
            {count < MAX && <ReferenceDrop upload={upload} />}
            {count === 0 ? (
              <p className="hint">
                Short videos whose style you like, of 5 minutes at most. The
                worker measures their cuts, speech and sound and looks at a
                frame every 0.5 s. Then an agent writes 15 to 25 rules with
                numbers, and what never to do. You review them before the
                channel uses them.
              </p>
            ) : (
              <Enough count={count} />
            )}
          </div>
        )}
      </section>
      {run?.guide && run.decision === "used" && <Lessons guide={run.guide} />}
    </div>
  );
}

function Writing({ run }: { run: StyleRun }) {
  const [job] = useJobs((j) => j.styleRunId === run.id);
  return (
    <section className="card" aria-busy="true">
      <div className="card-head">
        <h2>A STYLE.md is being written</h2>
        <span className="muted">
          From {run.referenceIds.length} videos, which takes several minutes.
          You can leave this page.
        </span>
      </div>
      <div className="card-body">
        {job ? <JobLine job={job} /> : <p>Asking the worker…</p>}
      </div>
    </section>
  );
}

function Failed({ run }: { run: StyleRun }) {
  const { reason = "error", detail = "", cause } = run.failure ?? {};
  if (reason === "cancelled")
    return <p className="hint">You stopped the last STYLE.md.</p>;
  return (
    <p role="alert" className="error">
      The last STYLE.md was not written: {whyFailed(reason, cause)}. {detail}
    </p>
  );
}

const NONE = "–";
function ReferenceRow({
  reference: r,
  number,
  busy,
  onRemoved,
}: {
  reference: Reference;
  /** Its place in the latest run, whose rules call it `ref-2`; 0 when it has none. */
  number: number;
  /** A STYLE.md is being written from it. */
  busy: boolean;
  onRemoved: () => Promise<unknown>;
}) {
  const api = useApi();
  const { confirm, toast } = useUi();
  const remove = useMutation({
    mutationFn: () => api.deleteReference(r.id),
    onSuccess: onRemoved,
    onError: (error) =>
      toast({
        kind: "error",
        text: "The video was not removed",
        detail: error.message,
      }),
  });
  const ask = async () => {
    const yes = await confirm({
      title: `Remove ${r.name}?`,
      body: "The video is deleted from your private storage for good. A STYLE.md made from it stays.",
      confirm: "Remove the video",
      danger: true,
    });
    if (yes) remove.mutate();
  };
  const m = r.measures;
  return (
    <tr>
      <td>
        <span className="reference-name">
          <Icon name="film" size={14} />
          <span>
            <b title={r.name}>{r.name}</b>
            <small>
              {number > 0 && `ref-${number} · `}
              Kept until {dayLabel(r.expiresAt)}
            </small>
          </span>
        </span>
      </td>
      <td className="mono" data-label="Length">
        {m ? duration(m.durationS * 1000) : NONE}
      </td>
      <td className="mono" data-label="Speech">
        {m && m.wordsPerMinute > 0 ? `${m.wordsPerMinute} wpm` : NONE}
      </td>
      <td className="mono" data-label="Changes">
        {m ? `${Math.round(m.changesPerMinute)}/min` : NONE}
      </td>
      <td className="mono" data-label="First word">
        {m && m.firstWordS !== null ? `${m.firstWordS.toFixed(1)} s` : NONE}
      </td>
      <td className="mono" data-label="Loudness">
        {m && m.integratedLufs !== null
          ? `${Math.round(m.integratedLufs)} LUFS`
          : NONE}
      </td>
      <td>
        <button
          type="button"
          className="btn ghost sm icon-only"
          aria-label={`Remove ${r.name}`}
          title={busy ? "A STYLE.md is being written from it" : "Remove"}
          disabled={busy || remove.isPending}
          onClick={() => void ask()}
        >
          <Icon name="trash" size={13} />
        </button>
      </td>
    </tr>
  );
}

/** The guide the agent wrote: the channel uses it once the owner says so. */
function Review({
  run,
  guide,
  channel,
  onDone,
  onUsed,
}: {
  run: StyleRun;
  guide: StyleGuide;
  channel: Channel;
  onDone: () => Promise<unknown>;
  onUsed: (channel: Channel) => void;
}) {
  const api = useApi();
  const { confirm } = useUi();
  const replaces = channel.styleMd.trim() !== "";
  const use = useMutation({
    mutationFn: () => api.useStyle(run.id),
    onSuccess: onUsed,
    onSettled: onDone,
  });
  const discard = useMutation({
    mutationFn: () => api.dismissStyle(run.id),
    onSettled: onDone,
  });
  const askToUse = async () => {
    const yes =
      !replaces ||
      (await confirm({
        title: `Replace the STYLE.md of ${channel.name}?`,
        body: "The rules it has now are lost. To keep them, copy them from the STYLE.md tab first.",
        confirm: "Replace it",
        danger: true,
      }));
    if (yes) use.mutate();
  };
  const busy = use.isPending || discard.isPending;
  return (
    <>
      <section className="card style-review" aria-label="The new STYLE.md">
        <div className="card-head">
          <h2>The new STYLE.md waits for your review</h2>
          <div className="actions">
            <button
              type="button"
              className="btn sm"
              disabled={busy}
              onClick={() => discard.mutate()}
            >
              Discard
            </button>
            <button
              type="button"
              className="btn primary sm"
              disabled={busy}
              onClick={() => void askToUse()}
            >
              <Icon name="check" size={12} />
              Use it
            </button>
          </div>
        </div>
        <div className="card-body">
          <Problems error={use.error ?? discard.error} />
          <p className="hint">
            {guide.rules.length} rules from {run.referenceIds.length} videos.
            {replaces
              ? " The channel keeps the rules it has until you use these."
              : " The channel has no rules until you use these."}{" "}
            You can edit them afterwards in the STYLE.md tab.
          </p>
          <ol className="style-rules">
            {guide.rules.map((r, i) => (
              <li key={i}>
                <span>
                  <b>{STYLE_AREA_LABELS[r.area]}:</b> {r.rule}
                </span>
                <small>{r.evidence}</small>
              </li>
            ))}
          </ol>
          {guide.structure && (
            <>
              <h3>Order of the parts</h3>
              <ol className="style-rules">
                {guide.structure.map((part, i) => (
                  <li key={i}>{part}</li>
                ))}
              </ol>
            </>
          )}
        </div>
      </section>
      <Lessons guide={guide} />
    </>
  );
}

function Lessons({ guide }: { guide: StyleGuide }) {
  return (
    <div className="channel-cols even">
      <Lesson title="How the references differ" lines={guide.differences}>
        <Icon name="info" size={13} />
      </Lesson>
      <Lesson title="Never do" lines={[NEVER_COPY, ...guide.neverDo]}>
        <Icon name="x" size={13} />
      </Lesson>
    </div>
  );
}

function Lesson({
  title,
  lines,
  children,
}: {
  title: string;
  lines: readonly string[];
  children: ReactNode;
}) {
  return (
    <section className="card">
      <div className="card-head">
        <h2>{title}</h2>
      </div>
      <ul className="lessons">
        {lines.map((line, i) => (
          <li key={i}>
            {children}
            <span>{line}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
