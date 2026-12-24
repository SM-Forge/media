import type {
  ChannelTopic,
  TopicSource,
  TrendScanSummary,
} from "@media/schema";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, getRouteApi, useNavigate } from "@tanstack/react-router";
import { useApi } from "./api.js";
import { Problems } from "./channel-form.js";
import { JobLine, useJobs } from "./jobs.js";
import { QueryState } from "./status.js";
import { EmptyState, PageHead } from "./ui.js";

const route = getRouteApi("/topics");

export const SOURCE_LABELS: Record<TopicSource["type"], string> = {
  hacker_news: "Hacker News",
  github_trending: "GitHub",
  product_hunt: "Product Hunt",
  youtube_search: "YouTube",
  rss: "Feed",
};

const ACTIVE = new Set<TrendScanSummary["status"]>([
  "queued",
  "running",
  "paused_usage_limit",
]);

const dateFormat = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "medium",
  timeStyle: "short",
});
const when = (iso: string) => dateFormat.format(new Date(iso));

function sourceName(source: TopicSource): string {
  if (source.type === "youtube_search") return `YouTube "${source.query}"`;
  if (source.type === "rss") return new URL(source.url).hostname;
  return SOURCE_LABELS[source.type];
}

/** What the latest scan is doing, in one line, and the sources that did not answer. */
function ScanState({ scan }: { scan: TrendScanSummary | null }) {
  if (!scan)
    return (
      <EmptyState icon="radar" title="No scan yet">
        Start one with “Scan now”, or wait for the daily scan.
      </EmptyState>
    );
  if (scan.status === "queued")
    return <p aria-busy="true">Scan queued: waiting for the worker…</p>;
  if (scan.status === "running")
    return <p aria-busy="true">Scanning the sources and scoring…</p>;
  if (scan.status === "paused_usage_limit")
    return (
      <p className="warn">
        Paused: every agent reached its usage limit. The scan resumes when the
        limit resets.
      </p>
    );
  if (scan.status === "failed")
    return (
      <p role="alert" className="error">
        The last scan failed ({scan.failure?.reason ?? "error"}):{" "}
        {scan.failure?.detail ?? "no detail"}
      </p>
    );
  const problems = (scan.sources ?? []).filter((s) => s.status !== "ok");
  return (
    <>
      <p className="muted">
        Last scan {scan.completedAt ? when(scan.completedAt) : scan.date}:{" "}
        {scan.candidates ?? 0} new items scored from{" "}
        {(scan.sources ?? [])
          .filter((s) => s.status === "ok")
          .map((s) => `${sourceName(s.source)} (${s.items})`)
          .join(", ") || "no source"}
        .
      </p>
      {problems.length > 0 && (
        <ul className="warn">
          {problems.map((s, i) => (
            <li key={i}>
              {sourceName(s.source)} {s.status}: {s.detail}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function TopicItem({
  topic,
  onVideo,
  onDismiss,
  busy,
}: {
  topic: ChannelTopic;
  onVideo: () => void;
  onDismiss: () => void;
  busy: boolean;
}) {
  return (
    <li className={`topic topic-${topic.status}`}>
      <p>
        <span className="score" title="Score out of 100">
          {topic.score}
        </span>{" "}
        <a href={topic.url} target="_blank" rel="noopener noreferrer">
          {topic.title}
        </a>
      </p>
      <p className="muted">
        {SOURCE_LABELS[topic.source.type]} · {topic.signal}
        {topic.publishedAt && (
          <>
            {" "}
            ·{" "}
            <time dateTime={topic.publishedAt}>{when(topic.publishedAt)}</time>
          </>
        )}
      </p>
      <p>
        <strong>Why:</strong> {topic.why}
      </p>
      <p>
        <strong>Angle:</strong> {topic.angle}
      </p>
      <p className="actions">
        {topic.status === "used" && topic.videoId ? (
          <Link to="/videos/$videoId" params={{ videoId: topic.videoId }}>
            Open its video
          </Link>
        ) : (
          <button
            type="button"
            className="btn primary"
            disabled={busy}
            onClick={onVideo}
          >
            Make a video
          </button>
        )}
        {topic.status === "new" && (
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={onDismiss}
          >
            Dismiss
          </button>
        )}
        {topic.status === "dismissed" && (
          <span className="muted">Dismissed</span>
        )}
      </p>
    </li>
  );
}

/** Trend discovery (PRD FR-TP-2): the day's scored topics of a channel. */
export function TopicsPage() {
  const api = useApi();
  const { channel } = route.useSearch();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const channels = useQuery({
    queryKey: ["channels", "live"],
    queryFn: () => api.channels(),
  });
  const channelId = channel ?? channels.data?.[0]?.id;
  const topics = useQuery({
    queryKey: ["topics", channelId],
    queryFn: () => api.topics(channelId!),
    enabled: channelId !== undefined,
    // While a scan runs, look again every few seconds.
    refetchInterval: (query) =>
      query.state.data?.latest && ACTIVE.has(query.state.data.latest.status)
        ? 3_000
        : false,
  });
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: ["topics", channelId] });
  const scan = useMutation({
    mutationFn: () => api.scanTopics(channelId!),
    onSuccess: refresh,
  });
  const dismiss = useMutation({
    mutationFn: (topicId: string) => api.dismissTopic(topicId),
    onSuccess: refresh,
  });
  const video = useMutation({
    mutationFn: (topicId: string) => api.videoFromTopic(topicId),
    onSuccess: async (created) => {
      await queryClient.invalidateQueries({ queryKey: ["videos"] });
      await navigate({
        to: "/videos/$videoId",
        params: { videoId: created.id },
      });
    },
  });

  const latest = topics.data?.latest ?? null;
  const scanning = latest !== null && ACTIVE.has(latest.status);
  const busy = dismiss.isPending || video.isPending;
  const scans = useJobs((j) => j.scanId !== null && j.scanId === latest?.id);

  return (
    <section>
      <PageHead title="Topics">
        Ideas found in the channel&apos;s sources, scored for its audience once
        a day. Make a video from one, or dismiss it.
      </PageHead>
      <div className="toolbar actions">
        <label>
          Channel{" "}
          <select
            className="input"
            value={channelId ?? ""}
            onChange={(e) =>
              void navigate({
                to: "/topics",
                search: { channel: e.target.value || undefined },
              })
            }
          >
            {channels.data?.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="btn primary"
          disabled={!channelId || scanning || scan.isPending}
          onClick={() => scan.mutate()}
        >
          {scanning ? "Scanning…" : "Scan now"}
        </button>
        {channelId && (
          <Link
            className="btn ghost"
            to="/channels/$channelId"
            params={{ channelId }}
          >
            Sources and brief
          </Link>
        )}
      </div>
      <QueryState
        pending={
          channels.isPending || (channelId !== undefined && topics.isPending)
        }
        error={channels.error ?? topics.error}
        retry={() => {
          void channels.refetch();
          if (channelId) void topics.refetch();
        }}
      />
      {channels.data?.length === 0 && (
        <EmptyState icon="broadcast" title="No channels yet.">
          Topics are found for a channel.{" "}
          <Link to="/channels/new">Create one</Link> first.
        </EmptyState>
      )}
      <Problems error={scan.error ?? dismiss.error ?? video.error} />
      {topics.data && (
        <>
          <ScanState scan={latest} />
          {scans.map((j) => (
            <JobLine key={j.scanId} job={j} />
          ))}
          {topics.data.topics.length === 0 && latest?.status === "done" && (
            <p>Nothing new worth a video in the last scan.</p>
          )}
          {topics.data.topics.length > 0 && (
            <ol className="topics">
              {topics.data.topics.map((t) => (
                <TopicItem
                  key={t.id}
                  topic={t}
                  busy={busy}
                  onVideo={() => video.mutate(t.id)}
                  onDismiss={() => dismiss.mutate(t.id)}
                />
              ))}
            </ol>
          )}
        </>
      )}
    </section>
  );
}
