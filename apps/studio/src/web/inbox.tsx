import { useHostWords } from "./host.js";
import type {
  ActiveJob,
  ChannelSummary,
  EventType,
  StepKind,
  StudioEvent,
  VideoSummary,
  WorkerStatus,
} from "@media/schema";
import { STEP_KINDS, STEP_LABELS, waitsForItsHour } from "@media/schema";
import { useQueries, useQuery } from "@tanstack/react-query";
import { getRouteApi, Link, useNavigate } from "@tanstack/react-router";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useApi } from "./api.js";
import { EventLink, sentence } from "./events.js";
import { Icon } from "./icons.js";
import { jobName, jobWords, RetryStep, StopJob, workersState } from "./jobs.js";
import {
  age,
  duration,
  moment,
  REFRESH_MS,
  shortMoment,
  useNow,
  useStatus,
} from "./live.js";
import { explain, JobFace } from "./making.js";
import { ChangeStart } from "./make-tonight.js";
import { useCount, WaitsForTopic } from "./autopilot-topics.js";
import { MakingScene } from "./making-scenes.js";
import { NightCard } from "./night-card.js";
import { askedByCard, isNews, looked } from "./night.js";
import { useWaitingForYes, WaitsForYou } from "./one-yes.js";
import { usePhone } from "./phone.js";
import { useShell } from "./shell.js";
import { QueryState } from "./status.js";
import { EmptyState, Segmented, usePageHead } from "./ui.js";
import { bothWait, needsYou, type Show } from "./video-filter.js";
import { ChannelTag, Poster, videoState } from "./video-parts.js";

const route = getRouteApi("/inbox");

/** How much the page lists; the rest is one click away. */
const FINISHED = 5;
const LATEST = 5;
const QUEUED = 3;
/** On a phone what follows must stay in reach: the rest is behind "Show all". */
const ON_A_PHONE = 5;
/** A short list can be shown as buttons if there is room. */
const SIDE_BY_SIDE = 4;

/** What a step asks of the owner: the button, the row's word, what is there and what to do. */
export const ASKS: Record<
  StepKind,
  [button: string, word: string, there: string, todo: string]
> = {
  topic: ["Read the topic", "Read", "The topic is set.", "Approve it."],
  research: [
    "Check the facts",
    "Check",
    "The research is done.",
    "Check its facts, then approve it.",
  ],
  script: [
    "Read the script",
    "Read",
    "The script is written.",
    "Choose its hook, then approve it.",
  ],
  storyboard: [
    "See the scenes",
    "See",
    "The scenes are arranged.",
    "Go through them, then approve them.",
  ],
  voice: [
    "Listen to the voice",
    "Listen",
    "The voice is recorded.",
    "Listen to it, then approve it.",
  ],
  preview: [
    "Watch the preview",
    "Watch",
    "The preview is ready.",
    "Watch it, then approve it or leave comments.",
  ],
  thumbnail: [
    "Choose a thumbnail",
    "Choose",
    "The thumbnails are ready.",
    "Choose one, then approve it.",
  ],
  final: [
    "Watch the video",
    "Watch",
    "The video is rendered.",
    "Watch it once, then approve it.",
  ],
  publish_pack: [
    "Check the posts",
    "Check",
    "The posts and the cover are ready.",
    "Read them, then approve them.",
  ],
};

type AtStep = VideoSummary & { step: NonNullable<VideoSummary["step"]> };
const stopped = (v: AtStep) => v.step.failure === "cancelled";
const failed = (v: AtStep) => v.step.status === "failed" && !stopped(v);
const place = (kind: StepKind) => STEP_KINDS.indexOf(kind);

/** Closest to done first, then who waits longest; what the owner stopped comes last. */
export const urgent = (a: AtStep, b: AtStep) =>
  Number(stopped(a)) - Number(stopped(b)) ||
  place(b.step.kind) - place(a.step.kind) ||
  Date.parse(a.step.since) - Date.parse(b.step.since);

