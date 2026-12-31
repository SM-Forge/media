import {
  hasAgent,
  hasJob,
  latestSteps,
  PublishPackOutput,
  readsComments,
  STEP_LABELS,
  stepsBefore,
  type Step,
  type StepKind,
  type VideoDetail,
} from "@media/schema";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  useId,
  useLayoutEffect,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useApi } from "./api.js";
import { useWhoPosts, whoPosts } from "./channel-accounts.js";
import { Problems } from "./channel-form.js";
import { openComments, openCount } from "./comments.js";
import { rejectedAt } from "./details.js";
import {
  CHANGE_LABELS,
  failedNote,
  nameOf,
  said,
  useGate,
  useRetry,
} from "./gate.js";
import { Icon, type IconName } from "./icons.js";
import { ASKS, urgent } from "./inbox.js";
import { workersState } from "./jobs.js";
import { STEP_ICONS, STEP_STATE_LABELS, stepState } from "./labels.js";
import { REFRESH_MS, useNow, useStatus } from "./live.js";
import { HourDialog, useStartActions } from "./make-tonight.js";
import { Sheet } from "./sheet.js";
import { startsShort, startsWhen } from "./start-hour.js";
import { useVideoFiles } from "./storage-parts.js";
import { stepsOf } from "./thumbnail-video.js";
import { useUi } from "./ui.js";
import { needsYou } from "./video-filter.js";
import { Poster } from "./video-parts.js";

// The page of a video on a phone (PRD FR-UI-12): the steps as a row of icons
// at the top, the step, and one bar with Approve that never leaves the screen.
// Everything else is in a sheet. The step's own views are step-views.tsx,
// phone-film.tsx and phone-voice.tsx; how it looks, phone/video.css.

type Versions = ReadonlyMap<StepKind, readonly Step[]>;

/* ── The top ── */

/** The step and its status under the title, the way to the details, and the row of steps. */
export function PhoneSteps({
  video,
  kind,
  step,
  versions,
  onDetails,
}: {
  video: VideoDetail;
  kind: StepKind;
  /** The version on screen. */
  step: Step | undefined;
  versions: Versions;
  onDetails: () => void;
}) {
  // The frame's own bar has the title: what belongs to the step goes in it.
  const [top, setTop] = useState<Element | null>(null);
  useLayoutEffect(() => setTop(document.querySelector(".phone-top")), []);
  const latest = versions.get(kind)?.[0];
  const rejected = step !== undefined && rejectedAt(video, step);
  const tone = rejected ? "rejected" : (step?.status ?? "none");
  return (
    <>
      <h1 className="sr-only">{video.title}</h1>
      {top &&
        createPortal(
          <>
            <span className="phone-step">
              {STEP_LABELS[kind]}
              {step && step !== latest && ` v${step.version}`}{" "}
              <span className={`status status-${tone}`}>
                {rejected
                  ? "Rejected"
                  : step
                    ? STEP_STATE_LABELS[step.status]
                    : "Not started"}
              </span>
            </span>
            <button
              type="button"
              className="btn ghost icon-only phone-details"
              aria-label="Details"
              onClick={onDetails}
            >
              <Icon name="info" size={22} />
            </button>
            <nav className="phone-steps" aria-label="Steps">
              {stepsOf(video).map((k) => {
                const its = versions.get(k)?.[0];
                const status = its && stepState(video, its);
                const says = status ? STEP_STATE_LABELS[status] : "Not started";
                return (
                  <Link
                    key={k}
                    to="/videos/$videoId"
                    params={{ videoId: video.id }}
                    search={{ step: k }}
                    className={`step-${status ?? "none"}`}
                    aria-label={`${STEP_LABELS[k]}: ${says}`}
                    aria-current={k === kind ? "step" : undefined}
                  >
                    <span className="node">
                      <Icon name={STEP_ICONS[k]} size={16} />
                      {status === "approved" && (
                        <i className="tick">
                          <Icon name="check" size={9} />
                        </i>
                      )}
                    </span>
                  </Link>
                );
              })}
            </nav>
          </>,
          top,
        )}
    </>
  );
}

/* ── The bar ── */

