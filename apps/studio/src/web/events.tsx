import { useHostWords } from "./host.js";
import { PlatformIcon } from "./platform-icon.js";
import {
  PLATFORM_LABELS,
  STEP_LABELS,
  type EventType,
  type StepKind,
  type StudioEvent,
  hostWords,
} from "@media/schema";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { Icon, type IconName } from "./icons.js";
import { AGENT_LABELS, FAILURE_LABELS, whyFailed } from "./labels.js";
import { clock, dayLabel, moment } from "./live.js";

const ICONS: Partial<Record<EventType, IconName>> = {
  video_created: "film",
  video_deleted: "trash",
  video_files_deleted: "trash",
  video_film_kept: "film",
  video_start_moved: "calendar",
  video_started: "film",
  video_done: "check",
  video_rejected: "x",
  job_started: "bolt",
  attempt_failed: "warning",
  gate_opened: "eye",
  step_auto_approved: "check",
  step_kept: "check",
  step_approved: "check",
  step_cancelled: "stop",
  step_failed: "alert",
  usage_limit: "clock",
  scan_started: "radar",
  scan_done: "radar",
  scan_paused: "clock",
  scan_failed: "alert",
  scan_cancelled: "stop",
  topic_dismissed: "x",
  topic_restored: "refresh",
  style_started: "pencil",
  style_attempt_failed: "warning",
  style_ready: "eye",
  style_paused: "clock",
  style_failed: "alert",
  style_cancelled: "stop",
  style_used: "check",
  style_dismissed: "x",
  avatar_saved: "smile",
  avatar_approved: "check",
  voice_created: "mic",
  voice_version_saved: "mic",
  voice_deleted: "mic",
  voice_assigned: "mic",
  voice_test_done: "mic",
  video_voice_changed: "mic",
  library_item_added: "layers",
  library_item_deleted: "layers",
  sound_banned: "volume",
  sound_unbanned: "volume",
  post_planned: "calendar",
  post_moved: "calendar",
  post_removed: "calendar",
  post_stopped: "stop",
  post_due: "calendar",
  post_published: "check",
  post_asked: "help",
  post_failed: "alert",
  post_stuck: "warning",
  account_problem: "warning",
  post_reminders_changed: "bell",
  sample_added: "package",
  sample_removed: "package",
  global_auto_changed: "bolt",
  autopilot_paused: "warning",
  autopilot_asked: "hand",
  storage_high: "warning",
};
const iconOf = (type: EventType): IconName =>
  ICONS[type] ?? (type.startsWith("channel_") ? "broadcast" : "sliders");

const inSentence = (kind: StepKind) => STEP_LABELS[kind].toLowerCase();
const gigabytes = (bytes: number) => (bytes / 1e9).toFixed(1);

/** Who did it (FR-UI-4). */
export function actorOf(e: StudioEvent): string {
  switch (e.actor) {
    case "owner":
      return "You";
    case "agent":
      return e.agent ? AGENT_LABELS[e.agent] : "An agent";
    case "worker":
      return "The worker";
    case "system":
      return "The Studio";
  }
}