/** What happened to the step, in one sentence. */
function news(video: AtStep): string {
  const { step } = video;
  if (bothWait(video)) return "The scenes and the voice are ready.";
  const name = STEP_LABELS[step.kind].toLowerCase();
  if (step.status !== "failed") return ASKS[step.kind][2];
  return step.failure === "cancelled"
    ? `You stopped the ${name}.`
    : `The ${name} did not work.`;
}
const withoutStop = (s: string) => s.replace(/\.$/, "");

/** How long it waits, kept right while the page is open. */
function Waits({ since, prefix = "" }: { since: string; prefix?: string }) {
  const now = useNow();
  return (
    <time dateTime={since} title={moment(since)}>
      {prefix}
      {age(since, now)}
    </time>
  );
}

/** The one to open now: what it needs, and one button. */
function Next({
  video,
  channel,
}: {
  video: AtStep;
  channel: ChannelSummary | undefined;
}) {
  const { step } = video;
  const over = step.status === "failed";
  const both = bothWait(video);
  const [button, , , todo] = ASKS[step.kind];
  return (
    <article className={failed(video) ? "next failed" : "next"}>
      <Poster video={video} palette={channel?.palette} large />
      <div>
        <div className="next-top">
          <ChannelTag channel={channel} />
          <Waits since={step.since} prefix="waiting " />
        </div>
        <h2>{video.title}</h2>
        <p>
          <b>{news(video)}</b>
          {step.failure
            ? explain(step.failure, step.cause)
            : over
              ? "Try it again."
              : both
                ? "Check both, in any order. The preview starts when both are approved."
                : todo}
        </p>
        <div className="actions">
          {over && (
            <RetryStep
              step={step}
              title={video.title}
              className={step.cause ? "btn" : "btn primary"}
            />
          )}
          {both ? (
            (["storyboard", "voice"] as const).map((kind) => (
              <Link
                key={kind}
                className={kind === "storyboard" ? "btn primary" : "btn"}
                to="/videos/$videoId"
                params={{ videoId: video.id }}
                search={{ step: kind }}
              >
                {ASKS[kind][0]}
              </Link>
            ))
          ) : (
            <Link
              className={over && !step.cause ? "btn" : "btn primary"}
              to="/videos/$videoId"
              params={{ videoId: video.id }}
            >
              {!over
                ? button
                : stopped(video)
                  ? "Open the video"
                  : "See what happened"}
            </Link>
          )}
        </div>
      </div>
    </article>
  );
}

/** The others: one line each, the whole line opens the video. */
function WaitingRow({
  video,
  channel,
}: {
  video: AtStep;
  channel: ChannelSummary | undefined;
}) {
  const { step } = video;
  return (
    <li className="row opens">
      <Poster video={video} palette={channel?.palette} />
      <span className="row-text">
        <b>
          <Link
            to="/videos/$videoId"
            params={{ videoId: video.id }}
            title={video.title}
          >
            {video.title}
          </Link>
        </b>
        <small>
          {channel && `${channel.name} · `}
          <span className={failed(video) ? "failed" : undefined}>
            {withoutStop(news(video))}
          </span>
        </small>
      </span>
      <Waits since={step.since} />
      {step.status === "failed" ? (
        <RetryStep step={step} title={video.title} className="btn sm" />
      ) : (
        <span className="row-do">{ASKS[step.kind][1]}</span>
      )}
      <Icon name="chevron" size={13} />
    </li>
  );
}