/** What to do in one line, "Change…" when there is more, and the one large button. */
export function PhoneGate({
  icon,
  note,
  error = null,
  onChange,
  children,
}: {
  icon: IconName;
  note: string;
  error?: Error | null;
  onChange?: (() => void) | undefined;
  children?: ReactNode;
}) {
  return (
    <div className="phone-gate">
      {error ? (
        <Problems error={error} />
      ) : (
        <p>
          <Icon name={icon} size={16} />
          <span>{note}</span>
        </p>
      )}
      <div>
        {onChange && (
          <button type="button" className="btn change" onClick={onChange}>
            Change…
          </button>
        )}
        {children}
      </div>
    </div>
  );
}

/** What waits for the owner after this step: the video's own other step first, then the Inbox's order. */
function useNext(video: VideoDetail, kind: StepKind) {
  const api = useApi();
  const videos = useQuery({
    queryKey: ["videos", "all"],
    queryFn: () => api.videos(),
    refetchInterval: REFRESH_MS,
  });
  const latest = latestSteps(video.steps);
  const at = (k: StepKind) => latest.find((s) => s.kind === k)?.status;
  const own =
    video.status === "in_progress"
      ? latest.find(
          (s) =>
            s.kind !== kind &&
            s.status === "waiting_owner" &&
            stepsBefore(s.kind).every((k) => at(k) === "approved"),
        )
      : undefined;
  if (own) return { pending: false, kind: own.kind, other: null };
  const [other] = (videos.data ?? [])
    .flatMap((v) =>
      v.id !== video.id && needsYou(v) && v.step?.status === "waiting_owner"
        ? [{ ...v, step: v.step }]
        : [],
    )
    .sort(urgent);
  return {
    pending: videos.isPending,
    kind: other?.step.kind ?? null,
    other: other ?? null,
  };
}

/** Where nothing is to do here: one tap to what does wait. */
function Elsewhere({ video, kind }: { video: VideoDetail; kind: StepKind }) {
  const next = useNext(video, kind);
  // Not one address first and another under the finger a moment later.
  if (next.pending) return null;
  if (!next.kind)
    return (
      <Link className="btn" to="/inbox" search={{}}>
        Back to the Inbox
      </Link>
    );
  const [ask] = ASKS[next.kind];
  return (
    <Link
      className="btn"
      to="/videos/$videoId"
      params={{ videoId: next.other?.id ?? video.id }}
      search={{ step: next.kind }}
    >
      {next.other
        ? // Under "You rejected this video", only "Next" would be a step of it.
          `Next video: ${ask.charAt(0).toLowerCase()}${ask.slice(1)}`
        : `Go to the ${nameOf(next.kind)}`}
    </Link>
  );
}

/** The pack of a video that is done: who posts it, and the way to its hour. */
function PhoneDone({
  video,
  step,
}: {
  video: VideoDetail;
  step: Step | undefined;
}) {
  const who = useWhoPosts(
    video,
    PublishPackOutput.safeParse(step?.output).data,
  );
  return (
    <PhoneGate
      icon="check"
      note={`This video is done.${who ? ` ${whoPosts(who)}.` : ""}`}
    >
      <Link className="btn primary" to="/calendar" search={{ video: video.id }}>
        Plan it in the calendar
      </Link>
    </PhoneGate>
  );
}

/** A step that is not there yet, or that runs: what happens, and where to go meanwhile. */
export function PhoneIdle({
  video,
  kind,
  step,
  auto,
}: {
  video: VideoDetail;
  kind: StepKind;
  step?: Step;
  auto: boolean;
}) {
  const workers = workersState(useStatus().data);
  const elsewhere = <Elsewhere video={video} kind={kind} />;
  const gone = useVideoFiles(video)?.gone;
  if (video.status === "rejected")
    return (
      <PhoneGate
        icon="x"
        note={
          step?.comment && rejectedAt(video, step)
            ? `You rejected this video: ${step.comment}`
            : "You rejected this video. Nothing more runs for it."
        }
      >
        {elsewhere}
      </PhoneGate>
    );
  if (video.status === "done" && kind === "publish_pack" && gone)
    return (
      <PhoneGate icon="check" note="This video is done. Its files are deleted.">
        {null}
      </PhoneGate>
    );
  if (video.status === "done")
    return kind === "publish_pack" ? (
      <PhoneDone video={video} step={step} />
    ) : (
      <PhoneGate icon="check" note="This video is done.">
        <Link
          className="btn"
          to="/videos/$videoId"
          params={{ videoId: video.id }}
          search={{ step: "publish_pack" }}
        >
          Go to the publish pack
        </Link>
      </PhoneGate>
    );
  if (step?.status === "approved")
    return (
      <PhoneGate icon="check" note="Approved when you created the video.">
        {elsewhere}
      </PhoneGate>
    );
  const later = auto
    ? "Nothing to do. It passes on its own."
    : "Nothing to do now. You get a message when it waits.";
  let note = "Nothing to do here yet.";
  if (step?.status === "paused_usage_limit")
    note = "Nothing to do now. It goes on by itself after the limit.";
  else if (step?.status === "running" || step?.status === "pending")
    note =
      workers === "offline" || workers === "none"
        ? "Connect the worker: then it goes on by itself."
        : later;
  return (
    <PhoneGate icon="clock" note={note}>
      {elsewhere}
    </PhoneGate>
  );
}

