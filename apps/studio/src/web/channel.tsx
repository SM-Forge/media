import type { ChannelInput } from "@media/schema";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, getRouteApi, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useApi } from "./api.js";
import { ChannelForm, NEW_CHANNEL, Problems } from "./channel-form.js";
import { QueryState } from "./status.js";

const route = getRouteApi("/channels/$channelId");

export function NewChannelPage() {
  const api = useApi();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const create = useMutation({
    mutationFn: (input: ChannelInput) => api.createChannel(input),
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
      <h1>New channel</h1>
      <ChannelForm
        initial={NEW_CHANNEL}
        submitLabel="Create the channel"
        pending={create.isPending}
        error={create.error}
        onSubmit={(input) => create.mutate(input)}
      />
    </section>
  );
}

export function ChannelPage() {
  const api = useApi();
  const { channelId } = route.useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [saved, setSaved] = useState(false);
  const channel = useQuery({
    queryKey: ["channel", channelId],
    queryFn: () => api.channel(channelId),
  });
  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ["channels"] });
    await queryClient.invalidateQueries({ queryKey: ["channel", channelId] });
  };
  const save = useMutation({
    mutationFn: (input: ChannelInput) => api.updateChannel(channelId, input),
    onMutate: () => setSaved(false),
    onSuccess: async () => {
      await refresh();
      setSaved(true);
    },
  });
  const archive = useMutation({
    mutationFn: (archived: boolean) => api.setArchived(channelId, archived),
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: () => api.deleteChannel(channelId),
    onSuccess: async () => {
      queryClient.removeQueries({ queryKey: ["channel", channelId] });
      await queryClient.invalidateQueries({ queryKey: ["channels"] });
      await navigate({ to: "/channels" });
    },
  });

  if (!channel.data)
    return (
      <section>
        <h1>Channel</h1>
        <QueryState pending={channel.isPending} error={channel.error} />
      </section>
    );
  const { id, archivedAt, ...settings } = channel.data;
  return (
    <section>
      <h1>
        {settings.name}
        {archivedAt && <span className="muted"> (archived)</span>}
      </h1>
      <p className="actions">
        <Link to="/videos" search={{ channel: id }}>
          Videos
        </Link>
        <Link to="/topics" search={{ channel: id }}>
          Topics
        </Link>
        <a href={api.exportUrl(id)} download>
          Export
        </a>
        <button
          type="button"
          disabled={archive.isPending}
          onClick={() => archive.mutate(!archivedAt)}
        >
          {archivedAt ? "Restore" : "Archive"}
        </button>
        {archivedAt && (
          <button
            type="button"
            className="danger"
            disabled={remove.isPending}
            onClick={() => {
              if (
                window.confirm(
                  `Delete ${settings.name} for good? Export it first: the archive is the only backup.`,
                )
              )
                remove.mutate();
            }}
          >
            Delete
          </button>
        )}
      </p>
      <Problems error={archive.error ?? remove.error} />
      <ChannelForm
        key={id}
        initial={settings}
        channelId={id}
        submitLabel="Save"
        pending={save.isPending}
        error={save.error}
        onSubmit={(input) => save.mutate(input)}
      />
      {saved && <p role="status">Saved.</p>}
    </section>
  );
}
