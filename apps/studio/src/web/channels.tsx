import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useApi } from "./api.js";
import { QueryState } from "./status.js";

const PLATFORM_LABELS: Record<string, string> = {
  instagram: "Instagram",
  tiktok: "TikTok",
  youtube_shorts: "YouTube Shorts",
};

export function ChannelsPage() {
  const api = useApi();
  const channels = useQuery({
    queryKey: ["channels"],
    queryFn: () => api.channels(),
  });
  return (
    <section>
      <h1>Channels</h1>
      <QueryState pending={channels.isPending} error={channels.error} />
      {channels.data?.length === 0 && <p>No channels yet.</p>}
      {channels.data && channels.data.length > 0 && (
        <table>
          <thead>
            <tr>
              <th scope="col">Channel</th>
              <th scope="col">Language</th>
              <th scope="col">Platforms</th>
              <th scope="col">Videos</th>
            </tr>
          </thead>
          <tbody>
            {channels.data.map((c) => (
              <tr key={c.id}>
                <td>
                  {c.name} <span className="muted">{c.slug}</span>
                </td>
                <td>{c.language.toUpperCase()}</td>
                <td>
                  {c.platforms.map((p) => PLATFORM_LABELS[p] ?? p).join(", ")}
                </td>
                <td>
                  <Link to="/videos" search={{ channel: c.id }}>
                    Videos of {c.name}
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
