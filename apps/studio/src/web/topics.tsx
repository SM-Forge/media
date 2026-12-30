import type {
  ChannelSummary,
  ChannelTopic,
  TrendScanSummary,
} from "@media/schema";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, getRouteApi, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useApi } from "./api.js";
import { Problems } from "./channel-form.js";
import { DiscoverySettings } from "./discovery-settings.js";
import { Icon } from "./icons.js";
import { JobLine, useJobs } from "./jobs.js";
import { SOURCE_LABELS, sourceName } from "./labels.js";
import { moment } from "./live.js";
import { MakeVideo, startedText } from "./make-tonight.js";
import { usePhone } from "./phone.js";
import { useRemembered } from "./player.js";
import { useShell } from "./shell.js";
import { QueryState } from "./status.js";
import { EmptyState, PageHead, Segmented, useUi } from "./ui.js";
import { ChannelTag } from "./video-parts.js";

const route = getRouteApi("/topics");

const ACTIVE = new Set<TrendScanSummary["status"]>([
  "queued",
  "running",
  "paused_usage_limit",
]);

const SCAN_STATES: Record<
  TrendScanSummary["status"],
  { tone: string; text: string }
> = {
  queued: { tone: "pending", text: "Scan queued" },
  running: { tone: "running", text: "Scanning" },
  paused_usage_limit: { tone: "paused_usage_limit", text: "Scan paused" },
  done: { tone: "done", text: "Scan done" },
  failed: { tone: "failed", text: "Scan failed" },
};

function scanDetail(scan: TrendScanSummary): string {
  if (scan.status === "queued") return "Waiting for the worker.";
  if (scan.status === "running")
    return "Reading the sources, then an agent scores what is new.";
  if (scan.status === "paused_usage_limit")
    return "Every agent reached its usage limit. The scan resumes when the limit resets.";
  if (scan.status === "failed") return "";
  const n = scan.candidates ?? 0;
  return `${scan.completedAt ? moment(scan.completedAt) : scan.date}, ${n} new ${n === 1 ? "item" : "items"} scored`;
}

/** What the latest scan is doing, what each source gave, and those that did not answer. */
function ScanState({ scan }: { scan: TrendScanSummary | null }) {
  if (!scan)
    return (
      <EmptyState icon="radar" title="No scan yet">
        Start one with “Scan now”, or wait for the daily scan.
      </EmptyState>
    );
  const state = SCAN_STATES[scan.status];
  const sources = scan.sources ?? [];
  return (
    <>
      <div className="scanbar" aria-busy={ACTIVE.has(scan.status)}>
        <span className={`status status-${state.tone}`}>{state.text}</span>
        <span className="muted">{scanDetail(scan)}</span>
        {sources.length > 0 && (
          <ul className="sources" aria-label="Sources">
            {sources.map((s, i) => (
              <li key={i} className={`source-${s.status}`} title={s.detail}>
                {sourceName(s.source)}{" "}
                <small>{s.status === "ok" ? s.items : s.status}</small>
              </li>
            ))}
          </ul>
        )}
      </div>
      {scan.status === "failed" && (
        <p role="alert" className="error">
          The last scan failed ({scan.failure?.reason ?? "error"}):{" "}
          {scan.failure?.detail ?? "no detail"}
        </p>
      )}
      {sources
        .filter((s) => s.status !== "ok")
        .map((s, i) => (
          <p key={i} className="source-note">
            <Icon name="alert" size={13} />
            <span>
              <b>{sourceName(s.source)}</b> {s.status}: {s.detail}
            </span>
          </p>
        ))}
    </>
  );
}

