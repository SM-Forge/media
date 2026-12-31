import { PlatformIcon } from "./platform-icon.js";
import {
  PLATFORM_LABELS,
  Platform,
  postTexts,
  type Calendar,
  type CalendarPost,
  type ChannelSummary,
  type PostAction,
  type PostPlan,
  type PostUpdate,
} from "@media/schema";
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link, getRouteApi, useNavigate } from "@tanstack/react-router";
import { useEffect, useState, type CSSProperties, type DragEvent } from "react";
import { useAssetUrl } from "./assets.js";
import { useFit } from "./calendar-room.js";
import { useApi } from "./api.js";
import {
  addDays,
  dateOf,
  dayOf,
  freeDay,
  mondayOf,
  outings,
  shortDay,
  slotOn,
  stateOf,
  timeOf,
  weekday,
  weekLabel,
  type Outing,
  pasteLink,
} from "./calendar-week.js";
import {
  FillHour,
  FreeHour,
  Legend,
  MoveForm,
  OutgoingPanel,
  phaseOfOuting,
  toMove,
  whyWaiting,
} from "./calendar-posting.js";
import { useCopy } from "./copy.js";
import { Icon } from "./icons.js";
import { REFRESH_MS, useNow } from "./live.js";
import { usePhone } from "./phone.js";
import { DayList, PhonePlanSheet, PhoneReadyList } from "./phone-calendar.js";
import { thumbnailOf } from "./thumbnail-video.js";
import { PostingNotes, usePosting, type Posting } from "./posting.js";
import { PackGone, packOf, usePackUrls } from "./publish-pack.js";
import { Sheet } from "./sheet.js";
import { QueryState } from "./status.js";
import { PageHead, useUi } from "./ui.js";
import { ChannelTag, Poster } from "./video-parts.js";

// The calendar (PRD FR-CA-1 to FR-CA-3, FR-PO-3 to FR-PO-5): the finished
// videos on top, the week in the middle, the chosen post on the right. What the
// Studio posts and the free hours are in calendar-posting.tsx.

const route = getRouteApi("/calendar");

export interface CalendarSearch {
  /** The Monday of the week on screen; absent: this week, or the video's. */
  week?: string;
  channel?: string;
  /** The chosen video, and the platform that says which of its posts. */
  video?: string;
  platform?: Platform;
}

export function calendarSearch(
  search: Record<string, unknown>,
): CalendarSearch {
  const week = dateOf(search.week);
  const platform = Platform.safeParse(search.platform).data;
  const text = (v: unknown) => (typeof v === "string" && v ? v : undefined);
  const channel = text(search.channel);
  const video = text(search.video);
  return {
    ...(week ? { week: dayOf(mondayOf(week)) } : {}),
    ...(channel ? { channel } : {}),
    ...(video ? { video, ...(platform ? { platform } : {}) } : {}),
  };
}

/** The finished videos on screen before "Show all". */
const READY_SHOWN = 6;
/** Above the list by day: more of them would push today out of sight. */
const READY_ABOVE_LIST = 2;

/** So many days, one after the other. */
const daysFrom = (first: Date, n: number) =>
  Array.from({ length: n }, (_, i) => addDays(first, i));

type Ready = Calendar["ready"][number];
type Channels = ReadonlyMap<string, ChannelSummary>;
type Change = { videoId: string } & PostPlan;
type Act = { videoId: string } & PostAction;

const names = (platforms: readonly Platform[]) =>
  platforms.map((p) => PLATFORM_LABELS[p]).join(", ");
const toPost = (o: Outing) =>
  o.hand
    ? o.posts.filter((p) => !p.postedAt).map((p) => p.platform)
    : toMove(o);

/** What is dragged: a finished video, or the posts of a card that are not out yet. */
const DRAG_TYPE = "application/x-studio-post";
function drag(e: DragEvent, videoId: string, platforms: readonly Platform[]) {
  e.dataTransfer.setData(DRAG_TYPE, JSON.stringify({ videoId, platforms }));
  e.dataTransfer.effectAllowed = "move";
}

const isOurs = (e: DragEvent) => e.dataTransfer.types.includes(DRAG_TYPE);
const dragged = (e: DragEvent) =>
  JSON.parse(e.dataTransfer.getData(DRAG_TYPE)) as {
    videoId: string;
    platforms: Platform[];
  };