/** A step that can be changed later: approved, with nothing new to approve. */
export function PhoneApproved({
  video,
  kind,
  onChange,
}: {
  video: VideoDetail;
  kind: StepKind;
  onChange: () => void;
}) {
  return (
    <PhoneGate
      icon="check"
      note="Approved. If you change it, later steps run again."
      onChange={onChange}
    >
      <Elsewhere video={video} kind={kind} />
    </PhoneGate>
  );
}

export function PhoneFailed({
  video,
  step,
  onChange,
}: {
  video: VideoDetail;
  step: Step;
  onChange: () => void;
}) {
  const retry = useRetry(video, step);
  return (
    <PhoneGate
      icon="alert"
      error={retry.error}
      note={failedNote(step)}
      onChange={onChange}
    >
      <button
        type="button"
        // Where trying again does not help, it is not the one to tap.
        className={step.failure?.cause ? "btn" : "btn primary"}
        disabled={retry.isPending}
        onClick={() => retry.mutate()}
      >
        <Icon name="refresh" size={17} />
        Retry
      </button>
    </PhoneGate>
  );
}

/** FR-PL-12: the bar of a video that waits for its hour. */
export function PhoneStart({ video }: { video: VideoDetail }) {
  const [open, setOpen] = useState<"change" | "hour" | null>(null);
  const { pending, now, discard } = useStartActions(video);
  const at = new Date(video.startAt!);
  const today = new Date(useNow());
  return (
    <>
      <PhoneGate
        icon="clock"
        note={`It starts ${startsWhen(at, today)}. It is made without stops.`}
        onChange={() => setOpen("change")}
      >
        <button
          type="button"
          className="btn primary"
          disabled={pending}
          onClick={now}
        >
          Start now
        </button>
      </PhoneGate>
      {open === "change" && (
        <Sheet title="Change…" onClose={() => setOpen(null)}>
          <ul className="phone-rows">
            <Row
              icon="clock"
              title="Change the hour"
              note={startsShort(at, today)}
              onClick={() => setOpen("hour")}
            />
          </ul>
          <ul className="phone-rows">
            <Row
              danger
              icon="trash"
              title="Discard this video"
              note="It asks you once more."
              onClick={() => {
                setOpen(null);
                void discard();
              }}
            />
          </ul>
        </Sheet>
      )}
      {open === "hour" && (
        <HourDialog video={video} onClose={() => setOpen(null)} />
      )}
    </>
  );
}

/* ── The sheets ── */

export function Row({
  icon,
  title,
  note,
  danger = false,
  onClick,
}: {
  icon: IconName;
  title: string;
  note: string;
  danger?: boolean;
  onClick: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        className={danger ? "danger" : undefined}
        onClick={onClick}
      >
        <span className="job-icon">
          <Icon name={icon} size={18} />
        </span>
        <span>
          <b>{title}</b>
          <small>{note}</small>
        </span>
        <Icon name="chevron" size={16} />
      </button>
    </li>
  );
}

const AGAIN_NOTES: Partial<Record<StepKind, string>> = {
  voice: "The same voice, or another one",
  preview: "Say what should change in the sounds",
  final: "From the same approved steps",
};
const EDIT_NOTES: Partial<Record<StepKind, string>> = {
  research: "The angle and the facts",
  script: "Each line of the script",
};

