import {
  PLATFORM_LABELS,
  Platform,
  postTexts,
  type Calendar,
  type CalendarPost,
  type ChannelSummary,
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
} from "./calendar-week.js";
import { useCopy } from "./copy.js";
import { Icon, type IconName } from "./icons.js";
import { REFRESH_MS, useNow } from "./live.js";
import { usePhone } from "./phone.js";
import { PhoneDays, PhonePlanSheet, PhoneReadyList } from "./phone-calendar.js";
import { thumbnailOf } from "./thumbnail-video.js";
import { PackGone, packOf, usePackUrls } from "./publish-pack.js";
import { Sheet } from "./sheet.js";
import { QueryState } from "./status.js";
import { PageHead, useUi } from "./ui.js";
import { ChannelTag, Poster } from "./video-parts.js";

// The calendar of the videos posted by hand (PRD FR-CA-1 to FR-CA-3): the
// finished videos on top, the week in the middle, the chosen post on the right.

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

const PLATFORM_ICONS: Record<Platform, IconName> = {
  instagram: "instagram",
  facebook: "facebook",
  tiktok: "tiktok",
  youtube_shorts: "youtube",
};

/** The finished videos on screen before "Show all". */
const READY_SHOWN = 6;

type Ready = Calendar["ready"][number];
type Channels = ReadonlyMap<string, ChannelSummary>;
type Change = { videoId: string } & PostPlan;

const names = (platforms: readonly Platform[]) =>
  platforms.map((p) => PLATFORM_LABELS[p]).join(", ");
const toPost = (o: Outing) =>
  o.posts.filter((p) => !p.postedAt).map((p) => p.platform);

/** What is dragged: a finished video, or the posts of a card that are not out yet. */
const DRAG_TYPE = "application/x-studio-post";
function drag(e: DragEvent, videoId: string, platforms: readonly Platform[]) {
  e.dataTransfer.setData(DRAG_TYPE, JSON.stringify({ videoId, platforms }));
  e.dataTransfer.effectAllowed = "move";
}

/** Every change of the calendar, with its message. */
function usePlanning() {
  const api = useApi();
  const { toast } = useUi();
  const queryClient = useQueryClient();
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ["calendar"] }),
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
  return { plan, schedule, update };
}
type Planning = ReturnType<typeof usePlanning>;
/** Shows the post where it is now. */
type OnPlanned = (videoId: string, platform: Platform, at: Date) => void;

/** FR-CA-2: whether Telegram says that a post is due. The bell always does. */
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
        text: "The reminder did not change",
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
          Telegram reminder
          <button
            type="button"
            role="switch"
            className="switch"
            aria-label="Telegram reminder"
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
        placeholder="Paste the link (optional)"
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
function useFiles(videoId: string) {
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
  planning: { plan, schedule, update },
  onPick,
  onPlanned,
  phoneClose,
}: {
  outing: Outing;
  /** The same video at other times. */
  others: readonly Outing[];
  channel: ChannelSummary | undefined;
  now: number;
  planning: Planning;
  onPick: (outing: Outing) => void;
  onPlanned: OnPlanned;
  phoneClose?: () => void;
}) {
  const { videoId, at, posts } = outing;
  const files = useFiles(videoId);
  const [own, setOwn] = useState<Platform>();
  const [moving, setMoving] = useState(false);
  const phone = phoneClose !== undefined;
  const state = stateOf(outing, now);
  const left = toPost(outing);
  const elsewhere = new Set(
    others.flatMap((o) => o.posts).map((p) => p.platform),
  );
  const missing = (channel?.platforms ?? []).filter(
    (p) => !elsewhere.has(p) && !posts.some((q) => q.platform === p),
  );
  const move = (platforms: Platform[], to: Date | null) =>
    schedule(videoId, platforms, to, at, () => {
      if (to) onPlanned(videoId, platforms[0]!, to);
      else phoneClose?.();
    });
  const head = <VideoHead video={outing} channel={channel} />;
  const status = (
    <span className={`status status-${state.tone}`}>{state.text}</span>
  );
  if (phone && moving && left.length > 0) {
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
  const body = (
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
                  <Icon name={PLATFORM_ICONS[p.platform]} />
                  <b>{name}</b>
                </label>
                {files.texts
                  .filter((t) => t.platform === p.platform)
                  .map((t) => (
                    <Copy
                      key={t.field}
                      label={`${name} ${t.field}`}
                      text={t.file.text}
                    />
                  ))}
                {!phone && !p.postedAt && posts.length > 1 && (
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
              {PLATFORM_LABELS[p]}
            </button>
          ))}
        </div>
      )}
      {others.map((o) => (
        <button
          key={o.key}
          type="button"
          className="btn ghost sm cal-other"
          onClick={() => onPick(o)}
        >
          {names(o.posts.map((p) => p.platform))}: {shortDay(o.at)},{" "}
          {timeOf(o.at)}
        </button>
      ))}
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
  return phoneClose ? (
    <Sheet
      title="Post"
      className="phone-cal-sheet phone-cal-post"
      light={false}
      onClose={phoneClose}
    >
      {status}
      {body}
    </Sheet>
  ) : (
    <>
      <div className="card-head">
        <h2>Post</h2>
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
  planning: { plan, schedule },
  onPlanned,
}: {
  video: Ready;
  channel: ChannelSummary | undefined;
  slot: Date;
  planning: Planning;
  onPlanned: OnPlanned;
}) {
  return (
    <>
      <div className="card-head">
        <h2>Not planned yet</h2>
      </div>
      <div className="card-body">
        <VideoHead video={video} channel={channel} />
        {channel && (
          <>
            <p className="muted">On {names(channel.platforms)}.</p>
            <WhenForm
              at={slot}
              what=""
              action="Plan it"
              always
              pending={plan.isPending}
              onPlan={(to) =>
                schedule(video.videoId, channel.platforms, to, undefined, () =>
                  onPlanned(video.videoId, channel.platforms[0]!, to),
                )
              }
            />
          </>
        )}
      </div>
    </>
  );
}

