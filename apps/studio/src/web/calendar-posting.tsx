import {
  PLATFORM_LABELS,
  stillComes,
  type Calendar,
  type CalendarPost,
  type ChannelPosting,
  type ChannelSummary,
  type Platform,
  type PostPhase,
} from "@media/schema";
import { Link } from "@tanstack/react-router";
import {
  useState,
  type CSSProperties,
  type DragEvent,
  type ReactNode,
} from "react";
import { dayOf, shortDay, timeOf, type Outing } from "./calendar-week.js";
import { Icon } from "./icons.js";
import {
  AccessNote,
  asked,
  isListed,
  PostButtons,
  PostedMyself,
  says,
  StuckNote,
  type PostActions,
} from "./post-acts.js";
import { PlatformIcon } from "./platform-icon.js";
import { wordsOf } from "./platform-texts.js";
import { phaseIn, type Posting } from "./posting.js";
import { Refusal } from "./refusal.js";
import { SheetHead } from "./sheet.js";
import { Modal } from "./ui.js";
import { Poster } from "./video-parts.js";

// What the Studio posts, in the calendar (PRD FR-PO-3 to FR-PO-5): a card, the
// chosen post, and the hours of the channels that are still free.

type Ready = Calendar["ready"][number];

const WORDS: Record<PostPhase, [tone: string, text: string]> = {
  posted: ["done", "Posted"],
  hand: ["pending", "You post it"],
  due: ["waiting_owner", "Post it now"],
  failed: ["failed", "Failed"],
  ask: ["waiting_owner", "Late: decide"],
  sending: ["running", "Posting"],
  held: ["paused_usage_limit", "On hold"],
  late: ["paused_usage_limit", "Late"],
  yes: ["waiting_owner", "Your yes?"],
  stop: ["waiting_owner", "Unless you stop"],
  handed: ["pending", "Handed over"],
  planned: ["pending", "Planned"],
  stopped: ["pending", "Stopped"],
};
const UNSURE = ["waiting_owner", "Online already?"] as const;
/** Stopped or not: it was left there with its hour. */
const COMES = ["waiting_owner", "Still goes online"] as const;
/** One post, in a word or two. */
export const wordsFor = (
  post: CalendarPost,
  phase: PostPhase,
  now: number,
): readonly [tone: string, text: string] => {
  if (
    ["ask", "stopped"].includes(phase) &&
    stillComes(post.left?.at ?? null, now)
  )
    return COMES;
  return phase === "ask" && post.problem === "unsure" ? UNSURE : WORDS[phase];
};
/** What needs the owner first comes first. */
const ORDER = Object.keys({
  failed: 0,
  ask: 0,
  sending: 0,
  held: 0,
  late: 0,
  yes: 0,
  stop: 0,
  handed: 0,
  planned: 0,
  stopped: 0,
  posted: 0,
}) as PostPhase[];
/** The Studio still sends these, unless something is in the way. */
const COMING: readonly PostPhase[] = ["late", "yes", "stop", "planned"];

/** One state for the card of a video; its platforms can differ. */
export function phaseOfOuting(
  { posts }: Outing,
  posting: Posting,
  now: number,
): { phase: PostPhase; blocked: boolean; tone: string; text: string } {
  const all = posts.map((p) => phaseIn(p, posting, now));
  const phase = ORDER.find((p) => all.includes(p)) ?? "planned";
  // Only when nothing of it can go out: what stops one stops no other.
  const blocked =
    COMING.includes(phase) &&
    posts.every((p) => p.postedAt !== null || p.obstacle !== null);
  const [tone, text] = blocked
    ? ["failed", "Not ready"]
    : wordsFor(asked(posts, phase)[0] ?? posts[0]!, phase, now);
  return { phase, blocked, tone, text };
}

/** Those that are not out: they can still be stopped, moved or taken off. */
export const toMove = (o: Outing) =>
  o.posts.filter((p) => !p.postedAt).map((p) => p.platform);

const names = (platforms: readonly Platform[]) =>
  platforms.map((p) => PLATFORM_LABELS[p]).join(", ");
const moment = (at: Date) => `${shortDay(at)}, ${timeOf(at)}`;
const on = (at: Date) => `${shortDay(at)} at ${timeOf(at)}`;

