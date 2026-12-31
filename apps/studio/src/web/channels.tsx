import { PlatformIcon } from "./platform-icon.js";
import {
  PLATFORM_LABELS,
  VIDEO_LIST_LIMIT,
  type ChannelSummary,
  type VideoSummary,
} from "@media/schema";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, getRouteApi, useNavigate } from "@tanstack/react-router";
import { useApi } from "./api.js";
import { Problems } from "./channel-form.js";
import { Icon } from "./icons.js";
import { REFRESH_MS } from "./live.js";
import { QueryState } from "./status.js";
import { EmptyState, PageHead } from "./ui.js";
import { Poster } from "./video-parts.js";

const route = getRouteApi("/channels");

export function ChannelsPage() {
  const { archived = false } = route.useSearch();
  return <ChannelCards archived={archived} />;
}

/** Also behind the wizard, at its own address. */
export function ChannelCards({ archived }: { archived: boolean }) {
  const api = useApi();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const channels = useQuery({
    queryKey: ["channels", "all"],
    queryFn: () => api.channels({ archived: true }),
    // One whose deletion stopped is always in sight, to go on with it.
    select: (all) =>
      all.filter((c) => archived || !c.archivedAt || c.deletingAt),
  });
  const videos = useQuery({
    queryKey: ["videos", "all"],
    queryFn: () => api.videos(),
    refetchInterval: REFRESH_MS,
  });
  const restore = useMutation({
    mutationFn: (file: File) => api.importChannel(file),
    onSuccess: async (channel) => {
      await queryClient.invalidateQueries({ queryKey: ["channels"] });
      await navigate({
        to: "/channels/$channelId",
        params: { channelId: channel.id },
      });
    },
  });
  return (
    <section>
      <PageHead
        title="Channels"
        actions={
          <>
            <label className="btn">
              <Icon name="upload" size={13} />
              {restore.isPending ? "Importing…" : "Import"}
              <input
                type="file"
                className="sr-only"
                name="import"
                aria-label="Import a channel"
                accept=".gz,application/gzip"
                disabled={restore.isPending}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) restore.mutate(file);
                }}
              />
            </label>
            <Link className="btn primary" to="/channels/new">
              New channel
            </Link>
          </>
        }
      >
        Each channel has its own look, voice, language and topics. Open one to
        change it, or create one to start making videos for it.
      </PageHead>
      <div className="toolbar">
        <label className="inline">
          <input
            type="checkbox"
            name="archived"
            checked={archived}
            onChange={(e) =>
              void navigate({
                to: "/channels",
                search: e.target.checked ? { archived: true } : {},
              })
            }
          />
          Show archived
        </label>
      </div>
      <Problems error={restore.error} />
      <QueryState
        pending={channels.isPending}
        shape="channels"
        error={channels.error}
        retry={channels.refetch}
      />
      {channels.data?.length === 0 && (
        <EmptyState icon="broadcast" title="No channels yet.">
          A channel holds the brand, the voice and the rules of its videos.
          Start with <Link to="/channels/new">your first channel</Link>, or
          import one you exported.
        </EmptyState>
      )}
      {channels.data && channels.data.length > 0 && (
        <ul className="channel-cards">
          {channels.data.map((c) => (
            <ChannelCard key={c.id} channel={c} videos={videos.data} />
          ))}
        </ul>
      )}
    </section>
  );
}

function ChannelCard({
  channel: c,
  videos,
}: {
  channel: ChannelSummary;
  videos: VideoSummary[] | undefined;
}) {
  const { palette } = c;
  const mine = videos?.filter((v) => v.channelId === c.id) ?? [];
  // A full list misses the oldest ones: no number is better than a wrong one.
  const counted = videos && videos.length < VIDEO_LIST_LIMIT;
  return (
    <li className="channel-card">
      <div
        className="channel-banner"
        aria-hidden="true"
        style={{
          backgroundColor: palette.bg,
          backgroundImage: `linear-gradient(${palette.grid} 1px, transparent 1px), linear-gradient(90deg, ${palette.grid} 1px, transparent 1px)`,
        }}
      >
        {mine.slice(0, 3).map((v) => (
          <Poster key={v.id} video={v} palette={palette} />
        ))}
        <span className="mono" style={{ color: palette.accent }}>
          {c.ctaKeyword}
        </span>
      </div>
      <div className="channel-text">
        <h2>
          <Link
            className="cover-link two-lines"
            to="/channels/$channelId"
            params={{ channelId: c.id }}
            title={c.name}
          >
            {c.name}
          </Link>
          {c.deletingAt ? (
            <span className="chip">Being deleted</span>
          ) : (
            c.archivedAt && <span className="chip">Archived</span>
          )}
        </h2>
        <p className="mono">
          {c.slug} · {c.language === "fr" ? "French" : "English"}
        </p>
        <p>
          {counted && (
            <>
              <span>
                <b>{mine.length}</b> {mine.length === 1 ? "video" : "videos"}
              </span>
              <span>
                <b>{mine.filter((v) => v.status === "done").length}</b> done
              </span>
            </>
          )}
          <span>
            {c.platforms.map((p, i) => (
              <span key={p}>
                {i > 0 && " · "}
                <PlatformIcon platform={p} decorative />
                {PLATFORM_LABELS[p]}
              </span>
            ))}
          </span>
        </p>
      </div>
    </li>
  );
}