/** Every change of the calendar, with its message. */
export function usePlanning() {
  const api = useApi();
  const { toast } = useUi();
  const queryClient = useQueryClient();
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ["calendar"] }),
      queryClient.invalidateQueries({ queryKey: ["posting"] }),
      queryClient.invalidateQueries({ queryKey: ["notifications"] }),
    ]);
  const failed = (error: Error) => {
    void refresh();
    toast({
      kind: "error",
      text: "The calendar did not change",
      detail: error.message,
    });
  };
  const plan = useMutation({
    mutationFn: ({ videoId, ...change }: Change & { undo?: Change }) =>
      api.planPosts(videoId, {
        platforms: change.platforms,
        plannedAt: change.plannedAt,
      }),
    onSuccess: async (_, { platforms, plannedAt, undo }) => {
      const at = plannedAt && new Date(plannedAt);
      toast({
        text: at
          ? `Planned for ${shortDay(at)}, ${timeOf(at)}`
          : "Taken off the calendar",
        detail: names(platforms),
        ...(undo && {
          action: { label: "Undo", run: () => plan.mutate(undo) },
        }),
      });
      await refresh();
    },
    onError: failed,
  });
  const act = useMutation({
    mutationFn: ({ videoId, ...action }: Act) =>
      api.actOnPosts(videoId, action),
    onSuccess: async (posts, { videoId, action, platforms }) => {
      const at = new Date(
        posts.find((p) => p.platform === platforms[0])!.plannedAt,
      );
      const when = `${shortDay(at)}, ${timeOf(at)}`;
      toast({
        text: {
          next: `Planned for ${when}`,
          approve: "Your yes is noted",
          now: "It goes out now",
          retry: "A fresh copy goes out now",
          look: posts.some(
            (p) => platforms.includes(p.platform) && p.problem === "unsure",
          )
            ? "Still no clear answer"
            : "The Studio looked",
          not_there: "It goes out now",
          taken_back: "Noted: it is not there any more",
          stop: "Stopped",
          resume: posts.some(
            (p) => platforms.includes(p.platform) && p.state === "ask",
          )
            ? "First say whether it is online there"
            : `Goes out after all: ${when}`,
        }[action],
        detail:
          action === "stop"
            ? "Its hour is free again"
            : action === "approve"
              ? when
              : names(platforms),
        ...(action === "stop" && {
          action: {
            label: "Undo",
            run: () => act.mutate({ videoId, action: "resume", platforms }),
          },
        }),
      });
      await refresh();
    },
    onError: failed,
  });
  const update = useMutation({
    mutationFn: ({
      videoId,
      platform,
      change,
    }: {
      videoId: string;
      platform: Platform;
      change: PostUpdate;
    }) => api.updatePost(videoId, platform, change),
    onSuccess: refresh,
    onError: failed,
  });
  const schedule = (
    videoId: string,
    platforms: Platform[],
    at: Date | null,
    previous: Date | null | undefined,
    onSuccess?: () => void,
  ) =>
    plan.mutate(
      {
        videoId,
        platforms,
        plannedAt: at?.toISOString() ?? null,
        ...(previous !== undefined && {
          undo: {
            videoId,
            platforms,
            plannedAt: previous?.toISOString() ?? null,
          },
        }),
      },
      { onSuccess },
    );
  return { plan, schedule, update, act };
}
type Planning = ReturnType<typeof usePlanning>;
/** Shows the post where it is now. */
type OnPlanned = (videoId: string, platform: Platform, at: Date) => void;

/** FR-CA-2, FR-NT-3: whether Telegram has the messages about posts. The bell always does. */
function ReminderSwitch() {
  const api = useApi();
  const { toast } = useUi();
  const queryClient = useQueryClient();
  const settings = useQuery({ queryKey: ["settings"], queryFn: api.settings });
  const system = useQuery({ queryKey: ["system"], queryFn: api.system });
  const save = useMutation({
    mutationFn: (postReminders: boolean) =>
      api.updateSettings({ postReminders }),
    onSuccess: (saved) => queryClient.setQueryData(["settings"], saved),
    onError: (error) =>
      toast({
        kind: "error",
        text: "The setting did not change",
        detail: error.message,
      }),
  });
  if (!settings.data || !system.data) return null;
  const on = settings.data.postReminders;
  return (
    <span className="cal-reminder">
      <Icon name="bell" size={13} />
      {system.data.telegram ? (
        <>
          Telegram messages
          <button
            type="button"
            role="switch"
            className="switch"
            aria-label="Telegram messages"
            aria-checked={on}
            disabled={save.isPending}
            onClick={() => save.mutate(!on)}
          />
        </>
      ) : (
        "The bell reminds you: Telegram is not connected"
      )}
    </span>
  );
}

function WhenForm({
  at,
  action,
  what,
  pending,
  always = false,
  onPlan,
}: {
  at: Date;
  action: string;
  /** For the labels: whose day and time these are. */
  what: string;
  pending: boolean;
  /** Offers the button before anything is changed. */
  always?: boolean;
  onPlan: (at: Date) => void;
}) {
  const [day, setDay] = useState(dayOf(at));
  const [time, setTime] = useState(timeOf(at));
  const chosen = new Date(`${day}T${time}`);
  const valid = !Number.isNaN(chosen.getTime());
  return (
    <form
      className="cal-when"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) onPlan(chosen);
      }}
    >
      <input
        className="input"
        type="date"
        aria-label={`Day${what}`}
        value={day}
        onChange={(e) => setDay(e.target.value)}
      />
      <input
        className="input"
        type="time"
        aria-label={`Time${what}`}
        value={time}
        onChange={(e) => setTime(e.target.value)}
      />
      {(always || day !== dayOf(at) || time !== timeOf(at)) && (
        <button
          type="submit"
          className="btn primary sm"
          disabled={!valid || pending}
        >
          {action}
        </button>
      )}
    </form>
  );
}

function Copy({ label, text }: { label: string; text: string }) {
  const { copied, failed, copy } = useCopy(text);
  return (
    <button
      type="button"
      className="btn ghost sm"
      aria-label={`Copy the ${label}`}
      onClick={copy}
    >
      <Icon name={copied ? "check" : "copy"} size={12} />
      {copied ? "Copied" : failed ? "Not copied" : label.split(" ").at(-1)}
    </button>
  );
}

