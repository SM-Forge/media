import { useHostWords } from "./host.js";
import {
  Platform,
  PLATFORM_LABELS,
  PLATFORM_PROBLEMS,
  type CalendarPost,
  type ChannelSummary,
  type PostPhase,
  type PostStory,
  type HostWords,
} from "@media/schema";
import { useQuery } from "@tanstack/react-query";
import { getRouteApi, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { ApiError, useApi } from "./api.js";
import { useFiles, usePlanning } from "./calendar.js";
import { MoveForm, wordsFor } from "./calendar-posting.js";
import { shortDay, timeOf } from "./calendar-week.js";
import { Icon } from "./icons.js";
import { REFRESH_MS, shortMoment, useNow } from "./live.js";
import { PlatformIcon } from "./platform-icon.js";
import {
  AccessNote,
  isListed,
  OffListNote,
  PostButtons,
  PostedMyself,
  says,
  StuckNote,
  type PostActions,
} from "./post-acts.js";
import { phaseIn, PostingNotes, usePosting } from "./posting.js";
import { QueryState } from "./status.js";
import { EmptyState, PageHead } from "./ui.js";
import { Poster } from "./video-parts.js";

// The story of one post on one platform (PRD FR-PO-10): what it is now, what
// happened step by step, and what goes out.

const route = getRouteApi("/posts/$videoId/$platform");
type Line = PostStory["story"][number];

const PROBLEMS: Record<(typeof PLATFORM_PROBLEMS)[number], string> = {
  limit: "its limit for today is reached",
  sign_in: "it wants a new sign-in",
  account_refused: "it wants something from the account first",
  film_refused: "the film",
  text_refused: "the text",
  refused: "no reason given",
  no_answer: "no answer",
};

/** One line, in plain words. */
function told(
  { what, hour, problem }: Line,
  name: string,
  words: HostWords,
): string {
  const at = hour ? new Date(hour) : undefined;
  const then = at ? `${shortDay(at)}, ${timeOf(at)}` : "its hour";
  // TikTok gets its films from Buffer, which is the one that answers (ADR-M33).
  const taker = name === PLATFORM_LABELS.tiktok ? "Buffer" : name;
  return {
    planned: "Planned",
    moved: "Moved to another hour",
    approved: "You said yes",
    stopped: "You stopped it",
    off_list: `Stopped: the channel does not post on ${name} any more`,
    resumed: "You let it go out after all",
    not_online: `Looked on ${name}: it is not online`,
    sent: `Sent to ${taker}. Nobody can see it yet`,
    not_arrived: `The film does not get to ${taker}. The Studio goes on trying`,
    handed: `${name} has it and publishes it ${then}`,
    changed: `${name} has the change: ${then}`,
    taken_back: `${name} gave it back`,
    online: "Checked: it is online",
    missed: `Its hour passed while the Studio was ${words.gone}. Nothing was sent`,
    asked: "The Studio asked you what to do",
    refused: `${name} refused it${problem ? `: ${PROBLEMS[problem]}` : ""}`,
    gave_up: "The Studio stopped trying",
    posted_by_hand: "You said that it is online",
    left_to_owner: "Its account was disconnected: it is yours to post",
    no_answer: `No answer from ${taker}. The Studio looks first, before it sends anything`,
    stuck: `${name} did not take the change. You were told`,
    not_there: "You said that it is not there: post it",
    cover_sent: "The cover is there too",
    left_there: at
      ? `Its account was disconnected with the video still there: ${name} publishes it ${then}, unless you remove it there`
      : `Its account was disconnected with the video still there`,
    cover_failed:
      name === PLATFORM_LABELS.tiktok
        ? "TikTok takes no cover from us: it shows a frame of the opening words"
        : `${name} did not take the cover and shows a picture of its own`,
    draft_left:
      "Buffer did not confirm that its hidden draft is deleted. It cannot go out by itself: if it is still there, you can delete it in Buffer",
  }[what];
}
const GOOD: readonly Line["what"][] = ["online", "posted_by_hand"];
const BAD: readonly Line["what"][] = [
  "missed",
  "refused",
  "gave_up",
  "not_arrived",
  "no_answer",
  "stuck",
  "left_there",
];

function Story({
  story,
  post,
  phase,
}: {
  story: readonly Line[];
  post: CalendarPost;
  phase: PostPhase;
}) {
  const words = useHostWords();
  const name = PLATFORM_LABELS[post.platform];
  const next = {
    yes: "Your yes",
    planned: "The Studio posts it, then checks that it is online",
    stop: "The Studio posts it, then checks that it is online",
    late: "The Studio posts it, then checks that it is online",
    handed: `${name} publishes it by itself, and the Studio checks it`,
  }[phase as string];
  return (
    <ol className="post-story">
      {story.map((l, i) => (
        <li
          key={`${l.at}/${i}`}
          className={
            GOOD.includes(l.what) ? "good" : BAD.includes(l.what) ? "bad" : ""
          }
        >
          <time className="mono" dateTime={l.at}>
            {shortMoment(l.at)}
          </time>
          <span>{told(l, name, words)}</span>
        </li>
      ))}
      {next && (
        <li className="next">
          <span className="mono">Next</span>
          <span>{next}</span>
        </li>
      )}
      {story.length === 0 && !next && (
        <li>
          <span className="mono">Now</span>
          <span>Nothing has happened yet</span>
        </li>
      )}
    </ol>
  );
}

function Outgoing({
  post,
  aiLabel,
  channel,
}: {
  post: CalendarPost;
  aiLabel: boolean;
  channel: ChannelSummary | undefined;
}) {
  const files = useFiles(post.videoId);
  const texts = files.texts.filter((t) => t.platform === post.platform);
  return (
    <section className="card">
      <div className="card-head">
        <h2>What goes out</h2>
        <div className="actions">
          <Link
            className="btn ghost sm"
            to="/videos/$videoId"
            params={{ videoId: post.videoId }}
          >
            {post.postedAt ? "See it" : "Edit"}
          </Link>
        </div>
      </div>
      <div className="card-body post-out">
        <Poster
          video={{ ...post, coverAssetId: null, durationMs: null }}
          palette={channel?.palette}
        />
        <dl>
          {texts.map((t) => (
            <div key={t.field}>
              <dt>{t.field}</dt>
              <dd>{t.file.text}</dd>
            </div>
          ))}
        </dl>
        {files.error && (
          <p className="error" role="alert">
            The texts could not be loaded.
          </p>
        )}
        {(post.platform !== "tiktok" || post.state !== "hand") && (
          <p className="hint">
            {aiLabel
              ? "Marked as made with AI."
              : "Not marked as made with AI."}{" "}
            The channel’s accounts page says it for every video.
          </p>
        )}
      </div>
    </section>
  );
}

export function PostPage() {
  const params = route.useParams();
  const { videoId } = params;
  const platform = Platform.safeParse(params.platform).data;
  const api = useApi();
  const navigate = useNavigate();
  const posting = usePosting();
  const { plan, schedule, update, act } = usePlanning();
  const [moving, setMoving] = useState(false);
  const now = useNow();
  const story = useQuery({
    queryKey: ["calendar", "story", videoId, platform],
    queryFn: () => api.postStory(videoId, platform!),
    enabled: platform !== undefined,
    refetchInterval: REFRESH_MS,
  });
  const channels = useQuery({
    queryKey: ["channels"],
    queryFn: () => api.channels(),
  });
  // Its other platforms: the calendar gives every post of a video, whenever it is.
  const all = useQuery({
    queryKey: ["calendar", "posts", videoId],
    queryFn: () => {
      const instant = new Date().toISOString();
      return api.calendar({ from: instant, to: instant, videoId });
    },
  });
  const gone =
    platform === undefined ||
    (story.error instanceof ApiError && story.error.status === 404);
  if (gone)
    return (
      <section>
        <PageHead title="Post" />
        <EmptyState
          icon="calendar"
          title="It is not on the calendar any more"
          action={
            <Link className="btn primary" to="/calendar">
              Open the calendar
            </Link>
          }
        >
          The video is under “Finished, without a date”.
        </EmptyState>
      </section>
    );
  if (!story.data || !posting.overview.data)
    return (
      <section>
        <PageHead title="Post" />
        <QueryState
          pending={!story.error && !posting.overview.error}
          shape="settings"
          error={story.error ?? posting.overview.error}
          retry={() => {
            void story.refetch();
            void posting.overview.refetch();
          }}
        />
      </section>
    );
  const { post, aiLabel, manage } = story.data;
  const at = new Date(post.plannedAt);
  const channel = channels.data?.find((c) => c.id === post.channelId);
  const its = posting.of(post.channelId);
  const phase = phaseIn(post, posting, now);
  const [tone, words] = wordsFor(post, phase, now);
  const [title, text] =
    post.state === "hand"
      ? post.postedAt
        ? ["You posted it", "The Studio does not post it again."]
        : ["You post it", "The film and the text are ready in the calendar."]
      : says(
          { at, posts: [post] },
          phase,
          { lateHours: its?.lateHours ?? 0, stopped: posting.stopped },
          channel?.name ?? "",
          now,
        );
  const actions: PostActions = {
    pending: plan.isPending || act.isPending || update.isPending,
    move: (platforms, to) => schedule(videoId, platforms, to, at),
    takeOff: (platforms) =>
      schedule(videoId, platforms, null, at, () => {
        void navigate({ to: "/calendar" });
      }),
    act: (action, platforms) => act.mutate({ videoId, action, platforms }),
    tick: (p, posted, link) =>
      update.mutate({
        videoId,
        platform: p,
        change: { posted, ...(link && { link }) },
      }),
  };
  const canMove =
    !post.postedAt &&
    post.state !== "hand" &&
    post.problem !== "unsure" &&
    isListed(post) &&
    phase !== "sending";
  const siblings = all.data?.posts.filter((p) => p.videoId === videoId) ?? [
    post,
  ];
  return (
    <section className="post-page">
      <PageHead title={post.title}>
        {channel && `${channel.name} · `}
        {shortDay(at)}, {timeOf(at)}
      </PageHead>
      <PostingNotes posting={posting} />
      {siblings.length > 1 && (
        <nav className="views" aria-label="Platforms">
          {siblings.map((p) => {
            const state = phaseIn(p, posting, now);
            return (
              <Link
                key={p.platform}
                className="view"
                to="/posts/$videoId/$platform"
                params={{ videoId, platform: p.platform }}
                aria-current={p.platform === platform ? "page" : undefined}
              >
                <PlatformIcon platform={p.platform} decorative size={13} />
                {PLATFORM_LABELS[p.platform]}
                {["ask", "failed"].includes(state) && (
                  <>
                    <Icon name="alert" size={12} />
                    <span className="sr-only">needs you</span>
                  </>
                )}
                {state === "posted" && (
                  <>
                    <Icon name="check" size={12} />
                    <span className="sr-only">online</span>
                  </>
                )}
              </Link>
            );
          })}
        </nav>
      )}
      <div className="post-cols">
        <div>
          <section className="card">
            <div className="card-body post-now">
              <span className={`status status-${tone}`}>{words}</span>
              <h2>{title}</h2>
              <p>{text}</p>
              {post.state !== "hand" && (
                <PostButtons
                  at={at}
                  posts={[post]}
                  phase={phase}
                  channelId={post.channelId}
                  posting={posting}
                  actions={actions}
                  now={now}
                />
              )}
              <div className="actions">
                {post.postedAt &&
                  (platform !== "tiktok" ||
                    post.state !== "hand" ||
                    its?.accounts.includes(platform)) && (
                    <Link
                      className="btn sm"
                      to="/videos/$videoId"
                      params={{ videoId }}
                      search={{ view: "statistics" }}
                    >
                      <Icon name="chart" size={13} />
                      See its statistics
                    </Link>
                  )}
                {post.link && (
                  <a
                    className="btn sm"
                    href={post.link}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <Icon name="link" size={13} />
                    Open it on {PLATFORM_LABELS[post.platform]}
                  </a>
                )}
                {["ask", "failed"].includes(phase) && (
                  <PostedMyself
                    platform={post.platform}
                    unsure={post.problem === "unsure"}
                    actions={actions}
                  />
                )}
              </div>
              <StuckNote post={post} link={manage} actions={actions} />
              <OffListNote post={post} />
              <AccessNote post={post} />
              {canMove &&
                (moving ? (
                  <MoveForm
                    at={at}
                    next={its?.next ?? []}
                    action="Move it"
                    pending={actions.pending}
                    now={now}
                    onMove={(to) => {
                      setMoving(false);
                      actions.move([post.platform], to);
                    }}
                    onCancel={() => setMoving(false)}
                  />
                ) : (
                  <div className="post-when">
                    <Icon name="calendar" size={15} />
                    <span>
                      {shortDay(at)}, {timeOf(at)}
                    </span>
                    <button
                      type="button"
                      className="btn sm"
                      onClick={() => setMoving(true)}
                    >
                      Move
                    </button>
                  </div>
                ))}
            </div>
          </section>
          <section className="card">
            <div className="card-head">
              <h2>What happened, step by step</h2>
            </div>
            <div className="card-body">
              <Story story={story.data.story} post={post} phase={phase} />
            </div>
          </section>
        </div>
        <Outgoing post={post} aiLabel={aiLabel} channel={channel} />
      </div>
    </section>
  );
}
