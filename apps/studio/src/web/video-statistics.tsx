import {
  composeStoryboard,
  ENOUGH_VIDEOS,
  FinalInput,
  FinalOutput,
  FIRST_COMPARISON,
  timesOf,
  type PostingPlatform,
  type PostNumbers,
  type VideoDetail,
  type VideoNumbers,
} from "@media/schema";
import { resolveScene } from "@media/scenes";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
} from "react";
import { useChannelAccounts } from "./channel-accounts.js";
import { useApi } from "./api.js";
import { useAssetUrl } from "./assets.js";
import { LineChart } from "./chart.js";
import { Icon } from "./icons.js";
import { moment } from "./live.js";
import { usePhone } from "./phone.js";
import {
  againstUsual,
  AsTable,
  Card,
  count,
  DAY,
  dayOn,
  EARLY_MS,
  Key,
  nameOf,
  Nope,
  NUMBERS_REFRESH_MS,
  NumbersTable,
  PLATFORMS,
  ProblemNote,
  Tile,
  times,
} from "./statistics-parts.js";
import { QueryState } from "./status.js";
import { sceneName } from "./step-views.js";
import { EmptyState } from "./ui.js";

// How a video does (PRD FR-ST-2): one sentence first, then where its viewers
// leave, scene by scene, and all that the platforms tell. Loaded only here: the
// scenes start where the scene library puts them, as in the film.

type Post = VideoNumbers[number];

export function VideoStatistics({
  video,
  channelName,
  sample,
}: {
  video: VideoDetail;
  channelName: string;
  sample: boolean;
}) {
  const api = useApi();
  const numbers = useQuery({
    queryKey: ["numbers", "video", video.id],
    queryFn: () => api.videoNumbers(video.id),
    refetchInterval: NUMBERS_REFRESH_MS,
    enabled: !sample,
  });
  const accounts = useChannelAccounts(
    video.channelId,
    !sample && numbers.data?.length === 0,
  );
  if (sample)
    return (
      <EmptyState icon="chart" title="No numbers in the sample">
        This video is made up, so nobody has watched it. Your own videos show
        here how they do.
      </EmptyState>
    );
  if (!numbers.data)
    return (
      <QueryState
        pending={numbers.isPending}
        shape="statistics"
        error={numbers.error}
        retry={numbers.refetch}
      />
    );
  const posts = PLATFORMS.flatMap((platform) =>
    numbers.data.filter((p) => p.platform === platform),
  );
  if (posts.length === 0)
    return (
      <EmptyState
        icon="chart"
        title="Nothing to measure yet"
        action={
          <Link
            className="btn primary"
            to="/calendar"
            search={{ video: video.id }}
          >
            See when it goes out
          </Link>
        }
      >
        The numbers come once the video is online and its account is connected.
        The first two days say little; after a week you can compare it.
        {accounts?.platforms.includes("tiktok") &&
          !accounts.accounts.some((a) => a.platform === "tiktok") &&
          " There is no TikTok account, so there are none from there."}
      </EmptyState>
    );
  return <Numbers video={video} posts={posts} channelName={channelName} />;
}

/** TikTok is read for 30 days, and then not any more (ADR-M33). */
const isLast = (p: Post) => p.platform === "tiktok" && !!p.numbers?.final;
const ageOf = (p: Post, now: number) => now - Date.parse(p.postedAt);
const listed = (names: readonly string[]) =>
  names.length < 2
    ? names.join("")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** The one sentence, and what it stands on. */