function PostCard({
  outing: o,
  channel,
  chosen,
  now,
  onPick,
  phone = false,
}: {
  outing: Outing;
  channel: ChannelSummary | undefined;
  chosen: boolean;
  now: number;
  onPick: () => void;
  phone?: boolean;
}) {
  const { state, tone, text } = stateOf(o, now);
  const picture = useAssetUrl(thumbnailOf(o.posts[0]!) ?? undefined);
  return (
    <button
      type="button"
      className={`post-card ${state}`}
      aria-pressed={chosen}
      draggable={!phone && state !== "posted"}
      style={{ "--ch": channel?.palette.accent } as CSSProperties}
      onDragStart={phone ? undefined : (e) => drag(e, o.videoId, toPost(o))}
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
              className={p.postedAt ? "out" : undefined}
              title={`${PLATFORM_LABELS[p.platform]}${p.postedAt ? ": posted" : ""}`}
            >
              <Icon name={PLATFORM_ICONS[p.platform]} size={11} />
            </span>
          ))}
        </span>
      </span>
      <b>{o.title}</b>
      <small>{channel?.name}</small>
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
  const ours = (e: DragEvent) => e.dataTransfer.types.includes(DRAG_TYPE);
  return (
    <section
      className={`day${today ? " today" : ""}${past ? " past" : ""}${over ? " over" : ""}`}
      aria-label={shortDay(day)}
      onDragOver={(e) => {
        if (!ours(e)) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null))
          setOver(false);
      }}
      onDrop={(e) => {
        setOver(false);
        if (!ours(e)) return;
        e.preventDefault();
        const { videoId, platforms } = JSON.parse(
          e.dataTransfer.getData(DRAG_TYPE),
        ) as { videoId: string; platforms: Platform[] };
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
  onPick,
  onPlan,
}: {
  videos: readonly Ready[];
  channels: Channels;
  chosen: string | undefined;
  onPick: (video: Ready) => void;
  onPlan: (video: Ready) => void;
}) {
  const [all, setAll] = useState(false);
  return (
    <section className="cal-ready" aria-label="Finished, not planned yet">
      <h2>
        Finished, not planned yet
        {videos.length > 0 && (
          <span className="muted"> · drag one onto a day, or click +</span>
        )}
      </h2>
      {videos.length === 0 ? (
        <p className="muted">
          Nothing waits for a date. A video comes here once you approved its
          pack.
        </p>
      ) : (
        <ul>
          {videos.slice(0, all ? undefined : READY_SHOWN).map((v) => {
            const channel = channels.get(v.channelId);
            return (
              <li
                key={v.videoId}
                className={v.videoId === chosen ? "on" : undefined}
                draggable={channel !== undefined}
                onDragStart={(e) => drag(e, v.videoId, channel!.platforms)}
              >
                <Poster
                  video={{ ...v, coverAssetId: null, durationMs: null }}
                  palette={channel?.palette}
                />
                <button type="button" onClick={() => onPick(v)}>
                  <b>{v.title}</b>
                  <small>{channel?.name}</small>
                </button>
                <button
                  type="button"
                  className="btn ghost sm icon-only"
                  aria-label={`Plan ${v.title} on the next free day`}
                  title="Plan it on the next free day"
                  disabled={!channel}
                  onClick={() => onPlan(v)}
                >
                  <Icon name="plus" size={13} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {!all && videos.length > READY_SHOWN && (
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
  const search = route.useSearch();
  const { channel, video, platform } = search;
  const navigate = useNavigate();
  const planning = usePlanning();
  const phone = usePhone();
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
  const due = shown.filter((o) => stateOf(o, ms).state === "due");

  const its = all.filter((o) => o.videoId === video);
  // A reminder names only the video: the post that is due, else the next one.
  const chosen =
    its.find((o) => o.posts.some((p) => p.platform === platform)) ??
    its.find((o) => stateOf(o, ms).state === "due") ??
    its.find((o) => stateOf(o, ms).state === "planned") ??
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
  const closePhone = () => {
    setPickedDay(undefined);
    go(week, true);
  };
  const showOnPhone: OnPlanned = (_videoId, _platform, at) => {
    setPickedDay(undefined);
    go(at >= start && at < end ? week : { week: dayOf(mondayOf(at)) }, true);
  };
  const pick = (o: Outing) => {
    if (phone)
      go({ ...week, video: o.videoId, platform: o.posts[0]!.platform });
    else show(o.videoId, o.posts[0]!.platform, o.at);
  };
  const pickReady = (v: Ready, day?: Date) => {
    setPickedDay(day ? { videoId: v.videoId, day } : undefined);
    go({ ...week, video: v.videoId });
  };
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
      : slotOn(day, now);
    planning.schedule(videoId, platforms, at, from?.at ?? null, () =>
      show(videoId, platforms[0]!, at),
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
        <span>{due.map((o) => o.title).join(" · ")}</span>
      </div>
      <button type="button" className="btn sm" onClick={() => pick(due[0]!)}>
        Start
      </button>
    </div>
  );
  return (
    <section className={phone ? "cal-page phone-cal" : "cal-page"}>
      <PageHead
        title="Calendar"
        actions={phone ? undefined : <ReminderSwitch />}
      >
        {!phone &&
          "Plan your finished videos. You post them yourself; the Studio reminds you and keeps track."}
      </PageHead>
      <QueryState
        pending={!loaded}
        shape="calendar"
        error={calendar.error ?? channels.error}
        retry={() => {
          void calendar.refetch();
          void channels.refetch();
        }}
      />
      {loaded && (
        <>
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
                onPlan={pickReady}
              />
              <PhoneDays
                start={start}
                today={today}
                videos={ready}
                onPlan={pickReady}
                onToday={() => go({})}
                postsOn={(day) =>
                  shown
                    .filter((o) => dayOf(o.at) === dayOf(day))
                    .map((o) => (
                      <PostCard
                        key={o.key}
                        outing={o}
                        channel={byId.get(o.channelId)}
                        chosen={o === chosen}
                        now={ms}
                        onPick={() => pick(o)}
                        phone
                      />
                    ))
                }
              />
              <ReminderSwitch />
              {video && chosen ? (
                <PostPanel
                  key={chosen.key}
                  outing={chosen}
                  others={its.filter((o) => o !== chosen)}
                  channel={byId.get(chosen.channelId)}
                  now={ms}
                  planning={planning}
                  onPick={pick}
                  onPlanned={showOnPhone}
                  phoneClose={closePhone}
                />
              ) : video && toPlan && readyChannel ? (
                <PhonePlanSheet
                  key={video}
                  title="Plan this video"
                  video={<VideoHead video={toPlan} channel={readyChannel} />}
                  at={slotOn(
                    pickedDay?.videoId === video
                      ? pickedDay.day
                      : freeDay(mondayOf(start), all, now),
                    now,
                  )}
                  today={today}
                  now={ms}
                  platforms={readyChannel.platforms}
                  pending={planning.plan.isPending}
                  onClose={closePhone}
                  onPlan={(at, platforms) =>
                    planning.schedule(video, platforms, at, null, () =>
                      showOnPhone(video, platforms[0]!, at),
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
                onPick={(v) => go({ week: dayOf(monday), video: v.videoId })}
                onPlan={(v) =>
                  planOn(
                    v.videoId,
                    byId.get(v.channelId)!.platforms,
                    freeDay(monday, all, now),
                  )
                }
              />
              <div className="cal-cols">
                <div className="week">
                  {Array.from({ length: 7 }, (_, i) => addDays(monday, i)).map(
                    (day) => (
                      <Day
                        key={dayOf(day)}
                        day={day}
                        now={now}
                        onDrop={(videoId, platforms) =>
                          planOn(videoId, platforms, day)
                        }
                      >
                        {shown
                          .filter((o) => dayOf(o.at) === dayOf(day))
                          .map((o) => (
                            <PostCard
                              key={o.key}
                              outing={o}
                              channel={byId.get(o.channelId)}
                              chosen={o === chosen}
                              now={ms}
                              onPick={() => pick(o)}
                            />
                          ))}
                      </Day>
                    ),
                  )}
                </div>
                <aside className="card cal-side" aria-label="The chosen post">
                  {chosen ? (
                    <PostPanel
                      key={chosen.key}
                      outing={chosen}
                      others={its.filter((o) => o !== chosen)}
                      channel={byId.get(chosen.channelId)}
                      now={ms}
                      planning={planning}
                      onPick={pick}
                      onPlanned={show}
                    />
                  ) : toPlan ? (
                    <ReadyPanel
                      key={toPlan.videoId}
                      video={toPlan}
                      channel={byId.get(toPlan.channelId)}
                      slot={slotOn(freeDay(monday, all, now), now)}
                      planning={planning}
                      onPlanned={show}
                    />
                  ) : (
                    <p className="card-note">
                      Choose a post, or drag a finished video onto a day.
                    </p>
                  )}
                </aside>
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}