/** Another hour: one of the next free ones, or a day and a time. */
export function MoveForm({
  at,
  next,
  action,
  pending,
  now,
  onMove,
  onCancel,
}: {
  at: Date;
  next: readonly string[];
  action: string;
  pending: boolean;
  now: number;
  onMove: (to: Date) => void;
  onCancel?: () => void;
}) {
  const [day, setDay] = useState(dayOf(at));
  const [time, setTime] = useState(timeOf(at));
  const [past, setPast] = useState(false);
  return (
    <form
      className="move-form"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        const to = new Date(`${day}T${time}`);
        if (to.getTime() > now) onMove(to);
        else setPast(true);
      }}
    >
      {next.length > 0 && (
        <div
          className="move-next"
          role="group"
          aria-label="The next free hours"
        >
          {next.map((h) => (
            <button
              key={h}
              type="button"
              className="btn sm"
              disabled={pending}
              onClick={() => onMove(new Date(h))}
            >
              {moment(new Date(h))}
            </button>
          ))}
        </div>
      )}
      <div className="cal-when">
        <input
          className="input"
          type="date"
          aria-label="Day"
          aria-invalid={past || undefined}
          min={dayOf(new Date(now))}
          value={day}
          onChange={(e) => {
            setPast(false);
            setDay(e.target.value);
          }}
        />
        <input
          className="input"
          type="time"
          aria-label="Time"
          aria-invalid={past || undefined}
          value={time}
          onChange={(e) => {
            setPast(false);
            setTime(e.target.value);
          }}
        />
      </div>
      {past && (
        <Refusal>Choose a day and a time that are still to come.</Refusal>
      )}
      <div className="actions">
        <button
          type="submit"
          className="btn primary sm"
          disabled={pending || !day || !time}
        >
          {action}
        </button>
        {onCancel && (
          <button type="button" className="btn ghost sm" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}

/** The chosen post, when the Studio posts it. */
export function OutgoingPanel({
  outing: o,
  head,
  channel,
  posting,
  missing,
  now,
  actions,
}: {
  outing: Outing;
  head: ReactNode;
  channel: ChannelSummary | undefined;
  posting: Posting;
  /** Platforms with an account that this video has no post for. */
  missing: readonly Platform[];
  now: number;
  actions: PostActions & {
    /** At the hour of this post. */
    add: (platform: Platform) => void;
  };
}) {
  const [moving, setMoving] = useState(false);
  const { phase } = phaseOfOuting(o, posting, now);
  const its: ChannelPosting | undefined = posting.of(o.channelId);
  const [title, text] = says(
    o,
    phase,
    { lateHours: its?.lateHours ?? 0, stopped: posting.stopped },
    channel?.name ?? "",
    now,
  );
  const left = toMove(o);
  // Another hour helps none that is not on the channel's list.
  const movable = left.filter((x) =>
    o.posts.some((p) => p.platform === x && isListed(p)),
  );
  const { pending } = actions;
  // First it must be known whether it is online.
  const open = o.posts.some((p) => !p.postedAt && p.problem === "unsure");
  return (
    <>
      {head}
      <div className="post-says">
        <b>{title}</b>
        <p>{text}</p>
      </div>
      <PostButtons
        at={o.at}
        posts={o.posts}
        phase={phase}
        channelId={o.channelId}
        posting={posting}
        actions={actions}
        now={now}
      />
      {o.posts.map((p) => (
        <StuckNote
          key={p.platform}
          post={p}
          link={posting.manage(p)}
          actions={actions}
        />
      ))}
      {o.posts.map((p) => (
        <AccessNote key={p.platform} post={p} />
      ))}
      {movable.length > 0 &&
        !open &&
        phase !== "sending" &&
        (moving ? (
          <MoveForm
            at={o.at}
            next={its?.next ?? []}
            action="Move it"
            pending={pending}
            now={now}
            onMove={(to) => actions.move(movable, to)}
            onCancel={() => setMoving(false)}
          />
        ) : (
          <div className="post-when">
            <Icon name="calendar" size={15} />
            <span>{moment(o.at)}</span>
            <button
              type="button"
              className="btn sm"
              onClick={() => setMoving(true)}
            >
              Move
            </button>
          </div>
        ))}
      {phase === "posted" && (
        <div className="actions">
          <Link
            className="btn sm"
            to="/videos/$videoId"
            params={{ videoId: o.videoId }}
            search={{ view: "statistics" }}
          >
            <Icon name="chart" size={13} />
            See its statistics
          </Link>
        </div>
      )}
      <section>
        <h3>On each platform</h3>
        <ul className="post-platforms">
          {o.posts.map((p) => {
            const name = PLATFORM_LABELS[p.platform];
            const its = phaseIn(p, posting, now);
            const stop = p.postedAt === null ? p.obstacle : null;
            // One that is stopped says so; why it stays so is below it.
            const [tone, words] =
              stop && stop.type !== "off_list"
                ? ["failed", "Not ready"]
                : wordsFor(p, its, now);
            return (
              <li key={p.platform}>
                <PlatformIcon platform={p.platform} decorative size={15} />
                <b>
                  <Link
                    to="/posts/$videoId/$platform"
                    params={{ videoId: o.videoId, platform: p.platform }}
                    aria-label={`What happened on ${name}`}
                  >
                    {name}
                  </Link>
                </b>
                <span className={`status status-${tone}`}>{words}</span>
                {p.link && (
                  <a
                    className="btn ghost sm icon-only"
                    href={p.link}
                    target="_blank"
                    rel="noreferrer"
                    aria-label={`Open the ${name} post`}
                  >
                    <Icon name="link" size={12} />
                  </a>
                )}
                {["ask", "failed"].includes(its) && (
                  <PostedMyself
                    platform={p.platform}
                    unsure={p.problem === "unsure"}
                    actions={actions}
                  />
                )}
                {stop && (
                  <p>
                    {wordsOf(stop, name)}{" "}
                    {stop.type === "account" ? (
                      <Link
                        to="/channels/$channelId"
                        params={{ channelId: o.channelId }}
                        search={{ tab: "accounts" }}
                      >
                        See the accounts
                      </Link>
                    ) : stop.type === "off_list" ? (
                      <Link
                        to="/channels/$channelId"
                        params={{ channelId: o.channelId }}
                        search={{ tab: "basics" }}
                      >
                        See its platforms
                      </Link>
                    ) : (
                      <Link
                        to="/videos/$videoId"
                        params={{ videoId: o.videoId }}
                      >
                        See its texts
                      </Link>
                    )}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      </section>
      {missing.length > 0 && o.at.getTime() > now && (
        <div className="actions">
          <span className="muted">Also on</span>
          {missing.map((p) => (
            <button
              key={p}
              type="button"
              className="btn sm"
              disabled={pending}
              onClick={() => actions.add(p)}
            >
              <Icon name="plus" size={12} />
              <PlatformIcon platform={p} decorative />
              {PLATFORM_LABELS[p]}
            </button>
          ))}
        </div>
      )}
      {left.length > 0 && !["ask", "sending"].includes(phase) && (
        <button
          type="button"
          className="btn ghost sm cal-remove"
          disabled={pending}
          onClick={() => actions.takeOff(left)}
        >
          Take it off the calendar
        </button>
      )}
    </>
  );
}

/** Why it has no date, in one line (FR-PO-3). Nothing to say while no channel has an account. */
export function whyWaiting(
  { reason, obstacle }: Ready,
  active: boolean,
): string | undefined {
  if (obstacle)
    return wordsOf(obstacle.what, PLATFORM_LABELS[obstacle.platform]);
  switch (reason) {
    case "taken_off":
      return "You took it off the calendar.";
    case "no_hours":
      return "This channel has no posting hours yet.";
    case "full":
      return "No free hour in the next 4 weeks.";
    case "free":
      return "It has no date yet.";
    default:
      return active ? "No account is connected." : undefined;
  }
}

export function FreeHour({
  at,
  channel,
  onFill,
  drop,
}: {
  at: Date;
  channel: ChannelSummary | undefined;
  onFill: () => void;
  /** What a drag has to be, and what a drop does. Not on a phone. */
  drop?: { takes: (e: DragEvent) => boolean; onDrop: (e: DragEvent) => void };
}) {
  const [over, setOver] = useState(false);
  return (
    <button
      type="button"
      className={over ? "free-hour over" : "free-hour"}
      style={{ "--ch": channel?.palette.accent } as CSSProperties}
      aria-label={`Free hour of ${channel?.name}: ${on(at)}. Fill it`}
      onClick={onFill}
      onDragOver={(e) => {
        if (!drop?.takes(e)) return;
        e.preventDefault();
        e.stopPropagation();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false);
        if (!drop?.takes(e)) return;
        e.preventDefault();
        // The day under it would plan the video too.
        e.stopPropagation();
        drop.onDrop(e);
      }}
    >
      <time className="mono" dateTime={at.toISOString()}>
        {timeOf(at)}
      </time>
      <span>Free</span>
      <small className="two-lines" title={channel?.name}>
        {channel?.name}
      </small>
    </button>
  );
}

/** Which video takes this hour. */
export function FillHour({
  at,
  channel,
  videos,
  pending,
  onFill,
  onClose,
}: {
  at: Date;
  channel: ChannelSummary;
  videos: readonly Ready[];
  pending: boolean;
  onFill: (video: Ready) => void;
  onClose: () => void;
}) {
  const its = videos.filter(
    (v) => v.channelId === channel.id && v.platforms.length > 0,
  );
  return (
    <Modal
      labelledBy="fill-hour"
      className="sheet fill-hour"
      light
      onClose={onClose}
    >
      <SheetHead id="fill-hour" onClose={onClose}>
        {moment(at)}
      </SheetHead>
      <div className="modal-body">
        <p className="muted">
          A free hour of {channel.name}.{" "}
          {its.length
            ? "Choose the video that takes it."
            : "No finished video of this channel waits for a date."}
        </p>
        {its.length > 0 && (
          <ul>
            {its.map((v) => (
              <li key={v.videoId}>
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => onFill(v)}
                >
                  <Poster
                    video={{ ...v, coverAssetId: null, durationMs: null }}
                    palette={channel.palette}
                  />
                  <span>
                    <b>{v.title}</b>
                    <small>On {names(v.platforms)}</small>
                  </span>
                  <Icon name="chevron" size={13} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="modal-foot">
        <Link
          className="btn"
          to="/channels/$channelId"
          params={{ channelId: channel.id }}
          search={{ tab: "posting" }}
        >
          Change the hours
        </Link>
      </div>
    </Modal>
  );
}

export function Legend() {
  return (
    <p className="cal-legend">
      <span>
        <i />
        The Studio posts it
      </span>
      <span>
        <i className="hand" />
        You post it
      </span>
      <span>
        <i className="free" />
        Free hour
      </span>
    </p>
  );
}
