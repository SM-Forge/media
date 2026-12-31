import type { ChannelSummary, TrendScanSummary } from "@media/schema";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, getRouteApi, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { useApi } from "./api.js";
import { Problems } from "./channel-form.js";
import { DiscoverySettings } from "./discovery-settings.js";
import { Icon } from "./icons.js";
import { JobLine, useJobs } from "./jobs.js";
import { sourceName } from "./labels.js";
import { moment } from "./live.js";
import { usePhone } from "./phone.js";
import { useRemembered } from "./player.js";
import { useShell } from "./shell.js";
import { QueryState } from "./status.js";
import { TopicLibraryList } from "./topic-library.js";
import { readView } from "./topic-view.js";
import { EmptyState, PageHead, Segmented } from "./ui.js";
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
        options={[
          ...channels.map(
            (c) => [c.id, <ChannelTag key={c.id} channel={c} />] as const,
          ),
          ["all", "All channels"] as const,
        ]}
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
      <option value="all">All channels</option>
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

/** Trend discovery (PRD FR-TP-2): the topic library, and each channel's search. */
export function TopicsPage() {
  const api = useApi();
  const { channel, tab } = route.useSearch();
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
  const remembered = readView().channel;
  const known = (id: string | undefined) =>
    id === "all" || channels.data?.some((c) => c.id === id);
  // Asked, else as last time, else the first one.
  const picked =
    channel ??
    (channels.data && (known(remembered) ? remembered : channels.data[0]?.id));
  const all = picked === "all";
  const channelId = all ? undefined : picked;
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
  const scan = useMutation({
    mutationFn: () => api.scanTopics(channelId!),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["discovery", channelId],
      });
      return queryClient.invalidateQueries({ queryKey: ["topics"] });
    },
  });

  const latest = topics.data?.latest ?? null;
  const scanning = latest !== null && ACTIVE.has(latest.status);
  const scans = useJobs((j) => j.scanId !== null && j.scanId === latest?.id);
  // A scan that finishes changes what the library holds.
  const state = latest && `${latest.id}.${latest.status}`;
  const seen = useRef(state);
  useEffect(() => {
    if (seen.current && state && seen.current !== state)
      void queryClient.invalidateQueries({ queryKey: ["topics", "library"] });
    seen.current = state;
  }, [state, queryClient]);

  return (
    <section>
      <PageHead
        title="Topics"
        actions={
          channelId && (
            <>
              <Link
                className="btn ghost"
                to="/channels/$channelId"
                params={{ channelId }}
                search={{ tab: "sources" }}
              >
                Sources and brief
              </Link>
              <button
                type="button"
                className="btn"
                disabled={scanning || scan.isPending}
                onClick={() => scan.mutate()}
              >
                <Icon name="radar" size={13} />
                {scanning ? "Scanning…" : "Scan now"}
              </button>
            </>
          )
        }
      >
        Ideas found in the channel&apos;s sources, scored for its audience once
        a day. Make a video from one, or dismiss it.
      </PageHead>
      {channels.data && channels.data.length > 0 && (
        <div className="toolbar topic-channels">
          <ChannelSwitch
            channels={channels.data}
            value={picked}
            onChange={(id) =>
              void navigate({
                to: "/topics",
                search: { channel: id, ...(tab && { tab }) },
              })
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
        pending={picked ? false : channels.isPending}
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
      <Problems error={scan.error} />
      {topics.data && (
        <>
          <ScanState scan={latest} />
          {scans.length > 0 && (
            <div className="scan-jobs">
              {scans.map((j) => (
                <JobLine key={j.scanId} job={j} />
              ))}
            </div>
          )}
        </>
      )}
      {phone && channelId && <OwnIdea channelId={channelId} />}
      {picked && channels.data?.length !== 0 && (
        <TopicLibraryList
          channel={channelId}
          tab={tab}
          compact={compact}
          emptyNew={
            latest?.status === "done" && (
              <EmptyState
                icon="radar"
                title="No topic of the last scan to show."
              >
                The next daily scan looks again. More sources, or a wider brief,
                give more ideas.
              </EmptyState>
            )
          }
        />
      )}
      {all && (
        <p className="muted">
          Choose one channel to scan now or to change its discovery settings.
        </p>
      )}
      {channelId && <DiscoverySettings key={channelId} channelId={channelId} />}
    </section>
  );
}
