import type { ChannelSummary, VideoSummary, WorkerStatus } from "@media/schema";
import { STEP_LABELS } from "@media/schema";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useApi } from "./api.js";
import { EventList } from "./events.js";
import { Icon, type IconName } from "./icons.js";
import { jobName, JobLine, workerName } from "./jobs.js";
import { FAILURE_LABELS } from "./labels.js";
import { moment, REFRESH_MS, useStatus } from "./live.js";
import { JobFace } from "./making.js";
import { useShell } from "./shell.js";
import { QueryState } from "./status.js";
import { EmptyState, PageHead } from "./ui.js";

/** The finished videos and the events the page lists; the rest is one click away. */
const FINISHED = 5;
const LATEST = 8;

const plural = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

function Card({
  title,
  count,
  action,
  children,
}: {
  title: string;
  count?: number;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="card" aria-label={title}>
      <div className="card-head">
        <h2>{title}</h2>
        {count !== undefined && <span className="muted">{count}</span>}
        {action && <div className="actions">{action}</div>}
      </div>
      {children}
    </section>
  );
}

function Metric({
  icon,
  label,
  value,
  unit,
}: {
  icon: IconName;
  label: string;
  value: number;
  unit: string;
}) {
  return (
    <div className="metric">
      <dt>
        <Icon name={icon} size={13} />
        {label}
      </dt>
      <dd>
        {value} <small>{unit}</small>
      </dd>
    </div>
  );
}

/** One video that asks for the owner, or that is finished: one click opens it. */
function VideoRow({
  video,
  channel,
  children,
}: {
  video: VideoSummary;
  channel: string | undefined;
  children: ReactNode;
}) {
  return (
    <li>
      <Link
        className="row"
        to="/videos/$videoId"
        params={{ videoId: video.id }}
      >
        <span className="row-text">
          <b>{video.title}</b>
          <small>
            {channel && `${channel} · `}
            {children}
          </small>
        </span>
        <span
          className={`status status-${video.status === "done" ? "done" : video.step!.status}`}
        >
          {video.status === "done"
            ? "Done"
            : video.step!.failure === "cancelled"
              ? "Stopped"
              : video.step!.status === "failed"
                ? "Failed"
                : "Your turn"}
        </span>
        <Icon name="chevron" size={13} />
      </Link>
    </li>
  );
}

const WORKER_TEXT: Record<WorkerStatus["state"], string> = {
  busy: "Working on a job",
  idle: "Ready for the next job",
  offline: "Not connected: jobs wait until it is back",
};

