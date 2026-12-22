import { useQuery } from "@tanstack/react-query";
import { Link, getRouteApi, useNavigate } from "@tanstack/react-router";
import { useApi } from "./api.js";
import { NewVideo } from "./new-video.js";
import { QueryState } from "./status.js";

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
      <h1>Videos</h1>
      <label>
        Channel{" "}
        <select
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
      {channels.data && (
        <NewVideo
          key={channel ?? "all"}
          channels={channels.data}
          channelId={channel}
        />
      )}
      <QueryState
        pending={videos.isPending}
        error={videos.error ?? channels.error}
      />
      {videos.data?.length === 0 && <p>No videos yet.</p>}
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