/** What happened, in one plain sentence. */
export function sentence(e: StudioEvent, words = hostWords()): string {
  const { data } = e;
  const step = e.stepKind ? inSentence(e.stepKind) : "topic scan";
  const who = actorOf(e);
  const why = data.reason ? `: ${whyFailed(data.reason, data.cause)}` : "";
  const on = data.platforms?.map((p) => PLATFORM_LABELS[p]).join(", ") ?? "";
  const planned = data.plannedAt ? ` for ${moment(data.plannedAt)}` : "";
  const name = data.name ?? e.channelName ?? "";
  switch (e.type) {
    case "video_deleted":
      return "You deleted a video";
    case "video_files_deleted":
      return "You deleted the files of the video";
    case "video_film_kept":
      return data.on
        ? "You kept the film past its 60 days"
        : "You let the film go: it expires again";
    case "video_created":
      return data.plannedAt
        ? `You set the start of the video to ${moment(data.plannedAt)}`
        : e.actor === "owner"
          ? "You started the video"
          : "The Autopilot started the video";
    case "video_start_moved":
      return `You moved the start of the video${data.plannedAt ? ` to ${moment(data.plannedAt)}` : ""}`;
    case "video_started":
      return e.actor === "owner"
        ? "You started the video before its hour"
        : "The video started at its hour";
    case "video_done":
      return "The video is finished";
    case "video_rejected":
      return `You rejected the video at its ${step}`;
    case "job_started":
      return `The worker started the ${step}${(data.attempt ?? 1) > 1 ? `, attempt ${data.attempt}` : ""}`;
    case "attempt_failed":
      return `The ${step} did not work${why}. It is tried again`;
    case "gate_opened":
      return data.beside
        ? "The storyboard and the voice are waiting for you"
        : `The ${step} is waiting for you`;
    case "step_auto_approved":
      return `The ${step} passed its gate by itself`;
    case "step_kept":
      return `The ${step} was kept: nothing it uses changed`;
    case "step_approved":
      return `You approved the ${step}`;
    case "step_edited":
      return `You edited the ${step}`;
    case "step_regenerated":
      return `You asked for a new ${step}`;
    case "step_retried":
      return `You started the ${step} again`;
    case "step_cancelled":
    case "scan_cancelled":
      return `You stopped the ${step}`;
    case "step_failed":
    case "scan_failed":
      return `The ${step} failed${why}`;
    case "step_mode_changed":
      return `You set the ${step} to ${data.mode ?? "the channel's own mode"}`;
    case "video_voice_changed":
      return data.name
        ? `You gave this video the voice ${name}${data.version ? `, version ${data.version}` : ""}`
        : "You gave this video its channel's voice";
    case "usage_limit":
    case "scan_paused":
      return `The ${step} is paused${data.retryAt ? ` until ${moment(data.retryAt)}` : ""}: ${FAILURE_LABELS.usage_limit}`;
    case "scan_started":
      return `${who} started a topic scan`;
    case "scan_done":
      return `The topic scan found ${data.topics === 1 ? "1 topic" : `${data.topics ?? 0} topics`}`;
    case "topic_dismissed":
      return "You dismissed a topic";
    case "topic_restored":
      return "You took a dismissed topic back";
    case "channel_created":
      return `You created the channel ${name}`;
    case "channel_imported":
      return `You imported the channel ${name}`;
    case "channel_updated":
      return `You changed the channel ${name}`;
    case "channel_archived":
      return `You archived the channel ${name}`;
    case "channel_restored":
      return `You restored the channel ${name}`;
    case "channel_deleted":
      return `You deleted the channel ${name}`;
    case "style_started":
      return "You asked for a STYLE.md from the reference videos";
    case "style_attempt_failed":
      return `The STYLE.md did not work${why}. It is tried again`;
    case "style_ready":
      return "The new STYLE.md is waiting for you";
    case "style_paused":
      return `The STYLE.md is paused: ${FAILURE_LABELS.usage_limit}`;
    case "style_failed":
      return `The STYLE.md was not written${why}`;
    case "style_cancelled":
      return "You stopped the STYLE.md";
    case "style_used":
      return "You gave the channel its new STYLE.md";
    case "style_dismissed":
      return "You discarded the new STYLE.md";
    case "avatar_saved":
      return `You saved version ${data.version ?? 1} of the avatar`;
    case "avatar_approved":
      return `You approved version ${data.version ?? 1} of the avatar`;
    case "voice_created":
      return `You saved the voice ${name}`;
    case "voice_version_saved":
      return `You saved version ${data.version ?? 1} of the voice ${name}`;
    case "voice_deleted":
      return `You deleted the voice ${name}`;
    case "voice_test_done":
      return name
        ? `You preferred ${name} in a blind test`
        : "Your blind test ended in a tie";
    case "voice_assigned":
      return `You gave the channel ${e.channelName ?? ""} the voice ${name}, version ${data.version ?? 1}`;
    case "library_item_added":
      return `You added ${name} to the library`;
    case "library_item_deleted":
      return `You deleted ${name} from the library`;
    case "sound_banned":
      return `You never want to hear the sound “${name}” again`;
    case "sound_unbanned":
      return `You allowed the sound “${name}” again`;
    case "post_planned":
      return e.actor === "owner"
        ? `You planned the post on ${on}${planned}`
        : `The post on ${on} is planned${planned}`;
    case "post_moved":
      return `You moved the post on ${on}${data.plannedAt ? ` to ${moment(data.plannedAt)}` : ""}`;
    case "post_removed":
      return `You took the post on ${on} off the calendar`;
    case "post_stopped":
      return e.actor === "owner"
        ? `You took ${on} off the channel, so the post there is stopped`
        : `The post on ${on} is stopped: the channel does not post there`;
    case "post_due":
      return `The post on ${on} is due`;
    case "post_asked":
      return data.why === "unsure"
        ? `Is it online on ${on}? The Studio cannot tell`
        : data.why === "yes"
          ? `The post on ${on} needs your yes${planned}`
          : data.why === "stop"
            ? `The post on ${on} goes out unless you stop it${planned}`
            : `The post on ${on} missed its hour. Post it anyway?`;
    case "post_failed":
      return `The post is not on ${on}: the Studio has stopped trying`;
    case "post_stuck":
      return `The Studio could not stop or change the post on ${on}`;
    case "post_published":
      if (e.actor === "system") return `The post is online on ${on}`;
      return data.on
        ? `You posted it on ${on}`
        : `You said it is not on ${on} after all`;
    case "account_problem":
      if (data.why === "ends")
        return `The access to the account on ${on} ends soon: sign in again before that`;
      return `The account on ${on} needs you: the Studio cannot post there now`;
    case "post_reminders_changed":
      return `You turned the Telegram messages about posts ${data.on ? "on" : "off"}`;
    case "sample_added":
      return "You added the sample workspace";
    case "sample_removed":
      return "You removed the sample workspace";
    case "global_auto_changed":
      return e.actor === "system"
        ? "Autopilot has replaced the switch “Global auto”. Videos in work go on without stops, as before. New ones wait where their channel says so"
        : `You turned global auto ${data.on ? "on" : "off"}`;
    case "autopilot_paused":
      return `The Autopilot of ${name} paused itself: 3 videos in a row failed or still had a fault after the repair`;
    case "autopilot_asked":
      return (
        {
          topic: `${name} waits for a topic: pick one of three`,
          no_topic: `No idea was good enough for the next hour of ${name}`,
          sensitive: `The Autopilot left out a sensitive topic for ${name}`,
          limits: "The AI is used up: the Autopilot waits",
          week_share: "Your weekly share of the AI is used",
          account: `${name} has no account to post to`,
          asleep: `The Studio was ${words.gone}, and a post missed its hour`,
        }[
          data.why as
            | "topic"
            | "no_topic"
            | "sensitive"
            | "limits"
            | "week_share"
            | "account"
            | "asleep"
        ] ?? "The Autopilot waits for you"
      );
    case "storage_high":
      return `The storage is almost full: ${gigabytes(data.bytes ?? 0)} GB used`;
  }
}