function LinkField({
  post,
  onSave,
}: {
  post: CalendarPost;
  onSave: (link: string | null) => void;
}) {
  const saved = post.link ?? "";
  const [link, setLink] = useState(saved);
  return (
    <form
      className="cal-link"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(link.trim() || null);
      }}
    >
      <input
        className="input"
        inputMode="url"
        placeholder={`${pasteLink(post.platform)} (optional)`}
        aria-label={`Link of the ${PLATFORM_LABELS[post.platform]} post`}
        value={link}
        onChange={(e) => setLink(e.target.value)}
      />
      {link.trim() !== saved ? (
        <button type="submit" className="btn sm">
          Save
        </button>
      ) : (
        post.link && (
          <a
            className="btn ghost sm icon-only"
            href={post.link}
            target="_blank"
            rel="noreferrer"
            aria-label={`Open the ${PLATFORM_LABELS[post.platform]} post`}
          >
            <Icon name="link" size={12} />
          </a>
        )
      )}
    </form>
  );
}

/** The files to post, and each platform's texts. */
export function useFiles(videoId: string) {
  const api = useApi();
  const video = useQuery({
    queryKey: ["video", videoId],
    queryFn: () => api.video(videoId),
  });
  const pack = video.data && packOf(video.data);
  const urls = usePackUrls(video.data, pack);
  return {
    texts: pack ? postTexts(pack.output.posts, pack.output.hashtags) : [],
    urls: urls.data,
    sample: urls.sample,
    error: video.error ?? urls.error,
  };
}

function VideoHead({
  video,
  channel,
}: {
  video: Ready | Outing;
  channel: ChannelSummary | undefined;
}) {
  return (
    <div className="cal-video">
      <Poster
        video={{
          ...("posts" in video ? video.posts[0]! : video),
          coverAssetId: null,
          durationMs: null,
        }}
        palette={channel?.palette}
      />
      <div>
        <b>
          <Link to="/videos/$videoId" params={{ videoId: video.videoId }}>
            {video.title}
          </Link>
        </b>
        <ChannelTag channel={channel} />
      </div>
    </div>
  );
}

