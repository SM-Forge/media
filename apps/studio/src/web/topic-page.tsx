import {
  PLATFORM_LABELS,
  sayDecision,
  SELECTION_REPLACED_LABELS,
  SENSITIVE_LABELS,
  STEP_LABELS,
  TOPIC_SCORE_WEIGHTS,
  weightedPoints,
  type Actor,
  type PostState,
  type TopicCriteria,
  type TopicDetail,
  type VideoStatus,
  type StepKind,
} from "@media/schema";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";
import { ApiError, useApi } from "./api.js";
import { Problems } from "./channel-form.js";
import { Icon } from "./icons.js";
import {
  AGENT_LABELS,
  sourceName,
  STEP_STATE_LABELS,
  stepState,
  type StepState,
  whyFailed,
} from "./labels.js";
import { moment } from "./live.js";
import { QueryState } from "./status.js";
import { MakingEstimate } from "./topic-estimate.js";
import { useTopicActions } from "./topic-actions.js";
import {
  PlanButton,
  SELECTION_LABELS as SELECTION,
  usePlanSheet,
} from "./topic-plan.js";
import { Score, shortDay } from "./topic-card.js";
import { readView, TAB_LABELS } from "./topic-view.js";
import { EmptyState, PageHead } from "./ui.js";

const TIMELINE = 20;
const DECISIONS = 10;
const DAY = 86_400_000;
/** While a video is being made, its steps move on. */
const REFRESH_MS = 15_000;

const CRITERIA: Record<keyof TopicCriteria, string> = {
  relevance: "Fit with the channel",
  momentum: "Attention now",
  shortVideo: "Fit for a short video",
  verifiability: "Facts can be checked",
};
const ACTORS: Record<Actor, string> = {
  owner: "You",
  agent: "Agent",
  worker: "Worker",
  system: "Autopilot",
};
const VIDEO: Record<VideoStatus, string> = {
  in_progress: "In progress",
  done: "Done",
  rejected: "Rejected",
};
const POSTS: Record<PostState, string> = {
  hand: "Yours to post",
  planned: "Planned",
  handed: "With the platform",
  sending: "Being sent",
  ask: "Waiting for you",
  failed: "Failed",
  stopped: "Stopped",
};
const HISTORY: Record<string, string> = {
  discovered: "Found by the topic search",
  scored: "Scored",
  dismissed: "Dismissed",
  restored: "Restored",
  chosen: "Chosen for a posting hour",
  declined: "Its video was turned down",
  video_created: "Video created",
  video_start_moved: "Video start moved",
  video_started: "Video started",
  step_approved: "Step approved",
  video_done: "Video finished",
  video_rejected: "Video rejected",
  step_failed: "A step failed",
  video_deleted: "Video deleted",
  post_approved: "Posts approved",
  post_by_hand: "Post kept to do by hand",
  post_asked: "A post needs you",
  post_stuck: "A post is stuck",
  post_planned: "Post planned",
  post_moved: "Post moved",
  post_removed: "Post removed",
  post_stopped: "Post stopped",
  post_published: "Published",
  post_failed: "Post failed",
  selection_provisional: "Provisionally selected",
  selection_awaiting_approval: "Selection waits for your approval",
  selection_confirmed: "Selection confirmed",
  selection_locked: "Selection locked",
  selection_replaced: "Replaced in its posting hour",
  selection_released: "Lost its posting hour",
};

const plain = (word: string) => word.replaceAll("_", " ");
const after = (iso: string, days: number) =>
  new Date(Date.parse(iso) + days * DAY).toISOString();

type Entry = TopicDetail["timeline"][number];

/** What an entry of the history says besides its name. */
function entryDetails(e: Entry): string {
  const d = e.data as Partial<{
    score: number;
    rank: number;
    stepKind: keyof typeof STEP_LABELS;
    hour: string;
    code: string;
    reason: Parameters<typeof whyFailed>[0];
    cause: Parameters<typeof whyFailed>[1];
    attempt: number;
    platforms: (keyof typeof PLATFORM_LABELS)[];
  }>;
  return [
    e.agent ? AGENT_LABELS[e.agent as keyof typeof AGENT_LABELS] : null,
    !e.agent ? (ACTORS[e.actor as Actor] ?? e.actor) : null,
    d.stepKind && STEP_LABELS[d.stepKind],
    d.reason && whyFailed(d.reason, d.cause),
    d.attempt && `attempt ${d.attempt}`,
    d.rank && `number ${d.rank} of its search`,
    d.score !== undefined && `${d.score} points`,
    d.platforms?.map((p) => PLATFORM_LABELS[p]).join(", "),
    d.hour && `for ${moment(d.hour)}`,
    d.code && (SELECTION_REPLACED_LABELS[d.code] ?? plain(d.code)),
  ]
    .filter(Boolean)
    .join(" · ");
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="card topic-section" aria-label={title}>
      <h2>{title}</h2>
      {children}
    </section>
  );
}

