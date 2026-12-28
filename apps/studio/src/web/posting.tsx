import {
  phaseOf,
  PLATFORM_LABELS,
  type CalendarPost,
  type ChannelPosting,
  type PostingChange,
  type PostingOverview,
  type PostPhase,
} from "@media/schema";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useApi } from "./api.js";
import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { Icon, type IconName } from "./icons.js";
import { clock } from "./live.js";
import { useUi } from "./ui.js";
import "./posting.css";

// When and how the channels post (PRD FR-PO-3 to FR-PO-5), for every page: the
// settings, a channel's pause, and the one Stop for everything.

const KEY = ["posting"];
export const videos = (n: number) => `${n} ${n === 1 ? "video" : "videos"}`;

export function usePosting() {
  const api = useApi();
  const cache = useQueryClient();
  const { toast, confirm } = useUi();
  const overview = useQuery({
    queryKey: KEY,
    queryFn: api.posting,
    refetchInterval: 60_000,
  });
  const saved = (now: PostingOverview) => {
    cache.setQueryData(KEY, now);
    void cache.invalidateQueries({ queryKey: ["calendar"] });
  };
  const failed = (error: Error) =>
    toast({
      kind: "error",
      text: "Posting did not change",
      detail: error.message,
    });
  const stop = useMutation({
    mutationFn: api.stopPosting,
    onSuccess: (now) => {
      saved(now);
      toast(
        now.stopped
          ? {
              text: "All posting is stopped",
              detail: now.stuck.length
                ? `${videos(new Set(now.stuck.map((s) => s.videoId)).size)} could not be taken back yet`
                : "Every video keeps its hour",
            }
          : { text: "Posting is on again" },
      );
    },
    onError: failed,
  });
  const change = useMutation({
    mutationFn: ({ id, set }: { id: string; set: PostingChange }) =>
      api.changePosting(id, set),
    onSuccess: saved,
  });
  const note = useMutation({
    mutationFn: (what: "seenAway" | "tryPlatforms") => api[what](),
    onSuccess: saved,
    onError: failed,
  });
  const pause = (id: string, paused: boolean) =>
    change.mutate({ id, set: { paused } }, { onError: failed });
  const channels = overview.data?.channels ?? [];
  const setStopped = async (stopped: boolean) => {
    const n = channels.reduce((sum, c) => sum + c.planned, 0);
    if (
      !stopped ||
      (await confirm({
        title: "Stop all posting?",
        body: `Nothing goes out by itself any more, on any channel. ${videos(n)} ${n === 1 ? "goes" : "go"} on hold and ${n === 1 ? "keeps its" : "keep their"} hour. What YouTube has already is taken back now. What is online stays online, and new videos are still made.`,
        confirm: "Stop all posting",
        danger: true,
      }))
    )
      stop.mutate(stopped);
  };
  return {
    overview,
    stopped: overview.data?.stopped ?? false,
    /** Some channel has an account: until then the owner posts everything. */
    active: channels.some((c) => c.accounts.length > 0),
    of: (channelId: string): ChannelPosting | undefined =>
      channels.find((c) => c.channelId === channelId),
    pending: stop.isPending || change.isPending || note.isPending,
    /** The way to what a platform has although it should not go out. */
    manage: ({ videoId, platform }: CalendarPost): string | null =>
      overview.data?.stuck.find(
        (s) => s.videoId === videoId && s.platform === platform,
      )?.link ?? null,
    note: note.mutate,
    setStopped: (stopped: boolean) => void setStopped(stopped),
    change,
    pause,
  };
}
export type Posting = ReturnType<typeof usePosting>;

/** What a post is now; a channel whose settings are not there yet says no more than its state. */
export function phaseIn(
  post: CalendarPost,
  posting: Pick<Posting, "of" | "stopped">,
  now: number,
): PostPhase {
  const its = posting.of(post.channelId);
  return phaseOf(
    post,
    {
      // A video of the Autopilot follows its own rule (ADR-M27).
      before: post.autopilot?.before ?? its?.before ?? "nothing",
      noticeHours: its?.noticeHours ?? 0,
      lateHours: its?.lateHours ?? 24,
      paused: its?.paused ?? false,
      stopped: posting.stopped,
    },
    now,
  );
}

