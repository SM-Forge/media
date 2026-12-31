import { PlatformIcon } from "./platform-icon.js";
import {
  STEP_LABELS,
  waitsForItsHour,
  type ChannelSummary,
  type TopicInput,
  type VideoSummary,
} from "@media/schema";
import type { CSSProperties } from "react";
import { useAssetUrl } from "./assets.js";
import { STEP_STATE_LABELS, stepState } from "./labels.js";
import { startsShort } from "./start-hour.js";
import { thumbnailOf } from "./thumbnail-video.js";
import { bothWait } from "./video-filter.js";

// What a video looks like in a list: its picture, its steps and where it is.

type Palette = ChannelSummary["palette"];

/** `0:42`. */
export function videoLength(ms: number): string {
  const s = Math.round(ms / 1_000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Where the topic comes from, in a few words. */
export function topicLabel(topic: TopicInput): string {
  if (topic.type === "url") return `Page: ${new URL(topic.url).hostname}`;
  if (topic.type === "app")
    return `App: ${topic.repo.split("/").filter(Boolean).at(-1)}`;
  return "Your own topic";
}

/** The status of the video, or of the step it is at. */
export function videoState(v: VideoSummary): { tone: string; text: string } {
  if (v.status === "done") return { tone: "done", text: "Done" };
  if (v.status === "rejected") return { tone: "rejected", text: "Rejected" };
  if (waitsForItsHour(v))
    return {
      tone: "pending",
      text: startsShort(new Date(v.startAt!), new Date()),
    };
  if (!v.step) return { tone: "in_progress", text: "In progress" };
  if (bothWait(v))
    return {
      tone: "waiting_owner",
      text: "Storyboard and voice: waiting for you",
    };
  const { kind, status, failure } = v.step;
  const at =
    status === "waiting_owner"
      ? "your turn"
      : failure === "cancelled"
        ? "stopped"
        : status === "paused_usage_limit"
          ? "paused"
          : STEP_STATE_LABELS[status].toLowerCase();
  return { tone: status, text: `${STEP_LABELS[kind]}: ${at}` };
}

/** One mark per step that started, in the colour of its status. */
export function Track({ video }: { video: VideoSummary }) {
  if (video.steps.length === 0) return null;
  return (
    <span className={`track track-${video.status}`}>
      {video.steps.map((s) => {
        const state = stepState(video, s);
        return (
          <i
            key={s.kind}
            className={`track-${state}`}
            title={`${STEP_LABELS[s.kind]}: ${STEP_STATE_LABELS[state].toLowerCase()}`}
          />
        );
      })}
    </span>
  );
}

export function ChannelTag({
  channel,
}: {
  channel: ChannelSummary | undefined;
}) {
  return (
    <span className="chan">
      <i style={{ background: channel?.palette.accent }} />
      <span className="chan-name two-lines" title={channel?.name}>
        {channel?.name ?? "…"}
      </span>
      <span className="channel-platforms">
        {channel?.platforms.map((p) => (
          <PlatformIcon key={p} platform={p} size={12} />
        ))}
      </span>
    </span>
  );
}

/** The video's title in its channel's colours; its thumbnail or its cover once it has one. */
export function Poster({
  video,
  palette,
  large = false,
}: {
  video: Pick<VideoSummary, "title" | "coverAssetId" | "durationMs">;
  palette: Palette | undefined;
  /** In the grid: with the cover and the length. */
  large?: boolean;
}) {
  const cover = useAssetUrl(
    thumbnailOf(video) ?? (large ? video.coverAssetId : null) ?? undefined,
  );
  return (
    <span
      className={large ? "poster" : "poster small"}
      aria-hidden="true"
      style={
        palette &&
        ({
          "--p-bg": palette.bg,
          "--p-grid": palette.grid,
          "--p-fg": palette.fg,
          "--p-card": palette.card,
          "--p-muted": palette.muted,
          "--p-accent": palette.accent,
        } as CSSProperties)
      }
    >
      <span className="poster-title">{video.title}</span>
      <span className="poster-card">
        <i />
        <i />
        <i />
      </span>
      {cover.data && <img src={cover.data} alt="" />}
      {large && video.durationMs !== null && (
        <span className="poster-length">{videoLength(video.durationMs)}</span>
      )}
    </span>
  );
}