/** Who did it, unless the sentence starts with it. */
const by = (e: StudioEvent) =>
  sentence(e).startsWith(`${actorOf(e)} `) ? undefined : actorOf(e);

/** The page that shows what the event is about. */
export function EventLink({
  event: e,
  className,
  onClick,
  children,
}: {
  event: StudioEvent;
  className?: string;
  onClick?: (() => void) | undefined;
  children: ReactNode;
}) {
  const props = { className, onClick, children };
  const [platform] = e.data.platforms ?? [];
  if (
    e.videoId &&
    platform &&
    /^post_(asked|failed|stuck|stopped)$/.test(e.type)
  )
    return (
      <Link
        {...props}
        to="/posts/$videoId/$platform"
        params={{ videoId: e.videoId, platform }}
      />
    );
  if (e.type.startsWith("post_"))
    return (
      <Link
        {...props}
        to="/calendar"
        search={
          e.videoId
            ? {
                video: e.videoId,
                ...(platform && { platform }),
              }
            : {}
        }
      />
    );
  if (e.videoId)
    return (
      <Link {...props} to="/videos/$videoId" params={{ videoId: e.videoId }} />
    );
  if (e.type.startsWith("library_"))
    return (
      <Link
        {...props}
        to="/library"
        search={e.channelId ? { channel: e.channelId } : {}}
      />
    );
  if (e.channelId && /^(scan|topic)_/.test(e.type))
    return <Link {...props} to="/topics" search={{ channel: e.channelId }} />;
  if (e.channelId && e.type.startsWith("style_"))
    return (
      <Link
        {...props}
        to="/channels/$channelId"
        params={{ channelId: e.channelId }}
        search={{ tab: "references" }}
      />
    );
  if (e.channelId && e.type === "account_problem")
    return (
      <Link
        {...props}
        to="/channels/$channelId"
        params={{ channelId: e.channelId }}
        search={{ tab: "accounts" }}
      />
    );
  if (e.channelId && e.type.startsWith("avatar_"))
    return (
      <Link
        {...props}
        to="/avatars/$channelId"
        params={{ channelId: e.channelId }}
      />
    );
  if (e.type.startsWith("voice_") && !e.channelId)
    return <Link {...props} to="/voices" />;
  if (e.channelId)
    return (
      <Link
        {...props}
        to="/channels/$channelId"
        params={{ channelId: e.channelId }}
      />
    );
  if (e.type === "sample_added" || e.type === "sample_removed")
    return <Link {...props} to="/help" />;
  if (e.type === "global_auto_changed")
    return <Link {...props} to="/autopilot/guardrails" />;
  return <Link {...props} to="/activity" search={{}} />;
}