function PostPanel({
  outing,
  others,
  channel,
  now,
  posting,
  planning: { plan, schedule, update, act },
  onPick,
  onPlanned,
  onClose,
}: {
  outing: Outing;
  /** The same video at other times. */
  others: readonly Outing[];
  channel: ChannelSummary | undefined;
  now: number;
  posting: Posting;
  planning: Planning;
  onPick: (outing: Outing) => void;
  onPlanned: OnPlanned;
  /** It is a dialog, and this closes it; absent: a panel beside the week. */
  onClose?: () => void;
}) {
  const { videoId, at, posts } = outing;
  const files = useFiles(videoId);
  const [own, setOwn] = useState<Platform>();
  const [moving, setMoving] = useState(false);
  const phone = usePhone();
  const state = outing.hand
    ? stateOf(outing, now)
    : phaseOfOuting(outing, posting, now);
  const left = toPost(outing);
  const elsewhere = new Set(
    others.flatMap((o) => o.posts).map((p) => p.platform),
  );
  const accounts: readonly Platform[] =
    posting.of(outing.channelId)?.accounts ?? [];
  const missing = (outing.hand ? (channel?.platforms ?? []) : accounts).filter(
    (p) => !elsewhere.has(p) && !posts.some((q) => q.platform === p),
  );
  const move = (platforms: Platform[], to: Date | null) =>
    schedule(videoId, platforms, to, at, () => {
      if (to) onPlanned(videoId, platforms[0]!, to);
      else onClose?.();
    });
  const head = <VideoHead video={outing} channel={channel} />;
  const status = (
    <span className={`status status-${state.tone}`}>{state.text}</span>
  );
  if (phone && outing.hand && moving && left.length > 0) {
    return (
      <PhonePlanSheet
        title="Move this post"
        video={head}
        at={at}
        today={new Date(new Date(now).setHours(0, 0, 0, 0))}
        now={now}
        platforms={left}
        moving
        pending={plan.isPending}
        onClose={() => setMoving(false)}
        onPlan={(to, platforms) => move(platforms, to)}
      />
    );
  }
  const otherTimes = others.map((o) => (
    <button
      key={o.key}
      type="button"
      className="btn ghost sm cal-other"
      onClick={() => onPick(o)}
    >
      {names(o.posts.map((p) => p.platform))}: {shortDay(o.at)}, {timeOf(o.at)}
    </button>
  ));
  const body = !outing.hand ? (
    <>
      <OutgoingPanel
        outing={outing}
        head={head}
        channel={channel}
        posting={posting}
        missing={missing}
        now={now}
        actions={{
          pending: plan.isPending || act.isPending || update.isPending,
          move,
          takeOff: (platforms) => move(platforms, null),
          add: (platform) =>
            plan.mutate({
              videoId,
              platforms: [platform],
              plannedAt: at.toISOString(),
            }),
          act: (action, platforms) =>
            act.mutate(
              { videoId, action, platforms },
              {
                onSuccess: (now) => {
                  const its = now.find((p) => p.platform === platforms[0]);
                  if (its && its.plannedAt !== at.toISOString())
                    onPlanned(videoId, its.platform, new Date(its.plannedAt));
                },
              },
            ),
          tick: (platform, posted, link) =>
            update.mutate({
              videoId,
              platform,
              change: { posted, ...(link && { link }) },
            }),
        }}
      />
      {otherTimes}
    </>
  ) : (
    <>
      {head}
      {phone ? (
        <div className="phone-cal-when">
          <Icon name="calendar" />
          <span>
            {shortDay(at)}, {timeOf(at)}
          </span>
          {left.length > 0 && (
            <button
              type="button"
              className="btn"
              onClick={() => setMoving(true)}
            >
              Move
            </button>
          )}
        </div>
      ) : left.length > 0 ? (
        <WhenForm
          at={at}
          what=""
          action="Move it"
          pending={plan.isPending}
          onPlan={(to) => move(left, to)}
        />
      ) : (
        <p className="muted">
          Planned for {shortDay(at)}, {timeOf(at)}.
        </p>
      )}
      <section>
        <h3>1 · Get the files</h3>
        {files.error ? (
          <p className="error" role="alert">
            The files could not be loaded: {files.error.message}
          </p>
        ) : files.sample ? (
          <p className="muted">A sample has no files.</p>
        ) : (
          files.urls && (
            <p className="downloads">
              {files.urls.mp4 && (
                <a className="btn sm" href={files.urls.mp4}>
                  <Icon name="download" size={12} />
                  Video
                </a>
              )}
              {files.urls.coverFile && (
                <a className="btn sm" href={files.urls.coverFile}>
                  <Icon name="download" size={12} />
                  {files.urls.thumbnail ? "Thumbnail" : "Cover"}
                </a>
              )}
              <PackGone urls={files.urls} />
            </p>
          )
        )}
      </section>
      <section>
        <h3>2 · Post it, then tick it</h3>
        <ul className="cal-platforms">
          {posts.map((p) => {
            const name = PLATFORM_LABELS[p.platform];
            const several = !p.postedAt && posts.length > 1;
            const takeOff = (
              <button
                type="button"
                className="btn ghost sm icon-only"
                aria-label={`Do not post on ${name}`}
                title="Not on this platform"
                disabled={plan.isPending}
                onClick={() => move([p.platform], null)}
              >
                <Icon name="x" size={12} />
              </button>
            );
            return (
              <li key={p.platform} className={p.postedAt ? "out" : undefined}>
                <label>
                  <input
                    type="checkbox"
                    aria-label={`Posted on ${name}`}
                    checked={p.postedAt !== null}
                    disabled={update.isPending}
                    onChange={() =>
                      update.mutate({
                        videoId,
                        platform: p.platform,
                        change: { posted: p.postedAt === null },
                      })
                    }
                  />
                  <PlatformIcon platform={p.platform} decorative />
                  <b>{name}</b>
                </label>
                {/* On a phone the texts to copy have the row below. */}
                {phone && several && takeOff}
                {files.texts
                  .filter((t) => t.platform === p.platform)
                  .map((t) => (
                    <Copy
                      key={t.field}
                      label={`${name} ${t.field}`}
                      text={t.file.text}
                    />
                  ))}
                {!phone && several && (
                  <>
                    <button
                      type="button"
                      className="btn ghost sm icon-only"
                      aria-label={`Give ${name} its own time`}
                      title="Its own day and time"
                      aria-expanded={own === p.platform}
                      onClick={() =>
                        setOwn(own === p.platform ? undefined : p.platform)
                      }
                    >
                      <Icon name="clock" size={12} />
                    </button>
                    {takeOff}
                  </>
                )}
                {own === p.platform && !p.postedAt && (
                  <WhenForm
                    at={at}
                    what={` on ${name}`}
                    action={`Move ${name}`}
                    pending={plan.isPending}
                    onPlan={(to) => {
                      setOwn(undefined);
                      move([p.platform], to);
                    }}
                  />
                )}
                {p.postedAt && (
                  <LinkField
                    key={p.link}
                    post={p}
                    onSave={(link) =>
                      update.mutate({
                        videoId,
                        platform: p.platform,
                        change: { link },
                      })
                    }
                  />
                )}
              </li>
            );
          })}
        </ul>
      </section>
      {missing.length > 0 && (
        <div className="actions">
          <span className="muted">Also on</span>
          {missing.map((p) => (
            <button
              key={p}
              type="button"
              className="btn sm"
              disabled={plan.isPending}
              onClick={() =>
                plan.mutate({
                  videoId,
                  platforms: [p],
                  plannedAt: at.toISOString(),
                })
              }
            >
              <Icon name="plus" size={12} />
              <PlatformIcon platform={p} decorative />
              {PLATFORM_LABELS[p]}
            </button>
          ))}
        </div>
      )}
      {otherTimes}
      {left.length > 0 && (
        <button
          type="button"
          className="btn ghost sm cal-remove"
          disabled={plan.isPending}
          onClick={() => move(left, null)}
        >
          Remove from the calendar
        </button>
      )}
    </>
  );
  return onClose ? (
    <Sheet
      title="Post"
      className={phone ? "phone-cal-sheet phone-cal-post" : "cal-post"}
      light={false}
      onClose={onClose}
    >
      {status}
      {body}
    </Sheet>
  ) : (
    <>
      <div className="card-head">
        <h2>{outing.hand ? "Post" : "The Studio posts it"}</h2>
        <div className="actions">{status}</div>
      </div>
      <div className="card-body">{body}</div>
    </>
  );
}

function ReadyPanel({
  video,
  channel,
  slot,
  next,
  why,
  now,
  planning: { plan, schedule },
  onPlanned,
  onClose,
}: {
  video: Ready;
  channel: ChannelSummary | undefined;
  slot: Date;
  /** The next free hours of its channel. */
  next: readonly string[];
  why: string | undefined;
  now: number;
  planning: Planning;
  onPlanned: OnPlanned;
  /** As of the post's. */
  onClose?: () => void;
}) {
  const onPlan = (to: Date) =>
    schedule(video.videoId, video.platforms, to, undefined, () =>
      onPlanned(video.videoId, video.platforms[0]!, to),
    );
  const body = (
    <>
      <VideoHead video={video} channel={channel} />
      {why && <p className="muted">{why}</p>}
      {channel && video.platforms.length > 0 && (
        <>
          <p className="muted">On {names(video.platforms)}.</p>
          {next.length > 0 ? (
            <MoveForm
              at={slot}
              next={next}
              action="Plan it"
              pending={plan.isPending}
              now={now}
              onMove={onPlan}
            />
          ) : (
            <WhenForm
              at={slot}
              what=""
              action="Plan it"
              always
              pending={plan.isPending}
              onPlan={onPlan}
            />
          )}
        </>
      )}
    </>
  );
  return onClose ? (
    <Sheet
      title="Without a date"
      className="cal-post"
      light={false}
      onClose={onClose}
    >
      {body}
    </Sheet>
  ) : (
    <>
      <div className="card-head">
        <h2>Without a date</h2>
      </div>
      <div className="card-body">{body}</div>
    </>
  );
}