export function verdictOf(
  posts: readonly Post[],
  now: number,
): { title: string; text: string } {
  const read = posts.filter((p) => p.numbers);
  const oldest = Math.max(...posts.map((p) => ageOf(p, now)));
  if (oldest < EARLY_MS) {
    const hours = Math.floor(oldest / 3_600_000);
    return {
      title: "Too early to say",
      text: `Online for ${hours < 1 ? "less than an hour" : `${hours} ${hours === 1 ? "hour" : "hours"}`}. In the first two days the numbers jump around, and Instagram can be two days late. Look again on ${dayOn(new Date(now - oldest + EARLY_MS).toISOString())}.`,
    };
  }
  const since = `Online since ${dayOn(new Date(now - oldest).toISOString())}.`;
  if (read.length === 0)
    return {
      title: "No numbers yet",
      text: posts.every((p) => p.problem)
        ? `${since} The Studio cannot read its numbers: below is what is missing.`
        : `${since} The Studio has not read its numbers yet.`,
    };
  const compared = posts.flatMap((p) =>
    p.compared ? [{ ...p.compared, platform: p.platform }] : [],
  );
  const k = timesOf(posts);
  if (k === undefined) {
    const most = Math.max(...posts.map((p) => p.measured));
    return most < FIRST_COMPARISON
      ? {
          title: "Too few videos to compare it with",
          text: `${since} A first comparison comes from about ${FIRST_COMPARISON} videos; ${most} ${most === 1 ? "has" : "have"} numbers from their first days.`,
        }
      : {
          title: "It cannot be compared",
          text: `${since} The Studio did not read its views in its first days, as it did for the others.`,
        };
  }
  const more = compared.filter((c) => c.times >= 1.5);
  const fewer = compared.filter((c) => c.times <= 1 / 1.5);
  const names = (c: typeof compared) =>
    listed(c.map((x) => nameOf(x.platform)));
  const best = compared.every((c) => c.above < c.of / 10);
  const title =
    more.length && fewer.length
      ? `More views than usual on ${names(more)}, fewer on ${names(fewer)}`
      : k >= 1.5
        ? `${best ? "One of your best" : "More views than usual"}: about ${times(k)} the usual`
        : k <= 1 / 1.5
          ? `Fewer views than usual: about ${times(k)} the usual`
          : "About as many views as usual";
  const ages = [...new Set(compared.map((c) => c.days))].sort((a, b) => a - b);
  const of = Math.max(...compared.map((c) => c.of));
  return {
    title,
    text: `${since} Compared after ${listed(ages.map(String))} days with the video in the middle of ${of}, at the same age.${of < ENOUGH_VIDEOS ? " With so few videos, most differences are still luck." : ""}`,
  };
}

function Numbers({
  video,
  posts,
  channelName,
}: {
  video: VideoDetail;
  posts: readonly Post[];
  channelName: string;
}) {
  const now = Date.now();
  const verdict = verdictOf(posts, now);
  const early = posts.every((p) => ageOf(p, now) < EARLY_MS);
  const read = posts.filter((p) => p.numbers);
  return (
    <div className="statistics">
      <div className="verdict">
        <h2>{verdict.title}</h2>
        <p>{verdict.text}</p>
      </div>
      <div className="tiles">
        {PLATFORMS.map((platform) => {
          const post = posts.find((p) => p.platform === platform);
          if (platform === "tiktok" && !post) return null;
          return (
            <Tile
              key={platform}
              platform={platform}
              value={post?.numbers?.views ?? null}
            >
              {post ? tileText(post, now) : "not online there"}
            </Tile>
          );
        })}
      </div>
      <p className="hint">
        Each platform counts a view in its own way, so the Studio does not add
        them up.
      </p>
      {posts.map(
        (p) =>
          p.problem &&
          // An account that is lost later takes nothing from the last count.
          (!isLast(p) || p.problem === "gone") && (
            <ProblemNote
              key={p.platform}
              platform={p.platform}
              problem={p.problem}
              readAt={p.readAt}
              channelId={video.channelId}
              videoId={video.id}
            />
          ),
      )}
      {early ? (
        <Later
          channelName={channelName}
          curve={posts.some((p) => p.platform !== "tiktok")}
        />
      ) : (
        read.length > 0 && (
          <>
            <WhereTheyLeave video={video} posts={posts} />
            <div className="stat-cols">
              <FirstSeconds
                post={posts.find((p) => p.platform === "instagram")}
              />
              <Everything video={video} posts={read} />
            </div>
          </>
        )
      )}
    </div>
  );
}

