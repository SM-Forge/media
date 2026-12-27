import {
  phaseOf,
  type CalendarPost,
  type ChannelPosting,
  type PostingChange,
  type PostingOverview,
  type PostPhase,
} from "@media/schema";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useApi } from "./api.js";
import { Icon } from "./icons.js";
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
              detail: "Every video keeps its hour",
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
  const pause = (id: string, paused: boolean) =>
    change.mutate({ id, set: { paused } }, { onError: failed });
  const channels = overview.data?.channels ?? [];
  const setStopped = async (stopped: boolean) => {
    const n = channels.reduce((sum, c) => sum + c.planned, 0);
    if (
      !stopped ||
      (await confirm({
        title: "Stop all posting?",
        body: `Nothing goes out by itself any more, on any channel. ${videos(n)} ${n === 1 ? "goes" : "go"} on hold and ${n === 1 ? "keeps its" : "keep their"} hour. What is online stays online, and new videos are still made.`,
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
    pending: stop.isPending || change.isPending,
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
      before: its?.before ?? "nothing",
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

export function StoppedNote({ posting }: { posting: Posting }) {
  if (!posting.stopped) return null;
  return (
    <div className="post-note bad" role="status">
      <Icon name="pause" size={15} />
      <div>
        <b>All posting is stopped</b>
        <span>
          Nothing goes out by itself, on any channel. Every video keeps its
          hour.
        </span>
      </div>
      <button
        type="button"
        className="btn sm"
        disabled={posting.pending}
        onClick={() => posting.setStopped(false)}
      >
        Switch it on again
      </button>
    </div>
  );
}
