import {
  ENOUGH_VIDEOS,
  FIRST_COMPARISON,
  timesOf,
  type Channel,
  type ChannelNumbers,
} from "@media/schema";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useApi } from "./api.js";
import { TIKTOK_LOST } from "./channel-accounts.js";
import { LineChart } from "./chart.js";
import {
  AsTable,
  Card,
  count,
  DAY,
  dayOn,
  Key,
  nameOf,
  Nope,
  NUMBERS_REFRESH_MS,
  PLATFORMS,
  StatNote,
  Tile,
  times,
} from "./statistics-parts.js";
import { QueryState } from "./status.js";
import { EmptyState } from "./ui.js";

// How a channel does (PRD FR-ST-2): new views day by day, its videos against
// its own usual, its followers, and what the posting hours do.

export function ChannelStatistics({
  channel,
  sample,
}: {
  channel: Channel;
  sample: boolean;
}) {
  const api = useApi();
  const numbers = useQuery({
    queryKey: ["numbers", "channel", channel.id],
    queryFn: () => api.channelNumbers(channel.id),
    refetchInterval: NUMBERS_REFRESH_MS,
    enabled: !sample,
  });
  if (sample)
    return (
      <EmptyState icon="chart" title="No numbers in the sample">
        This channel is made up, so nobody watches it. Your own channels show
        here how their videos do.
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
  const its = numbers.data;
  const read = its.posts.some((p) => p.numbers);
  return (
    <div className="statistics">
      <Away its={its} channelId={channel.id} />
      {(read || its.accounts.length > 0) && <Followers its={its} />}
      {read ? (
        <>
          {its.measured < ENOUGH_VIDEOS && <Few videos={its.measured} />}
          <PerDay its={its} />
          <div className="stat-cols">
            <Against its={its} />
            <Hours its={its} channelId={channel.id} />
          </div>
        </>
      ) : (
        <NothingYet its={its} channelId={channel.id} />
      )}
    </div>
  );
}

const videos = (n: number) => `${n} ${n === 1 ? "video" : "videos"}`;

function NothingYet({
  its,
  channelId,
}: {
  its: ChannelNumbers;
  channelId: string;
}) {
  const connected = its.accounts.length > 0;
  const out = new Set(its.posts.map((p) => p.videoId)).size;
  const noLink = new Set(
    its.posts.filter((p) => p.problem === "no_link").map((p) => p.videoId),
  ).size;
  return (
    <EmptyState
      icon="chart"
      title="No numbers yet"
      action={
        connected && noLink > 0 ? (
          <Link className="btn primary" to="/calendar" search={{}}>
            Add the links in the calendar
          </Link>
        ) : (
          <Link
            className="btn primary"
            to="/channels/$channelId"
            params={{ channelId }}
            search={{ tab: connected ? "posting" : "accounts" }}
          >
            {connected ? "Set the posting hours" : "See the accounts"}
          </Link>
        )
      }
    >
      {out > 0 && !connected
        ? `${videos(out)} ${out === 1 ? "is" : "are"} online, but no account is connected, so the Studio cannot read ${out === 1 ? "its" : "their"} numbers. `
        : noLink > 0
          ? `The Studio does not know where ${videos(noLink)} ${noLink === 1 ? "is" : "are"}: you posted by hand and gave no link. `
          : ""}
      They come once a video is online and its account is connected: views after
      two days, a first comparison after about {FIRST_COMPARISON} videos, the
      best hours after about {ENOUGH_VIDEOS}.
    </EmptyState>
  );
}

/** Accounts the Studio cannot ask now. What is here is from before. */
function Away({ its, channelId }: { its: ChannelNumbers; channelId: string }) {
  const gone = PLATFORMS.filter(
    (p) =>
      !its.accounts.some((a) => a.platform === p) &&
      its.posts.some((x) => x.platform === p && x.numbers),
  ).map((platform) => ({ platform, state: "off" as const }));
  const away = [
    ...its.accounts.filter((a) => a.state !== "connected"),
    ...gone,
  ];
  return away.map(({ platform, state }) => {
    const last = its.posts
      .filter((p) => p.platform === platform && p.readAt)
      .map((p) => p.readAt!)
      .sort((a, b) => a.localeCompare(b))
      .at(-1);
    const name = nameOf(platform);
    return (
      <StatNote
        key={platform}
        icon="alert"
        title={
          (platform === "tiktok" &&
            TIKTOK_LOST[state as keyof typeof TIKTOK_LOST]) ||
          {
            sign_in: `${name} wants you to sign in again`,
            refused: `${name} wants something from the account first`,
            off: `No ${name} account is connected any more`,
          }[state as "sign_in" | "refused" | "off"]
        }
        action={
          <Link
            className="btn sm"
            to="/channels/$channelId"
            params={{ channelId }}
            search={{ tab: "accounts" }}
          >
            {state === "sign_in" && platform !== "tiktok"
              ? "Sign in"
              : "See the accounts"}
          </Link>
        }
      >
        {last
          ? `Its numbers here are from ${dayOn(last)}. Nothing is lost: the Studio reads on once it can.`
          : "There are no numbers from there until then."}
      </StatNote>
    );
  });
}

const Few = ({ videos: n }: { videos: number }) =>
  n < FIRST_COMPARISON ? (
    <StatNote
      title={`${videos(n)} with numbers from ${n === 1 ? "its" : "their"} first days: too few to compare`}
    >
      A first comparison comes from about {FIRST_COMPARISON} videos.
    </StatNote>
  ) : (
    <StatNote title={`${videos(n)}: most differences are still luck`}>
      With so few, one lucky video moves everything. Take a hint only from what
      is at least twice the usual, or half of it.
    </StatNote>
  );

function Followers({ its }: { its: ChannelNumbers }) {
  return (
    <div className="tiles">
      {PLATFORMS.map((platform) => {
        const account = its.accounts.find((a) => a.platform === platform);
        if (platform === "tiktok" && !account) return null;
        const known = account?.followers.flatMap((f) =>
          f.followers === null ? [] : [{ at: f.at, n: f.followers }],
        );
        const last = known?.at(-1);
        const first = known?.[0];
        const who = platform === "youtube_shorts" ? "subscribers" : "followers";
        let text: string;
        if (!account) text = "no account connected";
        else if (!last || !first)
          text =
            // Nobody asks Buffer for them: it does not have them (ADR-M33).
            account.followers.length > 0 || platform === "tiktok"
              ? `${who} not given`
              : `${who}: no number yet`;
        else {
          const days = Math.round(
            (Date.parse(last.at) - Date.parse(first.at)) / DAY,
          );
          const more = last.n - first.n;
          const change =
            days < 1
              ? ""
              : ` · ${more === 0 ? "no change" : `${count(Math.abs(more))} ${more > 0 ? "more" : "fewer"}`} in ${days} ${days === 1 ? "day" : "days"}`;
          const old = Date.now() - Date.parse(last.at) > 2 * DAY;
          text = `${who}${old ? ` on ${dayOn(last.at)}` : ""}${change}`;
        }
        return (
          <Tile key={platform} platform={platform} value={last?.n ?? null}>
            {text}
          </Tile>
        );
      })}
    </div>
  );
}

/** The days are dates on the channel's clock, not moments. */
const dayLabel = (day: string, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-GB", { ...options, timeZone: "UTC" })
    .format(new Date(`${day}T00:00Z`))
    .replace(",", "");

/**
 * The last days against as many before them; undefined: too few are known. With
 * a day missing at the end, both parts are a day shorter.
 */
export function trendOf(
  values: readonly (number | null)[],
): { days: number; change: number } | undefined {
  const end = values.findLastIndex((v) => v !== null) + 1;
  const start = values.findLastIndex((v, i) => i < end && v === null) + 1;
  const days = Math.floor((end - start) / 2);
  if (days < 7) return undefined;
  const sum = (from: number) =>
    values.slice(from, from + days).reduce<number>((a, v) => a + (v ?? 0), 0);
  const before = sum(end - 2 * days);
  return before > 0
    ? { days, change: Math.round((sum(end - days) / before - 1) * 100) }
    : undefined;
}

function PerDay({ its }: { its: ChannelNumbers }) {
  const { days, views, timeZone } = its;
  const lines = PLATFORMS.flatMap((p) =>
    views[p] ? [{ id: p, name: nameOf(p), values: views[p] }] : [],
  );
  const [picked, setAt] = useState<number>();
  const lastKnown = Math.max(
    0,
    ...lines.map((l) => l.values.findLastIndex((v) => v !== null)),
  );
  if (!lines.some((l) => l.values.some((v) => v !== null)))
    return (
      <Card title="Views per day">
        <p>
          No whole day is known yet. The first shows here a day or two after a
          video went out.
        </p>
      </Card>
    );
  const trends = lines.flatMap((l) => {
    const trend = trendOf(l.values);
    return trend ? [{ ...l, ...trend }] : [];
  });
  return (
    <Card title="Views per day, last 28 days">
      <div className="stat-legend">
        {lines.map((l) => (
          <Key key={l.id} platform={l.id} line />
        ))}
      </div>
      <LineChart
        label="Day"
        lines={lines}
        ticks={[0, 9, 18, 27].map((i) => [
          i,
          dayLabel(days[i]!, { day: "numeric", month: "short" }),
        ])}
        at={picked ?? lastKnown}
        onAt={setAt}
        title={(i) =>
          dayLabel(days[i]!, {
            weekday: "short",
            day: "numeric",
            month: "short",
          })
        }
        value={count}
      />
      {trends.length > 0 && (
        <ul className="stat-trends">
          {trends.map((t) => (
            <li key={t.id}>
              <b>{t.name}</b>{" "}
              {Math.abs(t.change) < 10
                ? "about the same as"
                : `${Math.abs(t.change)}% ${t.change > 0 ? "more than" : "less than"}`}{" "}
              the {t.days === 14 ? "two weeks" : `${t.days} days`} before
            </li>
          ))}
        </ul>
      )}
      <p className="hint">
        New views of all its videos, worked out between two readings and spread
        over the time between them. A video older than four weeks is read once a
        week or less, so its last days are missing until then.{" "}
        {views.tiktok &&
          "On TikTok a video counts for 30 days; later views are not in here. "}
        Days in {timeZone.replaceAll("_", " ")} time.
      </p>
      <AsTable
        head={["Day", ...lines.map((l) => l.name)]}
        rows={days
          .map((day, i) => [
            dayLabel(day, {
              weekday: "short",
              day: "numeric",
              month: "short",
            }),
            ...lines.map((l) =>
              l.values[i] === null ? (
                <Nope key={l.id}>not known</Nope>
              ) : (
                count(l.values[i]!)
              ),
            ),
          ])
          .reverse()}
      />
    </Card>
  );
}

interface Ranked {
  videoId: string;
  title: string;
  postedAt: string;
  times: number;
  /** The ages it is compared at. */
  days: number[];
}
/** Every video that can be compared, the best first. */
export function ranked(posts: ChannelNumbers["posts"]): Ranked[] {
  const all = new Map<string, ChannelNumbers["posts"]>();
  for (const p of posts) all.set(p.videoId, [...(all.get(p.videoId) ?? []), p]);
  return [...all.values()]
    .flatMap((its) => {
      const k = timesOf(its);
      return k === undefined
        ? []
        : [
            {
              videoId: its[0]!.videoId,
              title: its[0]!.title,
              postedAt: its
                .map((p) => p.postedAt)
                .sort((a, b) => a.localeCompare(b))[0]!,
              times: k,
              days: [
                ...new Set(
                  its.flatMap((p) => (p.compared ? [p.compared.days] : [])),
                ),
              ].sort((a, b) => a - b),
            },
          ];
    })
    .sort((a, b) => b.times - a.times);
}

const SHOWN = 3;
/** A bar to the end is three times as many, or a third. */
const widthOf = (k: number) =>
  Math.min(50, (Math.abs(Math.log(Math.max(k, 0.01))) / Math.log(3)) * 50);

function Against({ its }: { its: ChannelNumbers }) {
  const all = ranked(its.posts);
  const list = (title: string, some: readonly Ranked[]) => (
    <>
      <h3>{title}</h3>
      <ul className="against">
        {some.map((v) => (
          <li key={v.videoId}>
            <Link
              to="/videos/$videoId"
              params={{ videoId: v.videoId }}
              search={{ view: "statistics" }}
            >
              <span>
                <b className="two-lines" title={v.title}>
                  {v.title}
                </b>
                <small>
                  {dayOn(v.postedAt)} · after {v.days.join(" and ")} days
                </small>
              </span>
              <span className="against-bar" aria-hidden="true">
                <i
                  className={v.times >= 1 ? "up" : "down"}
                  style={{ width: `${widthOf(v.times)}%` }}
                />
              </span>
              <span className="against-times">
                {times(v.times)}
                <span className="sr-only"> the usual views</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
  return (
    <Card title="Against this channel’s usual">
      {all.length === 0 ? (
        <>
          <h3 className="stat-calm">Not enough videos to compare</h3>
          <Progress videos={its.measured} of={FIRST_COMPARISON} />
        </>
      ) : (
        <>
          <p className="muted">
            “Usual” is the video in the middle, when you line them all up by
            their views at the same age.
          </p>
          {list("Best", all.slice(0, SHOWN))}
          {all.length > SHOWN &&
            list(
              "Weakest",
              all.slice(Math.max(SHOWN, all.length - SHOWN)).reverse(),
            )}
          <p className="hint">
            Bars to the right: more views than usual. To the left: fewer. A
            video on several platforms counts with the one in the middle.
          </p>
        </>
      )}
    </Card>
  );
}

const Progress = ({ videos: n, of }: { videos: number; of: number }) => (
  <>
    <div className="meter" aria-hidden="true">
      <i style={{ width: `${Math.min(100, (n / of) * 100)}%` }} />
    </div>
    <small>
      {n} of about {of} videos
    </small>
  </>
);

const WEEKDAYS =
  "Monday Tuesday Wednesday Thursday Friday Saturday Sunday".split(" ");
const hourName = (h: ChannelNumbers["hours"][number]) =>
  `${WEEKDAYS[h.day - 1]}, ${h.time}`;

function Hours({ its, channelId }: { its: ChannelNumbers; channelId: string }) {
  const { hours, measured } = its;
  const change = (
    <div className="actions">
      <Link
        className="btn"
        to="/channels/$channelId"
        params={{ channelId }}
        search={{ tab: "posting" }}
      >
        {hours.length ? "Change the hours" : "Set the posting hours"}
      </Link>
    </div>
  );
  if (measured < ENOUGH_VIDEOS)
    return (
      <Card title="Best hours to post">
        <h3 className="stat-calm">Not enough videos to say</h3>
        <p className="muted">
          An hour needs several videos before it means something. The Studio
          tells you from about {ENOUGH_VIDEOS} videos on.
        </p>
        <Progress videos={measured} of={ENOUGH_VIDEOS} />
      </Card>
    );
  if (hours.length === 0)
    return (
      <Card title="Best hours to post">
        <p>This channel has no posting hours, so there are none to compare.</p>
        {change}
      </Card>
    );
  const known = hours.filter((h) => h.times !== null);
  const top = Math.max(1, ...known.map((h) => h.times!));
  const names = (stands: "better" | "worse") =>
    hours.filter((h) => h.stands === stands).map(hourName);
  const better = names("better");
  const worse = names("worse");
  return (
    <Card title="Best hours to post">
      <p className="muted">
        The video in the middle, for each of your hours. 1.0× is the channel’s
        usual.
      </p>
      <ul className="hour-bars">
        {hours.map((h) => (
          <li key={hourName(h)}>
            <span>
              {hourName(h)}
              <small>{videos(h.videos)}</small>
            </span>
            {h.times === null ? (
              <Nope>too few to say</Nope>
            ) : (
              <>
                <span className="hour-bar" aria-hidden="true">
                  <i style={{ width: `${(h.times / top) * 100}%` }} />
                </span>
                <b>{times(h.times)}</b>
              </>
            )}
          </li>
        ))}
      </ul>
      <p>
        {better.length > 0 && `Better than usual: ${better.join("; ")}. `}
        {worse.length > 0 && `Weaker than usual: ${worse.join("; ")}. `}
        {known.length === 0
          ? "No hour has enough videos yet."
          : better.length + worse.length === 0
            ? "The hours are too close to tell apart."
            : known.length > better.length + worse.length &&
              "The others are too close to tell apart."}
      </p>
      {change}
    </Card>
  );
}
