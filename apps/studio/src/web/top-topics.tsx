import type { ChannelTopic, ChannelTopics } from "@media/schema";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useApi } from "./api.js";
import { dayOf } from "./calendar-week.js";
import { SOURCE_LABELS } from "./labels.js";

/** How many of the best topics the dialog offers. */
const SHOWN = 3;

const SCANNING = new Set(["queued", "running"]);

const dayName = (date: string) =>
  new Date(`${date}T12:00`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
  });

/** Why there is nothing to choose, in one line. */
function whyNone({ latest, topics }: ChannelTopics, noSource: boolean) {
  if (latest && SCANNING.has(latest.status))
    return "A scan is running: its topics come soon.";
  if (latest?.status === "paused_usage_limit")
    return "The scan is paused at a usage limit.";
  if (latest?.status === "failed") return "The last scan failed.";
  if (topics.length > 0)
    return "Every topic of the last scan is used or dismissed.";
  if (noSource) return "This channel has no topic source.";
  return latest
    ? "The last scan has no topic to show."
    : "No scan of this channel yet.";
}

/**
 * The channel's best topics that are still new (PRD FR-TP-2), in the New video
 * dialog: one tap fills the form with one.
 */
export function TopTopics({
  channelId,
  picked,
  onPick,
  onUndo,
  onLeave,
}: {
  channelId: string;
  picked: ChannelTopic | undefined;
  onPick: (topic: ChannelTopic) => void;
  onUndo: () => void;
  /** Closes the dialog on the way to the Topics page. */
  onLeave: () => void;
}) {
  const api = useApi();
  const topics = useQuery({
    queryKey: ["topics", channelId],
    queryFn: () => api.topics(channelId),
    refetchInterval: (query) =>
      SCANNING.has(query.state.data?.latest?.status ?? "") ? 3_000 : false,
  });
  // Only a channel never scanned may lack a source: a scan needs one.
  const channel = useQuery({
    queryKey: ["channel", channelId],
    queryFn: () => api.channel(channelId),
    enabled: topics.data?.latest === null,
  });
  const best = topics.data?.topics
    .filter((t) => t.status === "new")
    .slice(0, SHOWN);
  const date = topics.data?.topicsDate;

  const more = (words: string): ReactNode => (
    <Link to="/topics" search={{ channel: channelId }} onClick={onLeave}>
      {words}
    </Link>
  );
  if (!topics.data)
    return (
      <p className="muted top-none" role="status">
        {topics.error
          ? "The topics could not be loaded."
          : "Looking for topics…"}
      </p>
    );
  // A topic taken elsewhere leaves the list; the one in the form stays in sight.
  const rows =
    picked && !best!.some((t) => t.id === picked.id)
      ? [picked, ...best!].slice(0, SHOWN)
      : best!;
  if (rows.length === 0)
    return (
      <p className="muted top-none">
        {whyNone(topics.data, channel.data?.topicSources.length === 0)}{" "}
        {more("Open Topics")}
      </p>
    );
  return (
    <div className="field top-topics">
      <span className="top-head">
        <span>
          Best topics
          {date && date !== dayOf(new Date()) && ` of ${dayName(date)}`}
        </span>
        {picked ? (
          <button type="button" className="btn ghost sm" onClick={onUndo}>
            Undo
          </button>
        ) : (
          more("All topics")
        )}
      </span>
      <ul>
        {rows.map((t) => (
          <li key={t.id}>
            <button
              type="button"
              aria-pressed={picked?.id === t.id}
              title={`${t.title}\n${t.why}`}
              onClick={() => (picked?.id === t.id ? onUndo() : onPick(t))}
            >
              <b title="Score out of 100">{t.score}</b>
              <span className="two-lines">{t.title}</span>
              <small>
                {SOURCE_LABELS[t.source.type]} · {t.why}
              </small>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