function tileText(post: Post, now: number): string {
  const { numbers, compared, older, readAt, problem } = post;
  if (!numbers || numbers.views === null)
    return problem
      ? "no number"
      : numbers?.final
        ? "views not given"
        : `no number yet; it can take ${post.platform === "tiktok" ? "a day" : "2 days"}`;
  const last = isLast(post);
  const from = older.views ?? (problem && !last ? readAt : null);
  const views = from ? `views on ${dayOn(from)}` : "views";
  const usual = compared ? ` · ${againstUsual(compared)}` : "";
  if (last) return `${views}${usual} · Final count at 30 days`;
  if (compared) return views + usual;
  return ageOf(post, now) < EARLY_MS ? `${views} so far, still moving` : views;
}

const Later = ({
  channelName,
  curve,
}: {
  channelName: string;
  /** It is on a platform that can tell where viewers leave. */
  curve: boolean;
}) => (
  <Card title="What comes later">
    <ul className="stat-list">
      <li>
        <Icon name="clock" size={15} />
        <div>
          <b>After 2 days</b>
          Views, watch time, likes, comments, shares.
        </div>
      </li>
      <li>
        <Icon name="chart" size={15} />
        <div>
          <b>After about a week</b>
          {curve ? "Where viewers leave, scene by scene, and how" : "How"} it
          compares with the other videos of {channelName}.
        </div>
      </li>
    </ul>
  </Card>
);

// ── Where viewers leave ──

export interface FilmScene {
  startMs: number;
  endMs: number;
  name: string;
  said: string;
}

/** The film as it was rendered: its length, its file, and when each scene is on screen. */
export function filmOf(video: VideoDetail) {
  const step = video.steps
    .filter((s) => s.kind === "final" && s.status === "approved")
    .sort((a, b) => b.version - a.version)[0];
  const final = FinalOutput.safeParse(step?.output).data;
  if (!final) return undefined;
  const input = FinalInput.safeParse(step!.input).data;
  const scenes: FilmScene[] = input
    ? composeStoryboard(
        input.plan,
        input.script,
        input.voice,
        resolveScene,
      ).storyboard.scenes.map(({ scene, startMs, endMs }) => ({
        startMs,
        endMs,
        name: sceneName(scene),
        said: input.voice.words
          .filter((w) => w.startMs >= startMs && w.startMs < endMs)
          .map((w) => w.text)
          .join(" "),
      }))
    : [];
  return { durationMs: final.durationMs, assetId: final.videoAssetId, scenes };
}

/** Of 100 viewers, how many still watch at `share` of the film: the steps are even. */
export function stillAt(watching: readonly number[], share: number): number {
  const at = Math.min(1, Math.max(0, share)) * (watching.length - 1);
  const i = Math.floor(at);
  const from = watching[i]!;
  return 100 * (from + ((watching[i + 1] ?? from) - from) * (at - i));
}

function WhereTheyLeave({
  video,
  posts,
}: {
  video: VideoDetail;
  posts: readonly Post[];
}) {
  const film = useMemo(() => filmOf(video), [video]);
  // The prototype's order: YouTube tells the most.
  const curves = (["youtube_shorts", "facebook"] as const).flatMap(
    (platform) => {
      const post = posts.find((p) => p.platform === platform);
      const watching = post?.numbers?.watching;
      return watching && watching.length > 1
        ? [{ platform, watching, from: post!.older.watching }]
        : [];
    },
  );
  const onTikTok = posts.some((p) => p.platform === "tiktok");
  return (
    <Card title="Where viewers leave">
      {curves.length > 0 ? (
        <Leaving film={film} curves={curves} />
      ) : (
        posts.some((p) => p.platform !== "tiktok") && (
          <p>
            No platform has told it yet. Facebook and YouTube tell it, often
            some days later; Instagram tells only the first 3 seconds.
          </p>
        )
      )}
      {onTikTok && (
        <p>TikTok does not give this here. See it in the TikTok app.</p>
      )}
    </Card>
  );
}

type Curve = {
  platform: PostingPlatform;
  watching: readonly number[];
  from: string | undefined;
};

/** "14 of 100 left"; more can watch than before, where a part is seen again. */
const lossText = (loss: number) =>
  Math.round(loss) >= 0 ? `${Math.round(loss)}` : `+${-Math.round(loss)}`;