/** A STYLE.md written from the references of a channel (#160). */
function StyleNext({ channel }: { channel: ChannelSummary }) {
  return (
    <article className="next">
      <span className="next-icon">
        <Icon name="pencil" size={26} />
      </span>
      <div>
        <div className="next-top">
          <ChannelTag channel={channel} />
        </div>
        <h2>The style of {channel.name}</h2>
        <p>
          <b>A STYLE.md from its references is ready.</b>
          Read it, then use it or discard it.
        </p>
        <div className="actions">
          <Link
            className="btn primary"
            to="/channels/$channelId"
            params={{ channelId: channel.id }}
            search={{ tab: "references" }}
          >
            Read the style
          </Link>
        </div>
      </div>
    </article>
  );
}
function StyleRow({ channel }: { channel: ChannelSummary }) {
  return (
    <li className="row opens">
      <span className="row-icon">
        <Icon name="pencil" size={16} />
      </span>
      <span className="row-text">
        <b>
          <Link
            to="/channels/$channelId"
            params={{ channelId: channel.id }}
            search={{ tab: "references" }}
            title={channel.name}
          >
            The style of {channel.name}
          </Link>
        </b>
        <small>A STYLE.md from its references is ready</small>
      </span>
      <span className="row-do">Read</span>
      <Icon name="chevron" size={13} />
    </li>
  );
}

function JobTitle({ job }: { job: ActiveJob }) {
  if (job.videoId)
    return (
      <Link
        to="/videos/$videoId"
        params={{ videoId: job.videoId }}
        title={job.videoTitle ?? undefined}
      >
        {job.videoTitle}
      </Link>
    );
  if (job.styleRunId)
    return (
      <Link
        to="/channels/$channelId"
        params={{ channelId: job.channelId! }}
        search={{ tab: "references" }}
        title={job.channelName ?? undefined}
      >
        STYLE.md for {job.channelName}
      </Link>
    );
  if (job.channelId)
    return (
      <Link
        to="/topics"
        search={{ channel: job.channelId }}
        title={job.channelName ?? undefined}
      >
        Topics for {job.channelName}
      </Link>
    );
  return <Link to="/voices">Voices</Link>;
}

/** What makes a video now, how far the video is, and how to stop it. */
function JobRow({
  job,
  channel,
  workers,
}: {
  job: ActiveJob;
  channel: ChannelSummary | undefined;
  workers: ReturnType<typeof workersState>;
}) {
  const now = useNow();
  const phone = usePhone();
  const paused = job.state === "paused";
  const at = STEP_KINDS.indexOf(job.kind as StepKind) + 1;
  const where = `${jobName(job)}: step ${at} of ${STEP_KINDS.length}`;
  return (
    <li className="row opens">
      <JobFace job={job} channel={channel} />
      <span className="row-text">
        <b>
          <JobTitle job={job} />
        </b>
        <small className={paused ? "paused" : undefined}>
          {phone && paused && <Icon name="pause" size={12} />}
          {jobWords(job, workers)}
          {phone && paused && " · usage limit"}
          {job.state === "running" &&
            job.startedAt &&
            ` · ${duration(now - Date.parse(job.startedAt))}`}
        </small>
        {at > 0 && (
          <span
            className={paused ? "steps-bar paused" : "steps-bar"}
            role="img"
            aria-label={where}
            title={where}
          >
            <i style={{ width: `${(at / STEP_KINDS.length) * 100}%` }} />
          </span>
        )}
      </span>
      <StopJob job={job} small />
    </li>
  );
}

function Card({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="card" aria-label={title}>
      <div className="card-head">
        <h2>{title}</h2>
        {action && <div className="actions">{action}</div>}
      </div>
      {children}
    </section>
  );
}

