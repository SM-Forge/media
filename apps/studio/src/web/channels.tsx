import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, getRouteApi, useNavigate } from "@tanstack/react-router";
import { useApi } from "./api.js";
import { PLATFORM_LABELS, Problems } from "./channel-form.js";
import { QueryState } from "./status.js";
import { EmptyState, PageHead } from "./ui.js";

const route = getRouteApi("/channels");

export function ChannelsPage() {
  const api = useApi();
  const { archived = false } = route.useSearch();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const channels = useQuery({
    queryKey: ["channels", archived ? "all" : "live"],
    queryFn: () => api.channels({ archived }),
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
          <Link className="btn primary" to="/channels/new">
            New channel
          </Link>
        }
      >
        Each channel has its own look, voice, language and topics. Open one to
        change it, or create one to start making videos for it.
      </PageHead>
      <div className="toolbar">
        <label>
          Import a channel{" "}
          <input
            type="file"
            name="import"
            accept=".gz,application/gzip"
            disabled={restore.isPending}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) restore.mutate(file);
            }}
          />
        </label>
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
                  <Link to="/channels/$channelId" params={{ channelId: c.id }}>
                    {c.name}
                  </Link>{" "}
                  <span className="muted">{c.slug}</span>
                  {c.archivedAt && <span className="muted"> (archived)</span>}
                </td>
                <td>{c.language.toUpperCase()}</td>
                <td>{c.platforms.map((p) => PLATFORM_LABELS[p]).join(", ")}</td>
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