function Leaving({
  film,
  curves,
}: {
  film: ReturnType<typeof filmOf>;
  curves: readonly Curve[];
}) {
  const [at, setAt] = useState(0);
  // Without the film's length there are no seconds, only parts of it.
  const seconds = film ? Math.max(1, Math.round(film.durationMs / 1000)) : 100;
  const share = (ms: number) => ms / (film?.durationMs ?? 1);
  const scenes = film?.scenes ?? [];
  const now = scenes.findLastIndex((s) => s.startMs <= at * 1000);
  const loss = (c: Curve, s: FilmScene) =>
    stillAt(c.watching, share(s.startMs)) - stillAt(c.watching, share(s.endMs));
  const lines = curves.map((c) => ({
    id: c.platform,
    name: nameOf(c.platform),
    values: Array.from({ length: seconds + 1 }, (_, i) =>
      stillAt(c.watching, i / seconds),
    ),
  }));
  const main = curves[0]!;
  const worst = scenes
    .map((s, i) => ({ i, loss: loss(main, s) }))
    .slice(1)
    .sort((a, b) => b.loss - a.loss)[0];
  const said = worst && worst.loss >= 1 ? worst : undefined;
  const unit = film ? "s" : "%";
  const step = seconds > 60 ? 20 : 10;
  const ticks = Array.from(
    { length: Math.floor(seconds / step) + 1 },
    (_, i) => [i * step, `${i * step} ${unit}`],
  ) as [number, string][];
  const chosen = scenes[now];
  const url = useAssetUrl(film?.assetId);
  const src = url.error ? undefined : url.data;
  const goTo = (i: number) =>
    // Just inside the scene, not on the cut before it.
    setAt(Math.min(seconds, Math.ceil(scenes[i]!.startMs / 1000 + 0.2)));
  return (
    <>
      <div className="stat-legend">
        {curves.map((c) => (
          <Key key={c.platform} platform={c.platform} line />
        ))}
        <span className="muted">of 100 viewers, how many still watch</span>
      </div>
      {said && (
        <p>
          On {nameOf(main.platform)}, the scene that loses the most viewers
          after the opening is number {said.i + 1}, “{scenes[said.i]!.name}”:{" "}
          {lossText(said.loss)} of 100.
        </p>
      )}
      <div className={chosen ? "curve-cols" : undefined}>
        <LineChart
          label={film ? "Second of the film" : "Part of the film"}
          lines={lines}
          ticks={ticks.filter(
            ([i]) => i === 0 || seconds - i > step / 2 || i === seconds,
          )}
          at={at}
          onAt={setAt}
          title={(i) =>
            film
              ? `${clockOf(i * 1000)}${chosen ? `, scene ${scenes.findLastIndex((s) => s.startMs <= i * 1000) + 1}` : ""}`
              : `${i} %`
          }
          value={(v) => `${Math.round(v)} of 100`}
          band={
            chosen && [
              chosen.startMs / 1000,
              Math.min(seconds, chosen.endMs / 1000),
            ]
          }
        >
          {scenes.length > 0 && (
            <Strip scenes={scenes} src={src} at={now} onPick={goTo} />
          )}
        </LineChart>
        {chosen && (
          <div className="scene-box">
            {src && (
              <Picture
                src={src}
                atMs={Math.min(
                  chosen.endMs - 100,
                  Math.max(chosen.startMs + 200, at * 1000),
                )}
                onError={url.renew}
              />
            )}
            <div>
              <div className="scene-nav">
                <button
                  type="button"
                  className="btn ghost sm icon-only"
                  aria-label="Scene before"
                  disabled={now === 0}
                  onClick={() => goTo(now - 1)}
                >
                  <Icon name="chevronLeft" size={14} />
                </button>
                <span aria-live="polite">
                  Scene {now + 1} of {scenes.length}
                </span>
                <button
                  type="button"
                  className="btn ghost sm icon-only"
                  aria-label="Next scene"
                  disabled={now === scenes.length - 1}
                  onClick={() => goTo(now + 1)}
                >
                  <Icon name="chevron" size={14} />
                </button>
              </div>
              <b>{chosen.name}</b>
              <small>
                {clockOf(chosen.startMs)} to {clockOf(chosen.endMs)}
              </small>
              {chosen.said && <p className="scene-said">“{chosen.said}”</p>}
              <ul className="scene-loss">
                {curves.map((c) => (
                  <li key={c.platform}>
                    <i className={`on-${c.platform}`} />
                    <span>
                      <b>{lossText(loss(c, chosen))}</b> of 100{" "}
                      {loss(c, chosen) > -0.5 ? "left" : "came back"} on{" "}
                      {nameOf(c.platform)}
                    </span>
                  </li>
                ))}
              </ul>
              {now === 0 ? (
                <p className="hint">
                  The opening mostly loses the most: many only pass by.
                </p>
              ) : (
                said?.i === now && (
                  <p className="hint">
                    More than in any other scene after the opening on{" "}
                    {nameOf(main.platform)}.
                  </p>
                )
              )}
            </div>
          </div>
        )}
      </div>
      {url.error && (
        <p className="hint">
          The film is not stored any more, so its scenes have no pictures here.
        </p>
      )}
      {curves.map(
        (c) =>
          c.from && (
            <p className="hint" key={c.platform}>
              The line of {nameOf(c.platform)} is from {dayOn(c.from)}.
            </p>
          ),
      )}
      {lines.some((l) => l.values.some((v) => v > 100.5)) && (
        <p className="hint">Above 100: that part is watched more than once.</p>
      )}
      <p className="hint">Instagram does not say where viewers leave.</p>
      {scenes.length > 0 ? (
        <AsTable
          note="Of 100 viewers at the start, how many left during each scene. With a plus: that many came back."
          head={["Scene", "From", ...curves.map((c) => nameOf(c.platform))]}
          rows={scenes.map((s, i) => [
            `${i + 1} · ${s.name}`,
            clockOf(s.startMs),
            ...curves.map((c) => lossText(loss(c, s))),
          ])}
        />
      ) : (
        <AsTable
          note="Of 100 viewers, how many still watch."
          head={["At", ...curves.map((c) => nameOf(c.platform))]}
          rows={ticks.map(([i, text]) => [
            text,
            ...lines.map((l) => Math.round(l.values[i]!)),
          ])}
        />
      )}
    </>
  );
}

