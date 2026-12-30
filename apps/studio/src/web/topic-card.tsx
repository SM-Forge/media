import type { TopicLibraryItem, VideoStatus } from "@media/schema";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { Icon } from "./icons.js";
import { SOURCE_LABELS } from "./labels.js";
import { moment } from "./live.js";
import { MakingEstimate } from "./topic-estimate.js";
import { PlanButton } from "./topic-plan.js";
import { TAB_LABELS } from "./topic-view.js";

const RING = 2 * Math.PI * 20;
/** The score out of 100, as a ring. */
export function Score({ score }: { score: number }) {
  const strength = score >= 80 ? "high" : score >= 65 ? "fair" : "low";
  return (
    <div
      className={`score score-${strength}`}
      role="img"
      aria-label={`Score ${score} out of 100`}
      title="Score out of 100"
    >
      <svg viewBox="0 0 44 44" aria-hidden="true">
        <circle cx="22" cy="22" r="20" />
        <circle
          cx="22"
          cy="22"
          r="20"
          strokeDasharray={`${(score / 100) * RING} ${RING}`}
        />
      </svg>
      {score}
    </div>
  );
}

export const shortDay = (day: string) =>
  new Date(`${day}T12:00`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });

/** What the day is of. Without a record of a video or dismissal it is the discovery. */
function dated(topic: TopicLibraryItem): string {
  if (topic.selection) return `Planned ${moment(topic.selection.hour)}`;
  const what = {
    selection: "Planned",
    video: "Video made",
    dismissal: "Dismissed",
    search: "Discovered",
    discovery: "Discovered",
  }[topic.daySource];
  return `${what} ${shortDay(topic.day)}`;
}

const SELECTION = {
  provisional: "Provisional",
  confirmed: "Confirmed",
  locked: "Locked",
  awaiting_approval: "Awaiting approval",
} as const;
const VIDEO: Record<VideoStatus, string> = {
  in_progress: "in progress",
  done: "done",
  rejected: "rejected",
};

function status(topic: TopicLibraryItem): string {
  const by = topic.selector === "owner" ? "me" : "Autopilot";
  return [
    TAB_LABELS[topic.tab],
    topic.selection && SELECTION[topic.selection.status],
    topic.selector && `by ${by}`,
    topic.video && `Video ${VIDEO[topic.video.status]}`,
    topic.eligible
      ? "Eligible"
      : topic.removed
        ? "Not eligible: you took it out of the plan"
        : "Not eligible",
  ]
    .filter(Boolean)
    .join(" · ");
}

export function TopicCard({
  topic,
  onPlan,
  onVideo,
  onDismiss,
  onRestore,
  busy,
  compact,
  showChannel,
}: {
  topic: TopicLibraryItem;
  onPlan: () => void;
  onVideo: () => void;
  onDismiss: () => void;
  onRestore: () => void;
  busy: boolean;
  compact: boolean;
  showChannel: boolean;
}) {
  const [open, setOpen] = useState(false);
  const video = topic.tab === "used" ? topic.video : null;
  return (
    <li className={`topic topic-${topic.tab}`}>
      <Score score={topic.score} />
      <div className="topic-text">
        <h3>
          <Link
            to="/topics/$channelId/$topicId"
            params={{ channelId: topic.channelId, topicId: topic.id }}
          >
            {topic.title}
          </Link>
        </h3>
        <p className="muted">
          {showChannel && `${topic.channelName} · `}
          {SOURCE_LABELS[topic.source.type]} · {topic.signal} ·{" "}
          <time dateTime={topic.selection?.hour ?? topic.day}>
            {dated(topic)}
          </time>
        </p>
        <p className="muted topic-status">{status(topic)}</p>
        {topic.selection && (
          <p className="muted topic-making">
            Making:{" "}
            <MakingEstimate
              topic={{
                id: topic.id,
                channelId: topic.channelId,
                hour: topic.selection.hour,
              }}
            />
          </p>
        )}
        {(!compact || open) && (
          <dl className="why">
            <dt>Why</dt>
            <dd>{topic.why}</dd>
            <dt>Angle</dt>
            <dd>{topic.angle}</dd>
          </dl>
        )}
      </div>
      <div className="actions">
        {compact && (
          <button
            type="button"
            className="btn ghost sm icon-only"
            aria-expanded={open}
            aria-label={`Why and angle of ${topic.title}`}
            title="Why and angle"
            onClick={() => setOpen(!open)}
          >
            <Icon name={open ? "chevronDown" : "chevron"} size={13} />
          </button>
        )}
        <a
          className="btn ghost sm icon-only"
          href={topic.url}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`Source of ${topic.title}`}
          title="Open the source"
        >
          <Icon name="link" size={13} />
        </a>
        <PlanButton topic={topic} onOpen={onPlan} />
        {topic.tab === "dismissed" ? (
          <button
            type="button"
            className="btn ghost sm"
            disabled={busy}
            onClick={onRestore}
          >
            Restore
          </button>
        ) : (
          topic.tab !== "used" && (
            <button
              type="button"
              className="btn ghost sm"
              disabled={busy}
              onClick={onDismiss}
            >
              Dismiss
            </button>
          )
        )}
        {video ? (
          <Link
            className="btn sm"
            to="/videos/$videoId"
            params={{ videoId: video.id }}
          >
            Open its video
          </Link>
        ) : (
          <button
            type="button"
            className="btn primary sm"
            disabled={busy}
            onClick={onVideo}
          >
            Make a video
          </button>
        )}
      </div>
    </li>
  );
}