function BeingMade({
  jobs,
  toStart,
  channels,
  workers,
}: {
  jobs: readonly ActiveJob[];
  /** The videos that wait for their hour, the next one first. */
  toStart: readonly VideoSummary[];
  channels: readonly ChannelSummary[];
  workers: readonly WorkerStatus[];
}) {
  const phone = usePhone();
  const state = workersState({ workers: [...workers], jobs: [] });
  const active = jobs.filter((j) => j.state !== "queued");
  // Without one at work, the first in line show what is about to start.
  const shown = active.length > 0 ? active : jobs.slice(0, QUEUED);
  const more = jobs.length - shown.length;
  return (
    <Card title="Being made">
      {(state === "offline" || state === "none") && (
        <div className="worker-off" role="status">
          <div>
            <b>
              {state === "none"
                ? "No worker has connected yet"
                : "The worker is not connected"}
            </b>
            <small>
              Videos go on by themselves once it is{" "}
              {state === "none" ? "there" : "back"}.
              {workers[0] && ` Last seen: ${moment(workers[0].lastSeenAt)}.`}
            </small>
          </div>
        </div>
      )}
      {shown.length + toStart.length === 0 ? (
        <p className="card-note">Nothing is being made.</p>
      ) : (
        <ul className="rows">
          {shown.map((j) => (
            <JobRow
              key={j.stepId ?? j.scanId ?? j.styleRunId ?? j.takeId}
              job={j}
              channel={channels.find((c) => c.id === j.channelId)}
              workers={state}
            />
          ))}
          {toStart.map((v) => (
            <li key={v.id} className="row opens">
              <Poster
                video={v}
                palette={channels.find((c) => c.id === v.channelId)?.palette}
              />
              <span className="row-text">
                <b>
                  <Link
                    to="/videos/$videoId"
                    params={{ videoId: v.id }}
                    title={v.title}
                  >
                    {v.title}
                  </Link>
                </b>
                <small>
                  {phone && <Icon name="clock" size={12} />}
                  {videoState(v).text}
                </small>
              </span>
              <ChangeStart video={v} />
            </li>
          ))}
        </ul>
      )}
      {more > 0 && <p className="card-more">{more} more in line</p>}
    </Card>
  );
}

/** The steps of the work, not its news: the Activity page has them all. */
const ROUTINE: ReadonlySet<EventType> = new Set([
  "job_started",
  "attempt_failed",
  "step_auto_approved",
  "step_kept",
  "step_mode_changed",
  "scan_started",
  "style_started",
  "style_attempt_failed",
]);
const BAD = /failed$|^usage_limit$|_paused$|^storage_high$/;
function toneOf(e: StudioEvent): string {
  if (BAD.test(e.type)) return "recent-bad";
  return e.actor === "owner" ? "recent-you" : "recent-ok";
}