const clockOf = (ms: number) => {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** An iPhone shows a picture only of a film that starts past 0. */
const PAST_0 = "#t=0.001";

function Picture({
  src,
  atMs,
  onError,
}: {
  src: string;
  atMs: number;
  onError: () => void;
}) {
  const film = useRef<HTMLVideoElement>(null);
  const seek = () => {
    const el = film.current;
    if (el && el.readyState > 0) el.currentTime = atMs / 1000;
  };
  useEffect(seek, [atMs]);
  return (
    <video
      ref={film}
      src={src + PAST_0}
      muted
      playsInline
      preload="metadata"
      aria-hidden="true"
      tabIndex={-1}
      onLoadedMetadata={seek}
      onError={onError}
    />
  );
}

/**
 * Each scene as wide as it is long, with its picture. The browser takes them
 * from the film, one after the other; the Studio makes none (TC-6). The buttons
 * beside the chart do the same for the keyboard.
 */
function Strip({
  scenes,
  src,
  at,
  onPick,
}: {
  scenes: readonly FilmScene[];
  src: string | undefined;
  at: number;
  onPick: (i: number) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!src) return;
    const film = document.createElement("video");
    film.muted = true;
    film.playsInline = true;
    film.preload = "auto";
    let i = 0;
    const next = () => {
      const s = scenes[i];
      if (s) film.currentTime = (s.startMs + s.endMs) / 2000;
      else stop();
    };
    const draw = () => {
      const canvas = box.current?.querySelectorAll("canvas")[i];
      const paint = canvas?.getContext("2d");
      if (canvas && paint && film.videoWidth > 0) {
        canvas.width = 180;
        canvas.height = 320;
        paint.drawImage(film, 0, 0, canvas.width, canvas.height);
      }
      i += 1;
      next();
    };
    const stop = () => {
      film.onloadeddata = film.onseeked = null;
      film.removeAttribute("src");
      film.load();
    };
    film.onloadeddata = next;
    film.onseeked = draw;
    film.src = src + PAST_0;
    return stop;
  }, [src, scenes]);
  const pick = (e: PointerEvent) => {
    const i = [...box.current!.children].indexOf(e.target as Element);
    if (i >= 0) onPick(i);
  };
  return (
    <div className="strip" ref={box} aria-hidden="true" onPointerDown={pick}>
      {scenes.map((s, i) => (
        <canvas
          key={i}
          width={1}
          height={1}
          className={i === at ? "on" : undefined}
          style={{ flexGrow: s.endMs - s.startMs }}
        />
      ))}
    </div>
  );
}