function Workers({ workers }: { workers: readonly WorkerStatus[] }) {
  // One that left matters only when no other is connected.
  const connected = workers.filter((w) => w.state !== "offline");
  const shown = connected.length > 0 ? connected : workers.slice(0, 1);
  if (shown.length === 0)
    return (
      <p className="card-note">
        No worker has connected yet. Jobs wait until one does.
      </p>
    );
  return (
    <ul className="rows">
      {shown.map((w) => (
        <li key={w.id} className="row">
          <span className={`dot dot-${w.state}`} />
          <span className="row-text">
            <b>{workerName(w)}</b>
            <small>
              {WORKER_TEXT[w.state]}
              {w.state === "offline" && ` (last seen ${moment(w.lastSeenAt)})`}
            </small>
          </span>
          {w.commit && (
            <span className="muted mono" title="The version it runs">
              {w.commit.slice(0, 7)}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

/** PRD FR-UI-3: what waits for the owner, what runs, what is finished, and the worker. */
export function InboxPage() {
  const api = useApi();
  const status = useStatus();
  const channels = useQuery({
    queryKey: ["channels", "all"],
    queryFn: () => api.channels({ archived: true }),
    refetchInterval: REFRESH_MS,
  });
  const videos = useQuery({
    queryKey: ["videos", "all"],
    queryFn: () => api.videos(),
    refetchInterval: REFRESH_MS,
  });
  const events = useQuery({
    queryKey: ["events", "latest"],
    queryFn: () => api.events({ limit: LATEST }),
    refetchInterval: REFRESH_MS,
  });
  const all = videos.data ?? [];
  const at = (s: "waiting_owner" | "failed") =>
    all.filter((v) => v.status === "in_progress" && v.step?.status === s);
  const waiting = at("waiting_owner");
  const failed = at("failed");
  const finished = all.filter((v) => v.status === "done");
  const jobs = status.data?.jobs ?? [];
  const running = jobs.filter((j) => j.state === "running").length;
  const names = new Map(channels.data?.map((c) => [c.id, c.name]));
  const ready = videos.data && channels.data && status.data;
  const styles = channels.data?.filter((c) => c.styleToReview) ?? [];
  const yours = waiting.length + failed.length + styles.length;
  const started = all.length > 0 || jobs.length > 0 || styles.length > 0;

  return (
    <section>
      <PageHead title="Inbox">
        {!ready
          ? "What needs you, what runs, and what is finished."
          : yours > 0
            ? `${styles.length > 0 ? plural(yours, "thing needs", "things need") : plural(yours, "video needs", "videos need")} you. Open one, check it and decide; the rest runs by itself.`
            : jobs.length > 0
              ? "Nothing needs you right now. The studio is working."
              : "Nothing needs you right now, and nothing is running."}
      </PageHead>
      <QueryState
        pending={!ready}
        shape="inbox"
        error={videos.error ?? channels.error ?? status.error}
        retry={() => {
          void videos.refetch();
          void channels.refetch();
          void status.refetch();
        }}
      />
      {ready && !started && <FirstVideo channels={channels.data} />}
      {ready && started && (
        <>
          <dl className="metrics">
            <Metric
              icon="eye"
              label="Waiting for you"
              value={waiting.length + styles.length}
              unit={waiting.length + styles.length === 1 ? "gate" : "gates"}
            />
            <Metric
              icon="alert"
              label="Failed or stopped"
              value={failed.length}
              unit="to start again"
            />
            <Metric
              icon="bolt"
              label="Running"
              value={running}
              unit={`+ ${jobs.length - running} waiting`}
            />
            <Metric
              icon="check"
              label="Finished"
              value={finished.length}
              unit={finished.length === 1 ? "video" : "videos"}
            />
          </dl>
          <div className="columns">
            <div>
              <Card title="Needs you" count={yours}>
                {yours === 0 ? (
                  <p className="card-note">Every gate is clear.</p>
                ) : (
                  <ul className="rows">
                    {styles.map((c) => (
                      <li key={c.id}>
                        <Link
                          className="row"
                          to="/channels/$channelId"
                          params={{ channelId: c.id }}
                          search={{ tab: "references" }}
                        >
                          <span className="row-text">
                            <b>{c.name}</b>
                            <small>
                              A STYLE.md from its references is ready for your
                              review
                            </small>
                          </span>
                          <span className="status status-waiting_owner">
                            Your turn
                          </span>
                          <Icon name="chevron" size={13} />
                        </Link>
                      </li>
                    ))}
                    {[...failed, ...waiting].map((v) => (
                      <VideoRow
                        key={v.id}
                        video={v}
                        channel={names.get(v.channelId)}
                      >
                        {STEP_LABELS[v.step!.kind]} v{v.step!.version}
                        {v.step!.failure
                          ? `: ${FAILURE_LABELS[v.step!.failure]}`
                          : v.step!.status === "failed"
                            ? " failed"
                            : " is ready for your review"}
                      </VideoRow>
                    ))}
                  </ul>
                )}
              </Card>
              <Card title="In progress" count={jobs.length}>
                {jobs.length === 0 ? (
                  <p className="card-note">No job is running or waiting.</p>
                ) : (
                  <ul className="rows">
                    {jobs.map((j) => (
                      <li
                        key={j.stepId ?? j.scanId ?? j.styleRunId ?? j.takeId}
                        className="row row-job"
                      >
                        <span className="row-who">
                          <JobFace
                            job={j}
                            channel={channels.data.find(
                              (c) => c.id === j.channelId,
                            )}
                          />
                          <span className="row-text">
                            <b>
                              {j.videoId ? (
                                <Link
                                  to="/videos/$videoId"
                                  params={{ videoId: j.videoId }}
                                >
                                  {j.videoTitle}
                                </Link>
                              ) : j.styleRunId ? (
                                <Link
                                  to="/channels/$channelId"
                                  params={{ channelId: j.channelId! }}
                                  search={{ tab: "references" }}
                                >
                                  STYLE.md for {j.channelName}
                                </Link>
                              ) : j.channelId ? (
                                <Link
                                  to="/topics"
                                  search={{ channel: j.channelId }}
                                >
                                  Topics for {j.channelName}
                                </Link>
                              ) : (
                                <Link to="/voices">Voices</Link>
                              )}
                            </b>
                            <small>
                              {j.channelName && `${j.channelName} · `}
                              {jobName(j)}
                              {(j.stepVersion ?? 1) > 1 && ` v${j.stepVersion}`}
                            </small>
                          </span>
                        </span>
                        <JobLine job={j} />
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
              <Card
                title="Finished"
                count={finished.length}
                action={
                  <Link className="btn ghost sm" to="/videos" search={{}}>
                    All videos
                  </Link>
                }
              >
                {finished.length === 0 ? (
                  <p className="card-note">
                    A video lands here with its file and its texts once you
                    approved its last step.
                  </p>
                ) : (
                  <ul className="rows">
                    {finished.slice(0, FINISHED).map((v) => (
                      <VideoRow
                        key={v.id}
                        video={v}
                        channel={names.get(v.channelId)}
                      >
                        Ready to publish
                      </VideoRow>
                    ))}
                  </ul>
                )}
              </Card>
            </div>
            <div>
              <Card title="Worker">
                <Workers workers={status.data.workers} />
              </Card>
              <Card
                title="Latest activity"
                action={
                  <Link className="btn ghost sm" to="/activity" search={{}}>
                    See all
                  </Link>
                }
              >
                {events.data?.events.length === 0 && (
                  <p className="card-note">Nothing has happened yet.</p>
                )}
                {events.error && (
                  <p className="card-note" role="alert">
                    The activity could not be loaded.
                  </p>
                )}
                <EventList events={events.data?.events ?? []} />
              </Card>
            </div>
          </div>
        </>
      )}
    </section>
  );
}

/** FR-UI-2: an empty Studio says what to do first. */
function FirstVideo({ channels }: { channels: readonly ChannelSummary[] }) {
  const { newVideo } = useShell();
  const hasChannel = channels.some((c) => !c.archivedAt);
  return hasChannel ? (
    <EmptyState
      icon="inbox"
      title="Make your first video."
      action={
        <button
          type="button"
          className="btn primary"
          onClick={() => newVideo()}
        >
          New video
        </button>
      }
    >
      Give a topic, a page or an app. Each step that needs your decision lands
      here.
    </EmptyState>
  ) : (
    <EmptyState
      icon="broadcast"
      title="Start with a channel."
      action={
        <Link className="btn primary" to="/channels/new">
          Create a channel
        </Link>
      }
    >
      A channel holds the brand, the voice and the style of its videos. Then
      each video that needs you lands here.
    </EmptyState>
  );
}