const RING = 2 * Math.PI * 20;
/** The score out of 100, as a ring. */
function Score({ score }: { score: number }) {
  const strength = score >= 80 ? "high" : score >= 65 ? "fair" : "low";
  return (
    <div className={`score score-${strength}`} title="Score out of 100">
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

function TopicItem({
  topic,
  onVideo,
  onDismiss,
  busy,
  compact,
}: {
  topic: ChannelTopic;
  onVideo: () => void;
  onDismiss: () => void;
  busy: boolean;
  compact: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <li className={`topic topic-${topic.status}`}>
      <Score score={topic.score} />
      <div className="topic-text">
        <h3>
          <a href={topic.url} target="_blank" rel="noopener noreferrer">
            {topic.title}
          </a>
        </h3>
        <p className="muted">
          {SOURCE_LABELS[topic.source.type]} · {topic.signal}
          {topic.publishedAt && (
            <>
              {" "}
              ·{" "}
              <time dateTime={topic.publishedAt}>
                {moment(topic.publishedAt)}
              </time>
            </>
          )}
        </p>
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
        {topic.status === "dismissed" && (
          <span className="muted">Dismissed</span>
        )}
        {topic.status === "new" && (
          <button
            type="button"
            className="btn ghost sm"
            disabled={busy}
            onClick={onDismiss}
          >
            Dismiss
          </button>
        )}
        {topic.status === "used" && topic.videoId ? (
          <Link
            className="btn sm"
            to="/videos/$videoId"
            params={{ videoId: topic.videoId }}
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

/** Up to this many channels are buttons in a row; more are a list to choose from. */
const TABS = 4;
function ChannelSwitch({
  channels,
  value,
  onChange,
}: {
  channels: readonly ChannelSummary[];
  value: string | undefined;
  onChange: (id: string) => void;
}) {
  const phone = usePhone();
  if (!phone && channels.length <= TABS)
    return (
      <Segmented
        label="Channel"
        value={value ?? ""}
        options={channels.map((c) => [
          c.id,
          <ChannelTag key={c.id} channel={c} />,
        ])}
        onChange={onChange}
      />
    );
  return (
    <select
      className="input"
      aria-label="Channel"
      value={value ?? ""}
      onChange={(e) => onChange(e.target.value)}
    >
      {channels.map((c) => (
        <option key={c.id} value={c.id}>
          {c.name}
        </option>
      ))}
    </select>
  );
}

/** On a phone: the way to a video whose subject is not in the list. */
function OwnIdea({ channelId }: { channelId: string | undefined }) {
  const { newVideo } = useShell();
  return (
    <div className="own-idea">
      <Icon name="pencil" size={18} />
      <span>
        <b>Your own idea?</b>
        <small>Give your words, a page or an app.</small>
      </span>
      <button type="button" className="btn" onClick={() => newVideo(channelId)}>
        New video
      </button>
    </div>
  );
}

/** Trend discovery (PRD FR-TP-2): the day's scored topics of a channel. */
export function TopicsPage() {
  const api = useApi();
  const { channel } = route.useSearch();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const phone = usePhone();
  const [asked, toggleCompact] = useRemembered("topics-compact", false);
  // A phone has one layout: cards, with the reasons in sight.
  const compact = asked && !phone;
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
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["discovery", channelId],
      });
      return refresh();
    },
  });
  const { toast } = useUi();
  const restore = useMutation({
    mutationFn: (topicId: string) => api.restoreTopic(topicId),
    onSuccess: refresh,
  });
  const dismiss = useMutation({
    mutationFn: (topicId: string) => api.dismissTopic(topicId),
    onSuccess: (topic) => {
      toast({
        text: "Topic dismissed",
        detail: topic.title,
        action: { label: "Undo", run: () => restore.mutate(topic.id) },
      });
      return refresh();
    },
  });
  const [chosen, setChosen] = useState<ChannelTopic | null>(null);
  const make = async (topicId: string, startAt: string | undefined) => {
    const created = await api.videoFromTopic(topicId, startAt);
    const open = () =>
      navigate({ to: "/videos/$videoId", params: { videoId: created.id } });
    void queryClient.invalidateQueries({ queryKey: ["videos"] });
    if (!startAt) return open();
    // The owner may choose more of them for the night.
    toast({
      text: startedText(created),
      detail: created.title,
      action: { label: "Open it", run: () => void open() },
    });
    void refresh();
  };

  const latest = topics.data?.latest ?? null;
  const scanning = latest !== null && ACTIVE.has(latest.status);
  const here = channels.data?.find((c) => c.id === channelId);
  const busy = dismiss.isPending || restore.isPending;
  const scans = useJobs((j) => j.scanId !== null && j.scanId === latest?.id);

  return (
    <section>
      <PageHead
        title="Topics"
        actions={
          <>
            {channelId && (
              <Link
                className="btn ghost"
                to="/channels/$channelId"
                params={{ channelId }}
                search={{ tab: "sources" }}
              >
                Sources and brief
              </Link>
            )}
            <button
              type="button"
              className="btn"
              disabled={!channelId || scanning || scan.isPending}
              onClick={() => scan.mutate()}
            >
              <Icon name="radar" size={13} />
              {scanning ? "Scanning…" : "Scan now"}
            </button>
          </>
        }
      >
        Ideas found in the channel&apos;s sources, scored for its audience once
        a day. Make a video from one, or dismiss it.
      </PageHead>
      {channels.data && channels.data.length > 0 && (
        <div className="toolbar">
          <ChannelSwitch
            channels={channels.data}
            value={channelId}
            onChange={(id) =>
              void navigate({ to: "/topics", search: { channel: id } })
            }
          />
          {!phone && (
            <div className="actions">
              <Segmented
                label="Layout"
                value={compact ? "compact" : "detailed"}
                options={[
                  ["detailed", "Detailed"],
                  ["compact", "Compact"],
                ]}
                onChange={(to) => {
                  if ((to === "compact") !== compact) toggleCompact();
                }}
              />
            </div>
          )}
        </div>
      )}
      <QueryState
        // Never beside the list: it can be here before the channels are.
        pending={channelId ? topics.isPending : channels.isPending}
        shape="topics"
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
      <Problems error={scan.error ?? dismiss.error ?? restore.error} />
      {topics.data && (
        <>
          <ScanState scan={latest} />
          {scans.map((j) => (
            <JobLine key={j.scanId} job={j} />
          ))}
          {phone && <OwnIdea channelId={channelId} />}
          {topics.data.topics.length === 0 && latest?.status === "done" && (
            <EmptyState
              icon="radar"
              title="Nothing new worth a video in the last scan."
            >
              The next daily scan looks again. More sources, or a wider brief,
              give more ideas.
            </EmptyState>
          )}
          {topics.data.topics.length > 0 && (
            <section
              className={compact ? "card topics-compact" : "card"}
              aria-label="Topics of the last scan"
            >
              <div className="card-head">
                <h2>{here?.name ?? "Topics"}</h2>
                <span className="muted">
                  {topics.data.topics.filter((t) => t.status === "new").length}{" "}
                  to decide
                </span>
              </div>
              <ol className="topics">
                {topics.data.topics.map((t) => (
                  <TopicItem
                    key={t.id}
                    topic={t}
                    busy={busy}
                    compact={compact}
                    onVideo={() => setChosen(t)}
                    onDismiss={() => dismiss.mutate(t.id)}
                  />
                ))}
              </ol>
            </section>
          )}
        </>
      )}
      {channelId && <DiscoverySettings key={channelId} channelId={channelId} />}
      {chosen && (
        <MakeVideo
          title={chosen.title}
          onMake={(startAt) => make(chosen.id, startAt)}
          onClose={() => setChosen(null)}
        />
      )}
    </section>
  );
}