function PostCard({
  outing: o,
  channel,
  chosen,
  now,
  posting,
  onPick,
  list,
}: {
  outing: Outing;
  channel: ChannelSummary | undefined;
  chosen: boolean;
  now: number;
  posting: Posting;
  onPick: () => void;
  /** In the list no day is beside another: nothing to drag it to. */
  list: boolean;
}) {
  const its = o.hand ? undefined : phaseOfOuting(o, posting, now);
  const { tone, text } = its ?? stateOf(o, now);
  const look = its
    ? `${its.phase}${its.blocked ? " blocked" : ""}`
    : `${stateOf(o, now).state}${posting.active ? " by-hand" : ""}`;
  const picture = useAssetUrl(thumbnailOf(o.posts[0]!) ?? undefined);
  return (
    <button
      type="button"
      className={`post-card ${look}`}
      aria-pressed={chosen}
      draggable={!list && toPost(o).length > 0}
      style={{ "--ch": channel?.palette.accent } as CSSProperties}
      onDragStart={list ? undefined : (e) => drag(e, o.videoId, toPost(o))}
      onClick={onPick}
    >
      {picture.data && <img src={picture.data} alt="" draggable={false} />}
      <span className="post-card-top">
        <time className="mono" dateTime={o.at.toISOString()}>
          {timeOf(o.at)}
        </time>
        <span
          className="platforms"
          role="img"
          aria-label={names(o.posts.map((p) => p.platform))}
        >
          {o.posts.map((p) => (
            <span
              key={p.platform}
              className={
                p.postedAt
                  ? "out"
                  : p.obstacle || ["ask", "failed"].includes(p.state)
                    ? "off"
                    : undefined
              }
              title={`${PLATFORM_LABELS[p.platform]}${p.postedAt ? ": posted" : p.obstacle ? ": not ready" : ""}`}
            >
              <PlatformIcon platform={p.platform} decorative size={11} />
            </span>
          ))}
        </span>
      </span>
      <b className="two-lines" title={o.title}>
        {o.title}
      </b>
      <small className="two-lines" title={channel?.name}>
        {channel?.name}
      </small>
      <span className={`status status-${tone}`}>{text}</span>
    </button>
  );
}

function Day({
  day,
  now,
  children,
  onDrop,
}: {
  day: Date;
  now: Date;
  children: React.ReactNode;
  onDrop: (videoId: string, platforms: Platform[]) => void;
}) {
  const [over, setOver] = useState(false);
  const today = dayOf(day) === dayOf(now);
  const past = !today && day < now;
  return (
    <section
      className={`day${today ? " today" : ""}${past ? " past" : ""}${over ? " over" : ""}`}
      aria-label={shortDay(day)}
      onDragOver={(e) => {
        if (!isOurs(e)) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null))
          setOver(false);
      }}
      onDrop={(e) => {
        setOver(false);
        if (!isOurs(e)) return;
        e.preventDefault();
        const { videoId, platforms } = dragged(e);
        onDrop(videoId, platforms);
      }}
    >
      <header>
        <span>{weekday(day)}</span>
        <b>{day.getDate()}</b>
        {today && <span className="today-mark">Today</span>}
      </header>
      <div>{children}</div>
    </section>
  );
}

