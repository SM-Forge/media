import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { getRouteApi, useNavigate } from "@tanstack/react-router";
import { useApi } from "./api.js";
import { EventList } from "./events.js";
import { REFRESH_MS } from "./live.js";
import { QueryState } from "./status.js";
import { EmptyState, PageHead } from "./ui.js";

const route = getRouteApi("/activity");

/** PRD FR-UI-4: what happened, when, and who did it. */
export function ActivityPage() {
  const api = useApi();
  const { channel, video } = route.useSearch();
  const navigate = useNavigate();
  const channels = useQuery({
    queryKey: ["channels", "all"],
    queryFn: () => api.channels({ archived: true }),
  });
  const videos = useQuery({
    queryKey: ["videos", channel ?? "all"],
    queryFn: () => api.videos(channel),
  });
  const events = useInfiniteQuery({
    queryKey: ["events", "log", channel ?? null, video ?? null],
    queryFn: ({ pageParam }) =>
      api.events({ channelId: channel, videoId: video, before: pageParam }),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (last) => last.next ?? undefined,
    refetchInterval: REFRESH_MS,
  });
  const list = events.data?.pages.flatMap((p) => p.events) ?? [];
  const filtered = channel !== undefined || video !== undefined;

  return (
    <section>
      <PageHead title="Activity">
        What happened, when, and who did it: you, an agent, the worker or the
        Studio itself.
      </PageHead>
      <div className="toolbar actions">
        <label>
          Channel{" "}
          <select
            className="input"
            value={channel ?? ""}
            onChange={(e) =>
              void navigate({
                to: "/activity",
                search: { channel: e.target.value || undefined },
              })
            }
          >
            <option value="">All channels</option>
            {channels.data?.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Video{" "}
          <select
            className="input"
            value={video ?? ""}
            onChange={(e) =>
              void navigate({
                to: "/activity",
                search: { channel, video: e.target.value || undefined },
              })
            }
          >
            <option value="">All videos</option>
            {videos.data?.map((v) => (
              <option key={v.id} value={v.id}>
                {v.title}
              </option>
            ))}
          </select>
        </label>
      </div>
      <QueryState
        pending={events.isPending}
        shape="activity"
        error={events.error ?? channels.error ?? videos.error}
        retry={() => {
          void events.refetch();
          void channels.refetch();
          void videos.refetch();
        }}
      />
      {events.data && list.length === 0 && (
        <EmptyState
          icon="history"
          title={filtered ? "Nothing here." : "Nothing has happened yet."}
        >
          {filtered
            ? "No activity matches this channel and video. The log started with version 1.2, so older work is not in it."
            : "Create a channel or start a video: each step is written here."}
        </EmptyState>
      )}
      <EventList events={list} />
      {events.hasNextPage && (
        <button
          type="button"
          className="btn"
          disabled={events.isFetchingNextPage}
          onClick={() => void events.fetchNextPage()}
        >
          Show older
        </button>
      )}
    </section>
  );
}
