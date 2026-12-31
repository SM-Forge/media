import { FinalOutput, STEP_LABELS, type ChannelSummary } from "@media/schema";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useApi } from "./api.js";
import { useAssetUrl } from "./assets.js";
import { Problems } from "./channel-form.js";
import { Icon } from "./icons.js";
import { RetryStep } from "./jobs.js";
import { explain } from "./making.js";
import { lookedAt, nightTitle, type NightVideo } from "./night.js";
import { startsShort } from "./start-hour.js";
import { Poster, videoLength } from "./video-parts.js";

/** The finished file, in the card; watched to its end, it was looked at. */
function Film({ video }: { video: NightVideo }) {
  const api = useApi();
  const detail = useQuery({
    queryKey: ["video", video.id],
    queryFn: () => api.video(video.id),
  });
  const final = detail.data?.steps
    .filter((s) => s.kind === "final")
    .sort((a, b) => b.version - a.version)[0];
  const file = FinalOutput.safeParse(final?.output).data;
  const url = useAssetUrl(file?.videoAssetId);
  const problem = detail.error ?? url.error;
  if (problem) return <Problems error={problem} />;
  return (
    <video
      controls
      autoPlay
      playsInline
      src={url.data}
      aria-label={`The video ${video.title}`}
      onEnded={() => lookedAt(video.step)}
      onError={url.renew}
    />
  );
}

/** Where a video is that has neither finished nor failed. */
function underWay(video: NightVideo): string {
  if (!video.startedAt)
    return startsShort(new Date(video.startAt!), new Date());
  const { step } = video;
  const name = step ? STEP_LABELS[step.kind] : "";
  if (step?.status === "waiting_owner") return `${name}: it waits for you`;
  if (step?.status === "paused_usage_limit")
    return "Paused at a usage limit. It goes on by itself";
  return `Still being made: ${name.toLowerCase()}`;
}

function Row({
  video,
  channel,
}: {
  video: NightVideo;
  channel: ChannelSummary | undefined;
}) {
  const [playing, setPlaying] = useState(false);
  const { night, step } = video;
  const finished = night === "finished";
  const stopped = step?.failure === "cancelled";
  const failed = night === "failed" && step !== null;
  // Approved already: there is nothing left to decide about the film.
  const decide = finished && step?.kind === "final";
  const name = step ? STEP_LABELS[step.kind].toLowerCase() : "";
  const open = (words: string, main: boolean) => (
    <Link
      className={main ? "btn sm primary" : "btn sm"}
      to="/videos/$videoId"
      params={{ videoId: video.id }}
      aria-label={`${words}: ${video.title}`}
    >
      {words}
    </Link>
  );
  return (
    <li>
      <div className="row">
        <Poster video={video} palette={channel?.palette} />
        <div className="night-row-content">
          <span className="row-text">
            <b title={video.title}>{video.title}</b>
            <small>
              {channel && `${channel.name} · `}
              {finished ? (
                <>
                  {decide ? "Finished" : "Approved"}
                  {video.durationMs !== null &&
                    `, ${videoLength(video.durationMs)}`}
                </>
              ) : failed ? (
                <span className={stopped ? undefined : "failed"}>
                  {stopped
                    ? `You stopped the ${name}`
                    : `The ${name} did not work`}
                </span>
              ) : (
                underWay(video)
              )}
            </small>
            {failed && step.failure && !stopped && (
              <small>{explain(step.failure, step.cause)}</small>
            )}
          </span>
          <span className="actions">
            {finished && (
              <>
                <button
                  type="button"
                  className="btn sm"
                  aria-expanded={playing}
                  aria-label={`${playing ? "Close" : "Play"} ${video.title}`}
                  onClick={() => setPlaying(!playing)}
                >
                  <Icon name={playing ? "x" : "play"} size={12} />
                  {playing ? "Close" : "Play"}
                </button>
                {decide ? open("Check and approve", true) : open("Open", false)}
              </>
            )}
            {failed && (
              <>
                {open("See what happened", !!step.cause)}
                <RetryStep
                  step={step}
                  title={video.title}
                  className={step.cause ? "btn sm" : "btn sm primary"}
                />
              </>
            )}
            {!finished &&
              !failed &&
              open(
                step?.status === "waiting_owner" ? "Check it" : "Open",
                step?.status === "waiting_owner",
              )}
          </span>
        </div>
      </div>
      {playing && <Film video={video} />}
    </li>
  );
}

const COUNTS = [
  ["finished", "finished"],
  ["failed", "did not work"],
  ["making", "being made"],
  ["waiting", "waiting"],
] as const;

/** The first thing of the morning: what became of the videos set for the night. */
export function NightCard({
  videos,
  channels,
}: {
  videos: readonly NightVideo[];
  channels: readonly ChannelSummary[];
}) {
  const title = nightTitle(videos, new Date());
  const counts = COUNTS.flatMap(([night, words]) => {
    const n = videos.filter((v) => v.night === night).length;
    return n > 0 ? [`${n} ${words}`] : [];
  });
  return (
    <section className="card night" aria-label={title}>
      <div className="card-head">
        <h2>{title}</h2>
        <span className="muted">{counts.join(" · ")}</span>
      </div>
      <ul className="rows">
        {videos.map((v) => (
          <Row
            key={v.id}
            video={v}
            channel={channels.find((c) => c.id === v.channelId)}
          />
        ))}
      </ul>
    </section>
  );
}