/** The one Stop, beside every page (FR-PO-5). Not there while nothing could go out. */
export function PostingRow() {
  const { active, stopped, overview, pending, setStopped } = usePosting();
  if (!active && !stopped) return null;
  const n = overview.data!.channels.filter(
    (c) => c.accounts.length > 0 && !c.paused,
  ).length;
  const state = stopped
    ? "Stopped on every channel"
    : `By itself on ${n} ${n === 1 ? "channel" : "channels"}`;
  return (
    <div
      className={stopped ? "auto-row" : "auto-row on"}
      title={`Posting: ${state}`}
    >
      <Icon name="send" />
      <div>
        <b>Posting</b>
        <small>{state}</small>
      </div>
      <button
        type="button"
        role="switch"
        className="switch"
        aria-label="Posting on every channel"
        aria-checked={!stopped}
        disabled={pending}
        onClick={() => setStopped(!stopped)}
      />
    </div>
  );
}

function Note({
  icon,
  kind,
  title,
  action,
  children,
}: {
  icon: IconName;
  kind: "bad" | "warn";
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className={`post-note ${kind}`} role="status">
      <Icon name={icon} size={15} />
      <div>
        <b>{title}</b>
        {children}
      </div>
      {action}
    </div>
  );
}

/** What the owner must know on every page about posting (FR-PO-5, FR-PO-7). */
export function PostingNotes({ posting }: { posting: Posting }) {
  const { overview, stopped, pending, note, setStopped } = posting;
  const { stuck = [], silent = null, away = null } = overview.data ?? {};
  const button = (label: string, run: () => void) => (
    <button type="button" className="btn sm" disabled={pending} onClick={run}>
      {label}
    </button>
  );
  return (
    <>
      {stopped && (
        <Note
          icon="pause"
          kind="bad"
          title="All posting is stopped"
          action={button("Switch it on again", () => setStopped(false))}
        >
          <span>
            Nothing goes out by itself, on any channel. Every video keeps its
            hour.
          </span>
        </Note>
      )}
      {stuck.length > 0 && (
        <Note
          icon="alert"
          kind="bad"
          title={`${stuck.length === 1 ? "One post" : `${stuck.length} posts`} could not be taken back or changed yet`}
        >
          <span>
            The Studio goes on trying. To be sure, do it there yourself:
          </span>
          <ul>
            {stuck.map((s) => (
              <li key={`${s.videoId}/${s.platform}`}>
                <Link
                  to="/posts/$videoId/$platform"
                  params={{ videoId: s.videoId, platform: s.platform }}
                >
                  {s.title}
                </Link>
                {": "}
                {s.link ? (
                  <a href={s.link} target="_blank" rel="noreferrer">
                    Open it on {PLATFORM_LABELS[s.platform]}
                  </a>
                ) : (
                  `on ${PLATFORM_LABELS[s.platform]}`
                )}
              </li>
            ))}
          </ul>
        </Note>
      )}
      {silent && (
        <Note
          icon="warning"
          kind="warn"
          title={`No answer from ${silent.platforms.map((p) => PLATFORM_LABELS[p]).join(", ")} since ${clock(silent.since)}`}
          action={button("Try now", () => note("tryPlatforms"))}
        >
          <span>
            The internet or the platform is away. The Studio tries again every
            minute, and looks first: nothing goes up twice.
          </span>
        </Note>
      )}
      {away && (
        <Note
          icon="moon"
          kind="warn"
          title={`The Studio was asleep or off from ${clock(away.from)} to ${clock(away.to)}`}
          action={button("OK", () => note("seenAway"))}
        >
          <span>
            A post missed its hour. If it is not too late, it goes out by itself
            now; else the calendar asks you.
          </span>
        </Note>
      )}
    </>
  );
}