/** Rows of name and value; a row without a value is left out. */
function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="facts">
      {rows
        .filter(([, value]) => value !== null && value !== undefined)
        .map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
    </dl>
  );
}

const When = ({ iso }: { iso: string }) => (
  <time dateTime={iso} title={new Date(iso).toLocaleString("en-GB")}>
    {moment(iso)}
  </time>
);

function Scoring({ data }: { data: TopicDetail }) {
  const { scoring } = data.evidence;
  const agent = data.scoredBy && AGENT_LABELS[data.scoredBy];
  if (!scoring)
    return (
      <>
        <p>
          <b>{data.topic.score} out of 100.</b>
        </p>
        <p className="muted">
          This topic was scored before the four separate scores were kept. Only
          the total is known.{agent && ` Scored by ${agent}.`}
        </p>
      </>
    );
  const names = Object.keys(TOPIC_SCORE_WEIGHTS) as (keyof TopicCriteria)[];
  return (
    <>
      <p>
        <b>{data.topic.score} out of 100</b>
        <span className="muted">
          {" "}
          · scoring version {scoring.version}
          {agent && ` · scored by ${agent}`}
        </span>
      </p>
      <ul className="criteria">
        {names.map((name) => {
          const { score, explanation } = scoring.criteria[name];
          const weight = TOPIC_SCORE_WEIGHTS[name];
          return (
            <li key={name}>
              <div className="criterion">
                <b>{CRITERIA[name]}</b>
                <span>
                  {score} × {weight}% = {(score * weight) / 100} points
                </span>
              </div>
              <meter
                min={0}
                max={100}
                value={score}
                aria-label={`${CRITERIA[name]}: ${score} out of 100`}
              />
              <p className="muted">{explanation}</p>
            </li>
          );
        })}
      </ul>
      <p className="muted">
        The four add up to {weightedPoints(scoring.criteria) / 100}, rounded to
        the total.
      </p>
    </>
  );
}

function StepStatus({ kind, state }: { kind: StepKind; state: StepState }) {
  return (
    <span className={`status status-${state}`}>
      {STEP_LABELS[kind]}: {STEP_STATE_LABELS[state]}
    </span>
  );
}