function ReadyList({
  videos,
  channels,
  chosen,
  list,
  why,
  hasHour,
  onPick,
  onPlan,
}: {
  videos: readonly Ready[];
  channels: Channels;
  chosen: string | undefined;
  /** The days are a list: no day to drag one onto. */
  list: boolean;
  why: (video: Ready) => string | undefined;
  /** Its channel has a free hour, which it then gets. */
  hasHour: (video: Ready) => boolean;
  onPick: (video: Ready) => void;
  onPlan: (video: Ready) => void;
}) {
  const [all, setAll] = useState(false);
  const few = list ? READY_ABOVE_LIST : READY_SHOWN;
  return (
    <section className="cal-ready" aria-label="Finished, without a date">
      <h2>
        Finished, without a date
        {videos.length > 0 && (
          <span className="muted">
            {list
              ? " · press + to plan one"
              : " · drag one onto a day, or click +"}
          </span>
        )}
      </h2>
      {videos.length === 0 ? (
        <p className="muted">
          Nothing waits for a date. A video comes here once you approved its
          pack.
        </p>
      ) : (
        <ul>
          {videos.slice(0, all ? undefined : few).map((v) => {
            const channel = channels.get(v.channelId);
            return (
              <li
                key={v.videoId}
                className={v.videoId === chosen ? "on" : undefined}
                draggable={!list && v.platforms.length > 0}
                onDragStart={(e) => drag(e, v.videoId, v.platforms)}
              >
                <Poster
                  video={{ ...v, coverAssetId: null, durationMs: null }}
                  palette={channel?.palette}
                />
                <button type="button" onClick={() => onPick(v)}>
                  <b className="two-lines" title={v.title}>
                    {v.title}
                  </b>
                  <small className="two-lines" title={channel?.name}>
                    {channel?.name}
                  </small>
                  {why(v) && <small className="wait-why">{why(v)}</small>}
                </button>
                <button
                  type="button"
                  className="btn ghost sm icon-only"
                  aria-label={`Plan ${v.title} on the next free ${hasHour(v) ? "hour" : "day"}`}
                  title={`Plan it on the next free ${hasHour(v) ? "hour" : "day"}`}
                  disabled={!v.platforms.length}
                  onClick={() => onPlan(v)}
                >
                  <Icon name="plus" size={13} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {!all && videos.length > few && (
        <button
          type="button"
          className="btn ghost sm"
          onClick={() => setAll(true)}
        >
          Show all {videos.length}
        </button>
      )}
    </section>
  );
}

export function CalendarPage() {
  const api = useApi();
  const { toast } = useUi();
  const search = route.useSearch();
  const { channel, video, platform } = search;
  const navigate = useNavigate();
  const planning = usePlanning();
  const posting = usePosting();
  const [filling, setFilling] = useState<{ channelId: string; at: Date }>();
  const phone = usePhone();
  const [page, fit] = useFit();
  const list = phone || fit === "list";
  /** The chosen post is a dialog, not a panel beside the week. */
  const over = phone || fit !== "side";
  const [pickedDay, setPickedDay] = useState<{ videoId: string; day: Date }>();
  const ms = useNow();
  const now = new Date(ms);
  const monday = dateOf(search.week) ?? mondayOf(now);
  const today = new Date(new Date(ms).setHours(0, 0, 0, 0));
  const start = dateOf(search.week) ?? today;
  const end = addDays(start, 14);
  const range = {
    from: (phone ? addDays(start, -7) : monday).toISOString(),
    to: (phone ? end : addDays(monday, 7)).toISOString(),
    ...(video ? { videoId: video } : {}),
  };
  // Archived channels too: what was posted there still needs its name.
  const channels = useQuery({
    queryKey: ["channels", "all"],
    queryFn: () => api.channels({ archived: true }),
  });
  const calendar = useQuery({
    queryKey: ["calendar", range],
    queryFn: () => api.calendar(range),
    refetchInterval: REFRESH_MS,
    // The page stays in place while another week loads.
    placeholderData: keepPreviousData,
  });
  const byId: Channels = new Map(channels.data?.map((c) => [c.id, c]));
  const all = outings(calendar.data?.posts ?? []);
  const shown = all.filter((o) => !channel || o.channelId === channel);
  const ready = (calendar.data?.ready ?? []).filter(
    (v) => !channel || v.channelId === channel,
  );
  const free = (calendar.data?.free ?? [])
    .filter((f) => !channel || f.channelId === channel)
    .map((f) => ({ ...f, at: new Date(f.at) }));
  const nextOf = (v: Ready) => posting.of(v.channelId)?.next ?? [];
  const why = (v: Ready) => whyWaiting(v, posting.active);
  const due = shown.filter((o) => o.hand && stateOf(o, ms).state === "due");

  const its = all.filter((o) => o.videoId === video);
  // A reminder names only the video: the post that is due, else the next one.
  const chosen =
    its.find((o) => o.posts.some((p) => p.platform === platform)) ??
    its.find((o) => o.hand && stateOf(o, ms).state === "due") ??
    its.find((o) => o.posts.some((p) => !p.postedAt)) ??
    its[0];
  const toPlan = calendar.data?.ready.find((v) => v.videoId === video);

  const go = (change: CalendarSearch, replace = false) =>
    void navigate({
      to: "/calendar",
      search: { ...(channel ? { channel } : {}), ...change },
      replace,
    });
  const show: OnPlanned = (videoId, platform, at) =>
    go({ week: dayOf(mondayOf(at)), video: videoId, platform });
  const week = search.week ? { week: search.week } : {};
  const close = () => {
    setPickedDay(undefined);
    go(week, true);
  };
  /** A dialog closes once it is done, and the page stays where the post is now. */
  const planned: OnPlanned = over
    ? (_videoId, _platform, at) => {
        setPickedDay(undefined);
        const [from, to] = phone ? [start, end] : [monday, addDays(monday, 7)];
        go(at >= from && at < to ? week : { week: dayOf(mondayOf(at)) }, true);
      }
    : show;
  const pick = (o: Outing) => {
    if (over) go({ ...week, video: o.videoId, platform: o.posts[0]!.platform });
    else show(o.videoId, o.posts[0]!.platform, o.at);
  };
  const pickReady = (v: Ready, day?: Date) => {
    setPickedDay(day ? { videoId: v.videoId, day } : undefined);
    go({ ...week, video: v.videoId });
  };
  /** A free hour of its channel that day, else the usual time. */
  const hourOn = (videoId: string, day: Date) => {
    const its = calendar.data?.ready.find((v) => v.videoId === videoId);
    return (
      free.find(
        (f) => f.channelId === its?.channelId && dayOf(f.at) === dayOf(day),
      )?.at ?? slotOn(day, now)
    );
  };
  const planNext = (v: Ready) =>
    planning.act.mutate(
      { videoId: v.videoId, action: "next", platforms: v.platforms },
      {
        onSuccess: (posts) => {
          const [first] = posts;
          if (first)
            planned(v.videoId, first.platform, new Date(first.plannedAt));
        },
      },
    );
  /** One dragged onto a free hour: only on one of its own channel. */
  const fill = (
    videoId: string,
    platforms: Platform[],
    slot: (typeof free)[number],
  ) => {
    const from = all.find(
      (o) =>
        o.videoId === videoId &&
        o.posts.some((p) => platforms.includes(p.platform)),
    );
    const its = from ?? calendar.data?.ready.find((v) => v.videoId === videoId);
    if (its?.channelId !== slot.channelId)
      return toast({
        kind: "error",
        text: `That hour belongs to ${byId.get(slot.channelId)?.name}`,
        detail: "Drop it on an hour of its own channel",
      });
    planning.schedule(videoId, platforms, slot.at, from?.at ?? null, () =>
      planned(videoId, platforms[0]!, slot.at),
    );
  };
  /** The cards of a day and its free hours, by time. */
  const inDay = (day: Date) =>
    [
      ...shown
        .filter((o) => dayOf(o.at) === dayOf(day))
        .map((o) => ({
          at: o.at,
          card: (
            <PostCard
              key={o.key}
              outing={o}
              channel={byId.get(o.channelId)}
              chosen={o === chosen}
              now={ms}
              posting={posting}
              onPick={() => pick(o)}
              list={list}
            />
          ),
        })),
      ...free
        .filter((f) => dayOf(f.at) === dayOf(day))
        .map((f) => ({
          at: f.at,
          card: (
            <FreeHour
              key={`${f.channelId}@${f.at.toISOString()}`}
              at={f.at}
              channel={byId.get(f.channelId)}
              onFill={() => setFilling(f)}
              {...(!list && {
                drop: {
                  takes: isOurs,
                  onDrop: (e: DragEvent) => {
                    const { videoId, platforms } = dragged(e);
                    fill(videoId, platforms, f);
                  },
                },
              })}
            />
          ),
        })),
    ]
      .sort((a, b) => a.at.getTime() - b.at.getTime())
      .map(({ card }) => card);
  const planOn = (videoId: string, platforms: Platform[], day: Date) => {
    const from = all.find(
      (o) =>
        o.videoId === videoId &&
        o.posts.some((p) => platforms.includes(p.platform)),
    );
    if (from && dayOf(from.at) === dayOf(day)) return;
    // A post that moves to another day keeps its time.
    const at = from
      ? new Date(`${dayOf(day)}T${timeOf(from.at)}`)
      : hourOn(videoId, day);
    planning.schedule(videoId, platforms, at, from?.at ?? null, () =>
      planned(videoId, platforms[0]!, at),
    );
  };

  // Opened from a reminder: the week on screen is the post's.
  const itsWeek =
    chosen &&
    !search.week &&
    (!phone || chosen.at < addDays(start, -7) || chosen.at >= end)
      ? dayOf(mondayOf(chosen.at))
      : undefined;
  useEffect(() => {
    if (itsWeek)
      void navigate({
        to: "/calendar",
        search: (was) => ({ ...was, week: itsWeek }),
        replace: true,
      });
  }, [itsWeek, navigate]);

  const step = (weeks: number) =>
    go({ week: dayOf(addDays(monday, 7 * weeks)) });
  const loaded = calendar.data && channels.data;
  const days = daysFrom(monday, 7);
  // The list begins with today; a week that is over is there as a whole.
  const past =
    dayOf(monday) === dayOf(mondayOf(now)) ? days.filter((d) => d < today) : [];
  const posts = (on: readonly Date[]) => {
    const its = new Set(on.map(dayOf));
    const n = shown.filter((o) => its.has(dayOf(o.at))).length;
    return n === 1 ? "1 post" : `${n} posts`;
  };
  const panel = chosen ? (
    <PostPanel
      key={chosen.key}
      outing={chosen}
      others={its.filter((o) => o !== chosen)}
      channel={byId.get(chosen.channelId)}
      now={ms}
      posting={posting}
      planning={planning}
      onPick={pick}
      onPlanned={planned}
      {...(over && { onClose: close })}
    />
  ) : toPlan ? (
    <ReadyPanel
      key={toPlan.videoId}
      video={toPlan}
      channel={byId.get(toPlan.channelId)}
      slot={
        pickedDay?.videoId === toPlan.videoId
          ? hourOn(toPlan.videoId, pickedDay.day)
          : nextOf(toPlan)[0]
            ? new Date(nextOf(toPlan)[0]!)
            : slotOn(freeDay(monday, all, now), now)
      }
      next={nextOf(toPlan)}
      why={why(toPlan)}
      now={ms}
      planning={planning}
      onPlanned={planned}
      {...(over && { onClose: close })}
    />
  ) : null;
  const fillChannel = filling && byId.get(filling.channelId);
  const readyChannel = toPlan && byId.get(toPlan.channelId);
  const dueBanner = due.length > 0 && (
    <div className="cal-due" role="status">
      <Icon name="bell" />
      <div>
        <b>
          {due.length === 1
            ? "1 video is ready to post"
            : `${due.length} videos are ready to post`}
        </b>
        <span className="two-lines" title={due.map((o) => o.title).join("\n")}>
          {due.map((o) => o.title).join(" · ")}
        </span>
      </div>
      <button type="button" className="btn sm" onClick={() => pick(due[0]!)}>
        Start
      </button>
    </div>
  );
  return (
    <section
      className={phone ? "cal-page phone-cal" : "cal-page"}
      ref={page}
      data-fit={phone ? undefined : fit}
    >
      <PageHead
        title="Calendar"
        actions={phone ? undefined : <ReminderSwitch />}
      >
        {!phone &&
          (posting.active
            ? posting.overview.data?.channels.some((c) =>
                c.accounts.includes("tiktok"),
              )
              ? "Finished videos take the next free hour of their channel."
              : "Finished videos take the next free hour of their channel. TikTok stays with you."
            : "Plan your finished videos. You post them yourself; the Studio reminds you and keeps track.")}
      </PageHead>
      <QueryState
        pending={!loaded}
        shape={list ? "activity" : "calendar"}
        error={calendar.error ?? channels.error}
        retry={() => {
          void calendar.refetch();
          void channels.refetch();
        }}
      />
      {loaded && (
        <>
          <PostingNotes posting={posting} />
          {phone && dueBanner}
          <div className="toolbar">
            {!phone && (
              <div className="actions" role="group" aria-label="Week">
                <button
                  type="button"
                  className="btn sm icon-only"
                  aria-label="Previous week"
                  onClick={() => step(-1)}
                >
                  <Icon name="chevronLeft" size={13} />
                </button>
                <b className="week-label" aria-live="polite">
                  {weekLabel(monday)}
                </b>
                <button
                  type="button"
                  className="btn sm icon-only"
                  aria-label="Next week"
                  onClick={() => step(1)}
                >
                  <Icon name="chevron" size={13} />
                </button>
                {dayOf(monday) !== dayOf(mondayOf(now)) && (
                  <button
                    type="button"
                    className="btn ghost sm"
                    onClick={() => go({})}
                  >
                    This week
                  </button>
                )}
              </div>
            )}
            {!phone && (posting.active || free.length > 0) && <Legend />}
            <div className="actions">
              <select
                className="input"
                name="channel"
                aria-label="Channel"
                value={channel ?? ""}
                onChange={(e) =>
                  void navigate({
                    to: "/calendar",
                    search: {
                      ...(search.week ? { week: search.week } : {}),
                      ...(e.target.value ? { channel: e.target.value } : {}),
                    },
                  })
                }
              >
                <option value="">All channels</option>
                {channels.data.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
          {phone ? (
            <>
              <PhoneReadyList
                videos={ready}
                channels={byId}
                why={why}
                onPlan={pickReady}
              />
              {(posting.active || free.length > 0) && <Legend />}
              <DayList
                days={daysFrom(start, 14)}
                earlier={daysFrom(addDays(start, -7), 7)}
                more="The last 7 days"
                less="Hide the last 7 days"
                today={today}
                videos={ready}
                onPlan={pickReady}
                {...(dayOf(start) !== dayOf(today) && {
                  onToday: () => go({}),
                })}
                postsOn={inDay}
              />
              <ReminderSwitch />
              {chosen ? (
                panel
              ) : video && toPlan && readyChannel ? (
                <PhonePlanSheet
                  key={video}
                  title="Plan this video"
                  video={<VideoHead video={toPlan} channel={readyChannel} />}
                  at={
                    pickedDay?.videoId === video
                      ? hourOn(video, pickedDay.day)
                      : nextOf(toPlan)[0]
                        ? new Date(nextOf(toPlan)[0]!)
                        : slotOn(freeDay(mondayOf(start), all, now), now)
                  }
                  today={today}
                  now={ms}
                  platforms={toPlan.platforms}
                  pending={planning.plan.isPending}
                  onClose={close}
                  onPlan={(at, platforms) =>
                    planning.schedule(video, platforms, at, null, () =>
                      planned(video, platforms[0]!, at),
                    )
                  }
                />
              ) : null}
            </>
          ) : (
            <>
              {dueBanner}
              <ReadyList
                videos={ready}
                channels={byId}
                chosen={video}
                list={list}
                why={why}
                hasHour={(v) => nextOf(v).length > 0}
                onPick={(v) => go({ week: dayOf(monday), video: v.videoId })}
                onPlan={(v) =>
                  nextOf(v).length > 0
                    ? planNext(v)
                    : planOn(v.videoId, v.platforms, freeDay(monday, all, now))
                }
              />
              {list ? (
                <DayList
                  days={days.filter((d) => !past.includes(d))}
                  earlier={past}
                  more={`Earlier this week: ${posts(past)}`}
                  less="Hide earlier this week"
                  today={today}
                  videos={ready}
                  onPlan={pickReady}
                  postsOn={inDay}
                />
              ) : (
                <div className="cal-cols">
                  <div className="week">
                    {days.map((day) => (
                      <Day
                        key={dayOf(day)}
                        day={day}
                        now={now}
                        onDrop={(videoId, platforms) =>
                          planOn(videoId, platforms, day)
                        }
                      >
                        {inDay(day)}
                      </Day>
                    ))}
                  </div>
                  {!over && (
                    <aside
                      className="card cal-side"
                      aria-label="The chosen post"
                    >
                      {panel ?? (
                        <p className="card-note">
                          Choose a post, or drag a finished video onto a day.
                        </p>
                      )}
                    </aside>
                  )}
                </div>
              )}
              {over && panel}
            </>
          )}
          {fillChannel && filling && (
            <FillHour
              at={filling.at}
              channel={fillChannel}
              videos={ready}
              pending={planning.plan.isPending}
              onClose={() => setFilling(undefined)}
              onFill={(v) =>
                planning.schedule(
                  v.videoId,
                  v.platforms,
                  filling.at,
                  null,
                  () => {
                    setFilling(undefined);
                    planned(v.videoId, v.platforms[0]!, filling.at);
                  },
                )
              }
            />
          )}
        </>
      )}
    </section>
  );
}