/** The earlier steps that can be made again, the closest first. */
export const earlier = (video: VideoDetail, kind: StepKind) =>
  latestSteps(video.steps)
    .filter(
      (s) =>
        stepsBefore(kind).includes(s.kind) &&
        hasJob(s.kind) &&
        s.status === "approved",
    )
    .reverse();

/** Everything but Approve; Reject stands apart, and asks once more. */
export function ChangeSheet({
  video,
  step,
  editable,
  onAgain,
  onEdit,
  onBack,
  onVoice,
  onReject,
  onClose,
}: {
  video: VideoDetail;
  step: Step;
  editable: boolean;
  /** Left out for a step that failed: Retry is in the bar. */
  onAgain: (() => void) | undefined;
  onEdit: () => void;
  onBack: () => void;
  /** For a voice that failed: another one may work. */
  onVoice: (() => void) | undefined;
  /** Left out once the step is approved. */
  onReject: (() => void) | undefined;
  onClose: () => void;
}) {
  const { kind } = step;
  const note = EDIT_NOTES[kind];
  return (
    <Sheet title="Change…" onClose={onClose}>
      <ul className="phone-rows">
        {onAgain && (
          <Row
            icon="refresh"
            title={CHANGE_LABELS[kind] ?? "Make it again"}
            note={
              AGAIN_NOTES[kind] ?? "Say what should change; the agent reads it"
            }
            onClick={onAgain}
          />
        )}
        {/* What has no form is raw data: not on a phone. */}
        {editable && note && (
          <Row
            icon="pencil"
            title="Edit it yourself"
            note={note}
            onClick={onEdit}
          />
        )}
        {onVoice && (
          <Row
            icon="mic"
            title="Change the voice"
            note="Another one speaks"
            onClick={onVoice}
          />
        )}
        {earlier(video, kind).length > 0 && (
          <Row
            icon="rewind"
            title="Go back to an earlier step"
            note="Then the later steps that use it run again"
            onClick={onBack}
          />
        )}
      </ul>
      {onReject && (
        <ul className="phone-rows">
          <Row
            danger
            icon="x"
            title={
              step.status === "failed"
                ? "Discard this video"
                : "Reject this video"
            }
            note="It stops for good. It asks you once more."
            onClick={onReject}
          />
        </ul>
      )}
    </Sheet>
  );
}

/** Which earlier step to change, then what should change in it. */
export function BackSheet({
  video,
  kind,
  onVoice,
  onDone,
  onClose,
}: {
  video: VideoDetail;
  kind: StepKind;
  onVoice: (() => void) | undefined;
  onDone: () => void;
  onClose: () => void;
}) {
  const [step, setStep] = useState<Step | null>(null);
  if (step)
    return (
      <AgainSheet video={video} step={step} onDone={onDone} onClose={onClose} />
    );
  return (
    <Sheet title="Go back to an earlier step" onClose={onClose}>
      <p className="muted">
        Choose what to change. The later steps that use it run again.
      </p>
      <ul className="phone-rows">
        {earlier(video, kind)
          // Nobody can speak it again before the channel is loaded.
          .filter((s) => s.kind !== "voice" || onVoice)
          .map((s) => (
            <Row
              key={s.id}
              icon={STEP_ICONS[s.kind]}
              title={STEP_LABELS[s.kind]}
              note={`${STEP_STATE_LABELS[s.status]} · v${s.version}`}
              onClick={() => (s.kind === "voice" ? onVoice?.() : setStep(s))}
            />
          ))}
      </ul>
    </Sheet>
  );
}