function Videos({ data }: { data: TopicDetail }) {
  if (data.videos.length === 0 && data.deletedVideos.length === 0)
    return (
      <p className="muted">
        {data.topic.tab === "used"
          ? "It was used, but no record of its video remains."
          : "No video has been made from it yet."}
      </p>
    );
  return (
    <>
      {data.videos.map((v) => (
        <article key={v.id} className="topic-video">
          <h3>
            <Link to="/videos/$videoId" params={{ videoId: v.id }}>
              {v.title}
            </Link>
          </h3>
          <p className="muted">
            {VIDEO[v.status]} · created <When iso={v.createdAt} />
            {v.startAt && (
              <>
                {" "}
                · set to start <When iso={v.startAt} />
              </>
            )}
          </p>
          {v.steps.length > 0 && (
            <ul className="topic-steps" aria-label={`Steps of ${v.title}`}>
              {v.steps.map((s) => (
                <li key={s.kind}>
                  <StepStatus
                    kind={s.kind}
                    state={s.stale ? "stale" : stepState(v, s)}
                  />
                  {s.failure && (
                    <p className="error">
                      {STEP_LABELS[s.kind]} failed:{" "}
                      {whyFailed(s.failure.reason, s.failure.cause)}.{" "}
                      {s.failure.detail}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
          {v.posts.length > 0 && (
            <ul className="topic-posts" aria-label={`Posts of ${v.title}`}>
              {v.posts.map((p) => (
                <li key={p.platform}>
                  <b>{PLATFORM_LABELS[p.platform]}</b>{" "}
                  <span className="muted">
                    {p.postedAt ? (
                      <>
                        Published <When iso={p.postedAt} />
                      </>
                    ) : (
                      <>
                        {POSTS[p.state as PostState] ?? plain(p.state)} ·
                        planned <When iso={p.plannedAt} />
                      </>
                    )}
                  </span>{" "}
                  {p.link ? (
                    <a href={p.link} target="_blank" rel="noopener noreferrer">
                      Open the post
                    </a>
                  ) : (
                    p.postedAt && (
                      <span className="muted">No link was recorded.</span>
                    )
                  )}
                  {p.problem && <p className="error">{p.problem}</p>}
                </li>
              ))}
            </ul>
          )}
        </article>
      ))}
      {data.deletedVideos.map((v) => (
        <p key={v.id} className="muted topic-deleted">
          <Icon name="trash" size={13} /> A video made from it was deleted
          {v.createdAt && (
            <>
              . It was made <When iso={v.createdAt} />
            </>
          )}
          {v.deletedAt && (
            <>
              {" "}
              and deleted <When iso={v.deletedAt} />
            </>
          )}
          . Its steps and post links are not kept.
        </p>
      ))}
    </>
  );
}

function eligibility({ topic, channel }: TopicDetail): string {
  if (topic.eligible)
    return "Yes, the Autopilot may still make a video from it.";
  if (topic.tab === "used") return "No, it has been used.";
  if (topic.tab === "dismissed") return "No, it was dismissed.";
  if (topic.removed)
    return "Not by the Autopilot: you took it out of the plan. Schedule it to use it again.";
  return `No, it is older than ${channel.eligibleDays} days.`;
}

function Status({ data }: { data: TopicDetail }) {
  const { topic, channel } = data;
  const video = data.videos[0];
  const eligibleUntil = after(topic.foundAt, channel.eligibleDays);
  const keptUntil = after(topic.foundAt, channel.retentionDays);
  const selectedBy =
    topic.selector === "owner"
      ? "You"
      : topic.selector === "autopilot"
        ? "Autopilot"
        : topic.tab === "used" || topic.tab === "selected"
          ? "Not recorded"
          : null;
  const making = video ? (
    video.startAt ? (
      moment(video.startAt)
    ) : topic.selection ? (
      "It already has its video"
    ) : null
  ) : topic.selection ? (
    <MakingEstimate
      topic={{
        id: topic.id,
        channelId: topic.channelId,
        hour: topic.selection.hour,
      }}
    />
  ) : null;
  return (
    <Section title="Status and schedule">
      <Facts
        rows={[
          ["State", TAB_LABELS[topic.tab]],
          ["Selection", topic.selection && SELECTION[topic.selection.status]],
          ["Selected by", selectedBy],
          ["Planned making", making],
          [
            "Planned posting",
            topic.selection && <When iso={topic.selection.hour} />,
          ],
          ["Can be used", eligibility(data)],
          [
            "Fresh until",
            topic.tab === "new" || topic.tab === "previous" ? (
              <When iso={eligibleUntil} />
            ) : null,
          ],
          [
            "In the list",
            topic.tab === "used" ? (
              "Kept for good"
            ) : data.archived ? (
              "Archived"
            ) : topic.tab === "selected" ? (
              "Kept while it is selected"
            ) : (
              <>
                Until <When iso={keptUntil} />
              </>
            ),
          ],
          [
            "Posting clock",
            topic.selection
              ? `${channel.timeZone} (times here are on this device)`
              : null,
          ],
        ]}
      />
    </Section>
  );
}

function Discovery({ data }: { data: TopicDetail }) {
  const { topic, evidence, scan } = data;
  return (
    <Section title="Discovery">
      <Facts
        rows={[
          ["Found", <When key="f" iso={topic.foundAt} />],
          [
            "Source published",
            evidence.publishedAt ? (
              <When iso={evidence.publishedAt} />
            ) : (
              "Date not given"
            ),
          ],
          ["Search of", shortDay(scan.date)],
          [
            "Search finished",
            scan.completedAt ? <When iso={scan.completedAt} /> : "Not recorded",
          ],
          ["Rank", `Number ${evidence.rank} of its search`],
          [
            "Items scored",
            scan.candidates === null ? null : String(scan.candidates),
          ],
          [
            "Sources",
            scan.sources && scan.sources.length > 0 ? (
              <ul className="topic-sources">
                {scan.sources.map((s, i) => (
                  <li key={i}>
                    {sourceName(s.source)}:{" "}
                    {s.status === "ok"
                      ? `${s.items} items`
                      : `${s.status}, ${s.detail}`}
                  </li>
                ))}
              </ul>
            ) : null,
          ],
          ["Last change", <When key="u" iso={topic.updatedAt} />],
        ]}
      />
      {topic.daySource === "discovery" && (
        <p className="muted">
          No time was recorded for when it was{" "}
          {topic.tab === "used" ? "used" : "dismissed"}. The library files it
          under the day it was found.
        </p>
      )}
    </Section>
  );
}

function Sensitivity({ mark }: { mark: TopicDetail["mark"] }) {
  return (
    <Section title="Subject and sensitivity">
      {mark ? (
        <Facts
          rows={[
            ["Subject", mark.subject || "Not named"],
            ["Area", mark.area || "Not named"],
            [
              "Sensitive",
              mark.sensitive === "none"
                ? "No"
                : `Yes: ${SENSITIVE_LABELS[mark.sensitive]}`,
            ],
            ["Note", mark.reason || null],
            [
              "On your “never about” list",
              mark.never.length ? mark.never.join(", ") : null,
            ],
          ]}
        />
      ) : (
        <p className="muted">It was not checked for sensitivity.</p>
      )}
    </Section>
  );
}

function Decisions({
  data,
  channelId,
}: {
  data: TopicDetail;
  channelId: string;
}) {
  const api = useApi();
  const [older, setOlder] = useState(false);
  const topicId = data.topic.id;
  const more = useInfiniteQuery({
    queryKey: ["topics", "decisions", topicId, data.decisionsNext],
    queryFn: ({ pageParam }) =>
      api.topicDetail(channelId, topicId, {
        decisionsBefore: pageParam,
        decisionsLimit: DECISIONS,
        timelineLimit: 1,
      }),
    initialPageParam: data.decisionsNext ?? 0,
    getNextPageParam: (last) => last.decisionsNext ?? undefined,
    enabled: older && data.decisionsNext !== null,
  });
  const lines = [
    ...data.decisions,
    ...(more.data?.pages.flatMap((p) => p.decisions) ?? []),
  ];
  const has = more.data ? more.hasNextPage : data.decisionsNext !== null;
  return (
    <Section title="Autopilot decisions">
      {lines.length === 0 && (
        <p className="muted">
          The Autopilot has not decided anything about it.
        </p>
      )}
      <ol className="topic-log">
        {lines.map((d) => {
          const said = sayDecision(d, moment);
          return (
            <li key={d.id}>
              <b>{said.text}</b>
              <p>{said.why}</p>
              <small className="muted">
                <When iso={d.at} />
                {d.hour && (
                  <>
                    {" "}
                    · for <When iso={d.hour} />
                  </>
                )}
              </small>
            </li>
          );
        })}
      </ol>
      {more.error && (
        <p role="alert" className="error">
          Could not load older decisions.
        </p>
      )}
      {(has || (older && more.isPending)) && (
        <button
          type="button"
          className="btn sm"
          disabled={more.isFetching}
          onClick={() => {
            if (!older) setOlder(true);
            else void (more.data ? more.fetchNextPage() : more.refetch());
          }}
        >
          {more.isFetching ? "Loading…" : "Older decisions"}
        </button>
      )}
    </Section>
  );
}

/** One topic with everything that is known of it (V15-09). */
export function TopicPage() {
  const api = useApi();
  const { channelId, topicId } = useParams({
    from: "/topics/$channelId/$topicId",
  });
  const actions = useTopicActions();
  const plan = usePlanSheet();
  const detail = useInfiniteQuery({
    queryKey: ["topics", "detail", channelId, topicId],
    queryFn: ({ pageParam }) =>
      api.topicDetail(channelId, topicId, {
        timelineLimit: TIMELINE,
        decisionsLimit: DECISIONS,
        ...(pageParam ? { timelineBefore: pageParam } : {}),
      }),
    initialPageParam: 0,
    getNextPageParam: (last) => last.timelineNext ?? undefined,
    refetchInterval: (query) =>
      query.state.data?.pages[0]?.videos.some((v) => v.status === "in_progress")
        ? REFRESH_MS
        : false,
  });
  const data = detail.data?.pages[0];
  const view = readView();
  const back = (
    <Link
      className="btn ghost sm topic-back"
      to="/topics"
      search={{ channel: view.channel ?? channelId, tab: view.tab }}
    >
      <Icon name="chevronLeft" size={13} />
      Back to topics
    </Link>
  );
  const gone = detail.error instanceof ApiError && detail.error.status === 404;

  if (!data)
    return (
      <section>
        {back}
        <PageHead title="Topic" />
        {gone ? (
          <EmptyState icon="radar" title="This topic is not here.">
            The address is wrong, or its channel was deleted.
          </EmptyState>
        ) : (
          <QueryState
            pending={detail.isPending}
            shape="topics"
            error={detail.error}
            retry={() => detail.refetch()}
          />
        )}
      </section>
    );

  const { topic, evidence } = data;
  const video = topic.video;
  const entries = detail.data!.pages.flatMap((p) => p.timeline);
  return (
    <article className="topic-page">
      {back}
      <PageHead
        title={topic.title}
        mark={<Score score={topic.score} />}
        actions={
          <>
            <a
              className="btn ghost"
              href={topic.url}
              target="_blank"
              rel="noopener noreferrer"
            >
              <Icon name="link" size={13} />
              Open the source
            </a>
            <PlanButton topic={topic} large onOpen={() => plan.open(topic)} />
            {topic.tab === "dismissed" ? (
              <button
                type="button"
                className="btn ghost"
                disabled={actions.busy}
                onClick={() => actions.restore(topic.id)}
              >
                Restore
              </button>
            ) : (
              topic.tab !== "used" && (
                <button
                  type="button"
                  className="btn ghost"
                  disabled={actions.busy}
                  onClick={() => actions.dismiss(topic.id)}
                >
                  Dismiss
                </button>
              )
            )}
            {topic.tab === "used" && video ? (
              <Link
                className="btn"
                to="/videos/$videoId"
                params={{ videoId: video.id }}
              >
                Open its video
              </Link>
            ) : (
              <button
                type="button"
                className="btn primary"
                disabled={actions.busy}
                onClick={() => actions.makeVideo(topic)}
              >
                Make a video
              </button>
            )}
          </>
        }
      >
        {topic.channelName} · {TAB_LABELS[topic.tab]}
        {topic.selection && ` · ${SELECTION[topic.selection.status]}`}
        {video && ` · Video ${VIDEO[video.status].toLowerCase()}`}
      </PageHead>
      <Problems error={actions.error} />
      {detail.isRefetchError && (
        <p role="alert" className="error">
          Could not refresh. What you see may be out of date.
        </p>
      )}
      {data.archived && (
        <p className="source-note">
          <Icon name="info" size={13} />
          <span>Archived: it is older than the channel keeps topics.</span>
        </p>
      )}
      <div className="topic-columns">
        <div>
          <Section title="Editorial idea">
            <h3>Angle</h3>
            <p>{topic.angle}</p>
            <h3>Why it suits the channel</h3>
            <p>{topic.why}</p>
          </Section>
          <Section title="Source">
            <p>
              <a href={topic.url} target="_blank" rel="noopener noreferrer">
                {topic.url}
              </a>
            </p>
            <Facts
              rows={[
                ["From", sourceName(topic.source)],
                ["Signal", evidence.signal],
              ]}
            />
            <h3>Source summary</h3>
            <p className={evidence.summary ? "" : "muted"}>
              {evidence.summary ?? "No summary was kept for this topic."}
            </p>
          </Section>
          <Section title="Score">
            <Scoring data={data} />
          </Section>
          <Section title="Videos and publishing">
            <Videos data={data} />
          </Section>
          <Section title="Activity">
            {entries.length === 0 && (
              <p className="muted">No activity was recorded for this topic.</p>
            )}
            <ol className="topic-log">
              {entries.map((e) => (
                <li key={e.id}>
                  <b>{HISTORY[e.kind] ?? plain(e.kind)}</b>
                  <p className="muted">{entryDetails(e)}</p>
                  <small className="muted">
                    <When iso={e.at} />
                  </small>
                </li>
              ))}
            </ol>
            {detail.isFetchNextPageError && (
              <p role="alert" className="error">
                Could not load more.
              </p>
            )}
            {detail.hasNextPage && (
              <button
                type="button"
                className="btn sm"
                disabled={detail.isFetchingNextPage}
                onClick={() => void detail.fetchNextPage()}
              >
                {detail.isFetchingNextPage ? "Loading…" : "Load more"}
              </button>
            )}
          </Section>
        </div>
        <div>
          <Status data={data} />
          <Sensitivity mark={data.mark} />
          <Discovery data={data} />
          <Decisions data={data} channelId={channelId} />
        </div>
      </div>
      {actions.dialog}
      {plan.sheet}
    </article>
  );
}