// ── The rest ──

function FirstSeconds({ post }: { post: Post | undefined }) {
  const stay = post?.numbers?.after3s ?? null;
  const usual = post?.usualAfter3s ?? null;
  const left = stay === null ? 0 : Math.round((1 - stay) * 100);
  const mostly = usual === null ? null : Math.round((1 - usual) * 100);
  const from = post?.older.after3s;
  return (
    <Card title="The first 3 seconds, on Instagram">
      {stay === null ? (
        <p>
          {!post
            ? "It is not online there."
            : post.numbers?.final
              ? "Instagram did not give it for this video."
              : "Instagram has not told it yet."}
        </p>
      ) : (
        <>
          <div className="big-number">
            <b>{left}%</b>
            <span>
              swiped on within 3 seconds.{" "}
              {mostly === null
                ? "There are too few videos to say what is usual here."
                : left <= mostly - 5
                  ? `That is good for this channel: usually ${mostly}% do.`
                  : left >= mostly + 5
                    ? `Usually ${mostly}% do, so the opening is weak.`
                    : `About this channel’s usual (${mostly}%).`}
            </span>
          </div>
          <div className="meter" aria-hidden="true">
            <i style={{ width: `${left}%` }} />
            {mostly !== null && <u style={{ left: `${mostly}%` }} />}
          </div>
          {from && <p className="hint">From {dayOn(from)}.</p>}
        </>
      )}
      <p className="hint">Only Instagram tells this.</p>
    </Card>
  );
}

function Everything({
  video,
  posts,
}: {
  video: VideoDetail;
  posts: readonly Post[];
}) {
  const phone = usePhone();
  const film = useMemo(() => filmOf(video), [video]);
  const cell = (
    post: Post,
    field: Exclude<keyof PostNumbers, "watching" | "final" | "after3s">,
  ) => {
    const value = post.numbers![field];
    const from = post.older[field];
    if (value === null)
      return (
        <Nope>
          {post.numbers!.final ||
          post.problem ||
          (post.platform === "tiktok" && field === "saves")
            ? "not given"
            : "not yet"}
        </Nope>
      );
    return (
      <>
        {field === "averageWatchMs"
          ? `${(value / 1000).toFixed(value < 10_000 ? 1 : 0)} s`
          : count(value)}
        {from && <small>{dayOn(from)}</small>}
      </>
    );
  };
  const fields = [
    ["views", "Views"],
    [
      "averageWatchMs",
      film ? `Watched, of ${Math.round(film.durationMs / 1000)} s` : "Watched",
    ],
    ["likes", "Likes"],
    ["comments", "Comments"],
    ["shares", "Shares"],
    ["saves", "Saves"],
  ] as const;
  const rows: ReactNode[][] = fields.map(([field, name]) => [
    name,
    ...posts.map((p) => cell(p, field)),
  ]);
  rows.push([
    "Read",
    ...posts.map((p) => (
      <Nope key={p.platform}>
        {Date.now() - Date.parse(p.readAt!) < DAY
          ? moment(p.readAt!)
          : dayOn(p.readAt!)}
      </Nope>
    )),
  ]);
  return (
    <Card title="Everything the platforms say">
      <NumbersTable
        label="Everything the platforms say"
        head={[
          <span key="" className="sr-only">
            What
          </span>,
          ...posts.map((p) =>
            phone ? (
              nameOf(p.platform)
            ) : (
              <Key key={p.platform} platform={p.platform} />
            ),
          ),
        ]}
        rows={rows}
      />
      <p className="hint">
        “Not given” means the platform does not tell it. It is not a zero. A day
        under a number: it is from then, and was not given since.
      </p>
    </Card>
  );
}