/** Makes a step again: with what the owner writes, or, without an agent to read it, once they say so. */
export function AgainSheet({
  video,
  step,
  onDone,
  onClose,
}: {
  video: VideoDetail;
  step: Step;
  onDone: () => void;
  onClose: () => void;
}) {
  const { kind, version } = step;
  const form = useId();
  const { toast } = useUi();
  const [comment, setComment] = useState("");
  const act = useGate(video, step, (action) => {
    toast({ text: said(step, action) });
    onDone();
  });
  const send = () => {
    if (!act.isPending) act.mutate({ action: "regenerate", comment });
  };
  const comments = readsComments(kind) ? openComments(video).length : 0;
  const reads = hasAgent(kind);
  const again = step.status === "approved" && (
    <p className="muted">
      Once you approve it, the later steps that use what changed run again.
    </p>
  );
  return (
    <Sheet
      title={
        CHANGE_LABELS[kind]
          ? `${CHANGE_LABELS[kind]}?`
          : `Change the ${nameOf(kind)}`
      }
      light={false}
      onClose={onClose}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            form={form}
            className="btn primary"
            disabled={act.isPending}
          >
            {reads ? "Send" : "Yes, make it again"}
          </button>
        </>
      }
    >
      <form
        id={form}
        className="phone-again"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
        onKeyDown={(e: KeyboardEvent) => {
          if (e.key !== "Enter" || !(e.metaKey || e.ctrlKey)) return;
          e.preventDefault();
          send();
        }}
      >
        {reads ? (
          <label className="field prose">
            <span>
              What should change in {kind === "preview" ? "the sounds of " : ""}
              v{version + 1}? The agent reads this.
            </span>
            <textarea
              name="comment"
              rows={4}
              value={comment}
              onChange={(e) => setComment(e.target.value)}
            />
          </label>
        ) : (
          <p>
            v{version + 1} is made from the same approved steps, with the
            channel&apos;s settings as they are now.
          </p>
        )}
        {comments > 0 && (
          <p className="muted">
            It also gets your {openCount(comments)}, each with its time, so you
            can leave this empty.
          </p>
        )}
        {again}
        <Problems error={act.error} />
      </form>
    </Sheet>
  );
}

/** What was approved, what happens now, and the next thing that waits. */
export function AfterSheet({
  video,
  kind,
  title,
  onClose,
}: {
  video: VideoDetail;
  kind: StepKind;
  title: string;
  onClose: () => void;
}) {
  const api = useApi();
  const next = useNext(video, kind);
  const channels = useQuery({
    queryKey: ["channels", "all"],
    queryFn: () => api.channels({ archived: true }),
  });
  const channelId = next.other?.channelId ?? video.channelId;
  const busy = latestSteps(video.steps)
    .filter((s) =>
      ["pending", "running", "paused_usage_limit"].includes(s.status),
    )
    .map((s) => nameOf(s.kind));
  const done = video.status === "done";
  let now =
    kind === "thumbnail"
      ? "The post texts are written once the film is approved too."
      : "The preview starts when both are approved.";
  if (done) now = "This video is done. Its film and its texts are ready.";
  else if (busy.length > 0)
    now = `Now: the ${busy.join(" and the ")} ${busy.length > 1 ? "are" : "is"} being made. You get a message when something waits for you.`;
  else if (next.kind && !next.other)
    now = `The ${nameOf(next.kind)} of this video waits for you too.`;
  const poster = next.other ?? {
    title: video.title,
    coverAssetId: null,
    durationMs: null,
  };
  const to = next.kind && {
    to: "/videos/$videoId" as const,
    params: { videoId: next.other?.id ?? video.id },
    search: { step: next.kind },
    // The same video keeps its page, so the sheet closes itself.
    onClick: onClose,
  };
  return (
    <Sheet
      className="after"
      title={
        <>
          <span className="after-mark">
            <Icon name="check" size={16} />
          </span>
          {title}
        </>
      }
      onClose={onClose}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Stay here
          </button>
          {to ? (
            <Link className="btn primary" {...to}>
              {ASKS[next.kind!][0]}
            </Link>
          ) : (
            !next.pending && (
              <Link className="btn primary" to="/inbox" search={{}}>
                Back to the Inbox
              </Link>
            )
          )}
        </>
      }
    >
      <p>{now}</p>
      {done && (
        <Link className="btn" to="/calendar" search={{ video: video.id }}>
          <Icon name="calendar" size={17} />
          Plan it in the calendar
        </Link>
      )}
      {to ? (
        <>
          <h3>Next, waiting for you</h3>
          <Link className="phone-next" {...to}>
            <Poster
              video={poster}
              palette={channels.data?.find((c) => c.id === channelId)?.palette}
            />
            <span>
              <b>{next.other?.title ?? video.title}</b>
              <small>
                {STEP_LABELS[next.kind!]}
                {!next.other && " · same video"}
              </small>
            </span>
          </Link>
        </>
      ) : (
        !next.pending && <p className="muted">Nothing else needs you.</p>
      )}
    </Sheet>
  );
}
