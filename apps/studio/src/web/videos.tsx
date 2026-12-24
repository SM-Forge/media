import { useQuery } from "@tanstack/react-query";
import { Link, getRouteApi, useNavigate } from "@tanstack/react-router";
import { useApi } from "./api.js";
import { useShell } from "./shell.js";
import { QueryState } from "./status.js";
import { EmptyState, PageHead } from "./ui.js";

const route = getRouteApi("/videos");

const STATUS_LABELS = {
  in_progress: "In progress",
  done: "Done",
  rejected: "Rejected",
} as const;

const dateFormat = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "medium",
  timeStyle: "short",
});

export function VideosPage() {
  const api = useApi();
  const { newVideo } = useShell();
  const { channel } = route.useSearch();
  const navigate = useNavigate();
  // Archived channels too: their videos still need a channel name.
  const channels = useQuery({
    queryKey: ["channels", "all"],
    queryFn: () => api.channels({ archived: true }),
  });
  const videos = useQuery({
    queryKey: ["videos", channel ?? "all"],
    queryFn: () => api.videos(channel),
  });
  const names = new Map(channels.data?.map((c) => [c.id, c.name]));

  return (
    <section>
      <PageHead title="Videos">
        Every video, newest first. Each one goes from its topic to a pack you
        can publish; open one to see its step and decide.
      </PageHead>
      <label className="toolbar">
        Channel{" "}
        <select
          className="input"
          value={channel ?? ""}
          onChange={(e) =>
            void navigate({
              to: "/videos",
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
      <QueryState
        pending={videos.isPending}
        error={videos.error ?? channels.error}
        retry={() => {
          void videos.refetch();
          void channels.refetch();
        }}
      />
      {videos.data?.length === 0 && (
        <EmptyState
          icon="film"
          title="No videos yet."
          action={
            <button
              type="button"
              className="btn primary"
              onClick={() => newVideo(channel)}
            >
              Make the first one
            </button>
          }
        >
          Give a topic, a page or an app: the studio researches it, writes the
          script and builds the video, and asks you at each step.
        </EmptyState>
      )}
      {videos.data && videos.data.length > 0 && (
        <table>
          <thead>
            <tr>
              <th scope="col">Title</th>
              <th scope="col">Channel</th>
              <th scope="col">Status</th>
              <th scope="col">Created</th>
            </tr>
          </thead>
          <tbody>
            {videos.data.map((v) => (
              <tr key={v.id}>
                <td>
                  <Link to="/videos/$videoId" params={{ videoId: v.id }}>
                    {v.title}
                  </Link>
                </td>
                <td>{names.get(v.channelId) ?? "…"}</td>
                <td>
                  <span className={`status status-${v.status}`}>
                    {STATUS_LABELS[v.status]}
                  </span>
                </td>
                <td>
                  <time dateTime={v.createdAt}>
                    {dateFormat.format(new Date(v.createdAt))}
                  </time>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