/** Events by day, newest first; each one opens what it is about. */
export function EventList({
  events,
  unread = false,
  onOpen,
}: {
  events: readonly StudioEvent[];
  /** Marks the ones not read yet: for the notification centre. */
  unread?: boolean;
  onOpen?: (event: StudioEvent) => void;
}) {
  const words = useHostWords();
  const now = new Date();
  const days = new Map<string, StudioEvent[]>();
  for (const e of events) {
    const day = dayLabel(e.at, now);
    days.set(day, [...(days.get(day) ?? []), e]);
  }
  return (
    <div className="events">
      {[...days].map(([day, list]) => (
        <section key={day} aria-label={day}>
          <h4>{day}</h4>
          <ul>
            {list.map((e) => (
              <li key={e.id}>
                <EventLink
                  event={e}
                  className={unread && !e.read ? "event unread" : "event"}
                  onClick={onOpen && (() => onOpen(e))}
                >
                  <span className="event-icon">
                    <Icon name={iconOf(e.type)} size={13} />
                  </span>
                  <span className="event-text">
                    <span>
                      {!!e.data.platforms?.length && (
                        <span className="event-platforms">
                          {e.data.platforms.map((p) => (
                            <PlatformIcon
                              key={p}
                              platform={p}
                              decorative
                              size={13}
                            />
                          ))}
                        </span>
                      )}
                      {sentence(e, words)}
                      {(e.stepVersion ?? 1) > 1 && (
                        <span className="muted"> (v{e.stepVersion})</span>
                      )}
                    </span>
                    <small>
                      {[by(e), e.videoTitle, e.channelName]
                        .filter(Boolean)
                        .join(" · ")}
                    </small>
                  </span>
                  {unread && !e.read && <span className="sr-only">Unread</span>}
                  <time dateTime={e.at}>{clock(e.at)}</time>
                </EventLink>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