function Recent({ channelId }: { channelId: string | undefined }) {
  const words = useHostWords();
  const api = useApi();
  const { data, error } = useQuery({
    queryKey: ["events", "latest", channelId ?? null],
    queryFn: () => api.events({ channelId, limit: 50 }),
    refetchInterval: REFRESH_MS,
  });
  const events = data?.events
    .filter((e) => !ROUTINE.has(e.type))
    .slice(0, LATEST);
  return (
    <Card
      title="Recent"
      action={
        <Link
          className="btn ghost sm"
          to="/activity"
          search={channelId ? { channel: channelId } : {}}
        >
          See all
        </Link>
      }
    >
      {error && (
        <p className="card-note" role="alert">
          The activity could not be loaded.
        </p>
      )}
      {events?.length === 0 && (
        <p className="card-note">Nothing has happened yet.</p>
      )}
      <ul className="recent">
        {events?.map((e) => (
          <li key={e.id}>
            <EventLink event={e} className="event">
              <i className={toneOf(e)} />
              <span className="event-text">
                <span>{sentence(e, words)}</span>
                <small title={e.videoTitle ?? e.channelName ?? undefined}>
                  {e.videoTitle ?? e.channelName}
                </small>
              </span>
              <time dateTime={e.at}>{shortMoment(e.at)}</time>
            </EventLink>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** Nothing to decide: what is being made, or what to start next. */
function Calm({
  job,
  channels,
}: {
  job: ActiveJob | undefined;
  channels: readonly ChannelSummary[];
}) {
  const workers = workersState(useStatus().data);
  if (!job?.stepId) return <Quiet channels={channels} />;
  const order = channels.find((c) => c.id === job.channelId)?.agentOrder;
  const sleeps = job.state === "paused" ? "limit" : "queued";
  return (
    <div className="calm">
      <MakingScene
        kind={job.kind as StepKind}
        state={job.state === "running" ? "running" : sleeps}
        agent={job.agent ?? order?.[0] ?? "claude-cli"}
        from={null}
        phase={job.phase}
        percent={job.percent}
      />
      <h2>{jobWords(job, workers)}</h2>
      <p>{job.videoTitle}. It comes here when it needs you.</p>
    </div>
  );
}

function Quiet({ channels }: { channels: readonly ChannelSummary[] }) {
  const api = useApi();
  const { newVideo } = useShell();
  const lists = useQueries({
    queries: channels.map((c) => ({
      queryKey: ["topics", c.id],
      queryFn: () => api.topics(c.id),
    })),
  });
  const topics = lists.reduce(
    (n, { data }) =>
      n + (data?.topics.filter((t) => t.status === "new").length ?? 0),
    0,
  );
  const [only] = channels;
  return (
    <div className="calm">
      <MakingScene
        kind="research"
        state="queued"
        agent="codex-cli"
        from={null}
        phase={null}
        percent={null}
      />
      <h2>What is the next video about?</h2>
      <p>
        {topics > 0
          ? `${topics} ${topics === 1 ? "topic was" : "topics were"} found for you.`
          : "Give a topic, a page or an app."}
      </p>
      <div className="actions">
        <button
          type="button"
          className="btn primary"
          onClick={() => newVideo(channels.length === 1 ? only?.id : undefined)}
        >
          New video
        </button>
        <Link className="btn" to="/topics" search={{}}>
          See the topics
        </Link>
      </div>
    </div>
  );
}

function Finished({
  videos,
  channels,
  channelId,
}: {
  videos: readonly VideoSummary[];
  channels: readonly ChannelSummary[];
  channelId: string | undefined;
}) {
  const at = (v: VideoSummary) => Date.parse(v.step?.since ?? v.createdAt);
  const latest = [...videos].sort((a, b) => at(b) - at(a)).slice(0, FINISHED);
  return (
    <section aria-label="Finished">
      <div className="finished-head">
        <h2>Finished</h2>
        <Link
          to="/videos"
          search={{ show: "done", ...(channelId && { channel: channelId }) }}
        >
          All finished videos
        </Link>
      </div>
      {latest.length === 0 ? (
        <p className="muted">
          A video lands here with its file and its texts once you approved its
          last step.
        </p>
      ) : (
        <div className="finished">
          {latest.map((v) => (
            <Link
              key={v.id}
              to="/videos/$videoId"
              params={{ videoId: v.id }}
              title={v.title}
            >
              <Poster
                video={v}
                palette={channels.find((c) => c.id === v.channelId)?.palette}
                large
              />
              <span className="title">{v.title}</span>
            </Link>
          ))}
        </div>
      )}
    </section>
  );
}

function Stat({
  n,
  label,
  tone,
  show,
  channelId,
}: {
  n: number;
  label: string;
  tone: string;
  show: Show;
  channelId: string | undefined;
}) {
  const inside = (
    <>
      <i className={`stat-${tone}`} />
      <b>{n}</b> {label}
    </>
  );
  return (
    <li>
      {n === 0 ? (
        <span>{inside}</span>
      ) : (
        <Link
          to="/videos"
          search={{ show, ...(channelId && { channel: channelId }) }}
        >
          {inside}
        </Link>
      )}
    </li>
  );
}

function ChannelFilter({
  channels,
  value,
}: {
  channels: readonly ChannelSummary[];
  value: string | undefined;
}) {
  const navigate = useNavigate();
  const phone = usePhone();
  const buttons = useRef<HTMLDivElement>(null);
  const [fits, setFits] = useState(false);
  const canUseButtons =
    !phone && channels.length >= 2 && channels.length <= SIDE_BY_SIDE;
  useLayoutEffect(() => {
    const row = buttons.current;
    const head = row?.parentElement;
    if (!row || !head) return;
    const fit = () => setFits(row.offsetWidth <= head.clientWidth);
    fit();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(fit);
    observer.observe(row);
    observer.observe(head);
    return () => observer.disconnect();
  }, [canUseButtons]);
  if (channels.length < 2) return null;
  const options = [
    ["", "All channels"] as const,
    ...channels.map((c) => [c.id, c.name] as const),
  ];
  const pick = (channel: string) =>
    void navigate({ to: "/inbox", search: channel ? { channel } : {} });
  const showButtons = canUseButtons && fits;
  return (
    <>
      {canUseButtons && (
        <div
          ref={buttons}
          className="inbox-channel-buttons"
          aria-hidden={showButtons ? undefined : true}
        >
          <Segmented
            label="Channel"
            value={value ?? ""}
            options={options}
            onChange={pick}
          />
        </div>
      )}
      {!showButtons && (
        <select
          className="input"
          name="channel"
          aria-label="Channel"
          value={value ?? ""}
          onChange={(e) => pick(e.target.value)}
        >
          {options.map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      )}
    </>
  );
}

function headline(videos: number, styles: number): string {
  const n = videos + styles;
  if (n === 0) return "Nothing needs you";
  const what = styles === 0 ? "video" : "thing";
  return n === 1 ? `1 ${what} needs you` : `${n} ${what}s need you`;
}

/** PRD FR-UI-3: what needs the owner first, then what is made, finished and new. */
export function InboxPage() {
  usePageHead("Inbox");
  const api = useApi();
  const { channel } = route.useSearch();
  const status = useStatus();
  const channels = useQuery({
    queryKey: ["channels", "all"],
    queryFn: () => api.channels({ archived: true }),
    refetchInterval: REFRESH_MS,
  });
  const videos = useQuery({
    queryKey: ["videos", "all"],
    queryFn: () => api.videos(),
    refetchInterval: REFRESH_MS,
  });
  const night = useQuery({
    queryKey: ["videos", "last-night"],
    queryFn: api.lastNight,
    refetchInterval: REFRESH_MS,
  });
  const yes = useWaitingForYes();
  const day = useCount();
  /** Whose card is on the page: it stays until the owner leaves the page. */
  const [cardOf, setCardOf] = useState<string | null>(null);
  const phone = usePhone();
  const [showAll, setShowAll] = useState(false);
  // Never "nothing needs you" before that is known; without an answer the rest still helps.
  if (!videos.data || !channels.data || !status.data || yes.isPending)
    return (
      <section>
        <header className="inbox-head">
          <h1>Inbox</h1>
        </header>
        <QueryState
          pending
          shape="inbox"
          error={videos.error ?? channels.error ?? status.error}
          retry={() => {
            void videos.refetch();
            void channels.refetch();
            void status.refetch();
          }}
        />
      </section>
    );

  const live = channels.data.filter((c) => !c.archivedAt);
  // An address can name a channel that is gone: then the page shows them all.
  const only = channels.data.find((c) => c.id === channel)?.id;
  const mine = (id: string | null) => !only || id === only;
  const all = videos.data.filter((v) => mine(v.channelId));
  const jobs = status.data.jobs.filter((j) => mine(j.channelId));
  const styles = channels.data.filter((c) => c.styleToReview && mine(c.id));
  const waiting = all
    .filter((v): v is AtStep => v.step !== null && needsYou(v))
    .sort(urgent);
  const done = all.filter((v) => v.status === "done");
  const forYes = yes.data?.filter((w) => mine(w.channelId)) ?? [];
  const asks = day.data?.asks.filter((a) => mine(a.channelId)) ?? [];
  const queued = jobs.filter((j) => j.state === "queued").length;
  const channelOf = (v: VideoSummary) =>
    channels.data.find((c) => c.id === v.channelId);
  const empty =
    videos.data.length === 0 &&
    status.data.jobs.length === 0 &&
    !day.data?.asks.length &&
    !channels.data.some((c) => c.styleToReview);
  if (empty)
    return (
      <section>
        <header className="inbox-head">
          <h1>Inbox</h1>
        </header>
        <FirstVideo channels={channels.data} />
      </section>
    );

  const ofNight = night.data?.filter((v) => mine(v.channelId)) ?? [];
  const seen = looked();
  const shownFor = only ?? "all";
  const news = ofNight.some((v) => isNews(v, seen));
  if (news && cardOf !== shownFor) setCardOf(shownFor);
  const card = ofNight.length > 0 && (news || cardOf === shownFor);
  const inCard = new Set(
    card ? ofNight.filter(askedByCard).map((v) => v.id) : [],
  );
  const [first, ...others] = waiting.filter((v) => !inCard.has(v.id));
  const styleRows = first ? styles : styles.slice(1);
  const rows = [
    ...others.map((v) => (
      <WaitingRow key={v.id} video={v} channel={channelOf(v)} />
    )),
    ...styleRows.map((c) => <StyleRow key={c.id} channel={c} />),
  ];
  const cut = phone && !showAll && rows.length > ON_A_PHONE;
  const needs = (
    <>
      <WaitsForYou waiting={forYes} channels={channels.data} />
      <WaitsForTopic asks={asks} channels={channels.data} />
      {card && <NightCard videos={ofNight} channels={channels.data} />}
      <section aria-label="Needs you">
        {first ? (
          <Next video={first} channel={channelOf(first)} />
        ) : styles[0] ? (
          <StyleNext channel={styles[0]} />
        ) : card || forYes.length + asks.length > 0 ? null : (
          <Calm
            job={jobs.find((j) => j.stepId !== null)}
            channels={live.filter((c) => mine(c.id))}
          />
        )}
        {rows.length > 0 && (
          <ul className="rows boxed">
            {cut ? rows.slice(0, ON_A_PHONE) : rows}
            {cut && (
              <li>
                <button
                  type="button"
                  className="btn ghost show-all"
                  onClick={() => setShowAll(true)}
                >
                  Show {rows.length - ON_A_PHONE} more
                </button>
              </li>
            )}
          </ul>
        )}
      </section>
    </>
  );
  const finished = (
    <Finished videos={done} channels={channels.data} channelId={only} />
  );
  const made = (
    <BeingMade
      jobs={jobs}
      toStart={all
        .filter(waitsForItsHour)
        .sort((a, b) => Date.parse(a.startAt!) - Date.parse(b.startAt!))}
      channels={channels.data}
      workers={status.data.workers}
    />
  );
  const recent = <Recent channelId={only} />;
  return (
    <section>
      <header className="inbox-head">
        <div>
          <h1>{headline(waiting.length + forYes.length, styles.length)}</h1>
          <ul className="stats">
            {(
              [
                [jobs.length - queued, "being made", "running", "in_progress"],
                [queued, "in line", "queued", "in_progress"],
                [
                  waiting.filter(failed).length,
                  "failed",
                  "failed",
                  "needs_you",
                ],
                [done.length, "finished", "done", "done"],
              ] as const
            ).map(([n, label, tone, show]) => (
              <Stat
                key={label}
                n={n}
                label={label}
                tone={tone}
                show={show}
                channelId={only}
              />
            ))}
          </ul>
        </div>
        <ChannelFilter channels={live} value={only} />
      </header>
      {phone ? (
        // One column: what is being made comes before what is finished.
        <div className="inbox-phone">
          {needs}
          {made}
          {finished}
          {recent}
        </div>
      ) : (
        <div className="inbox-cols">
          <div>
            {needs}
            {finished}
          </div>
          <div>
            {made}
            {recent}
          </div>
        </div>
      )}
    </section>
  );
}

/** FR-UI-2: an empty Studio says what to do first. */
function FirstVideo({ channels }: { channels: readonly ChannelSummary[] }) {
  const { newVideo } = useShell();
  const hasChannel = channels.some((c) => !c.archivedAt);
  return hasChannel ? (
    <EmptyState
      icon="inbox"
      title="Make your first video."
      action={
        <button
          type="button"
          className="btn primary"
          onClick={() => newVideo()}
        >
          New video
        </button>
      }
    >
      Give a topic, a page or an app. Each step that needs your decision lands
      here.
    </EmptyState>
  ) : (
    <EmptyState
      icon="broadcast"
      title="Start with a channel."
      action={
        <Link className="btn primary" to="/channels/new">
          Create a channel
        </Link>
      }
    >
      A channel holds the brand, the voice and the style of its videos. Then
      each video that needs you lands here.
    </EmptyState>
  );
}
