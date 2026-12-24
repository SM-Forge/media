import type { ChannelInput } from "@media/schema";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, getRouteApi, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useApi } from "./api.js";
import { ChannelForm, NEW_CHANNEL, Problems } from "./channel-form.js";
import { QueryState } from "./status.js";
import { PageHead, useUi } from "./ui.js";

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
      <PageHead title="New channel">
        Only the name, the slug and the CTA keyword are needed now. You can
        change everything else later; the slug stays.
      </PageHead>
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
  const { confirm, toast } = useUi();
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
    onSuccess: async (_, archived) => {
      toast({
        text: archived ? "Channel archived" : "Channel restored",
        detail: archived
          ? "It is hidden from the lists; its videos stay"
          : "It is back in the lists",
        action: { label: "Undo", run: () => archive.mutate(!archived) },
      });
      await refresh();
    },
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
        <PageHead title="Channel" />
        <QueryState
          pending={channel.isPending}
          error={channel.error}
          retry={channel.refetch}
        />
      </section>
    );
  const { id, archivedAt, voiceVersionId, ...settings } = channel.data;
  const askToDelete = async () => {
    const yes = await confirm({
      title: `Delete ${settings.name}?`,
      body: "It is deleted for good. Export it first: the archive is the only backup.",
      confirm: "Delete the channel",
      danger: true,
    });
    if (yes) remove.mutate();
  };
  return (
    <section>
      <PageHead
        title={settings.name}
        note={archivedAt ? "(archived)" : undefined}
        actions={
          <>
            <Link className="btn" to="/videos" search={{ channel: id }}>
              Videos
            </Link>
            <Link className="btn" to="/topics" search={{ channel: id }}>
              Topics
            </Link>
            <a className="btn" href={api.exportUrl(id)} download>
              Export
            </a>
            <button
              type="button"
              className="btn"
              disabled={archive.isPending}
              onClick={() => archive.mutate(!archivedAt)}
            >
              {archivedAt ? "Restore" : "Archive"}
            </button>
            {archivedAt && (
              <button
                type="button"
                className="btn danger"
                disabled={remove.isPending}
                onClick={() => void askToDelete()}
              >
                Delete
              </button>
            )}
          </>
        }
      >
        {archivedAt
          ? "This channel is archived: restore it to make videos for it again."
          : "Everything the studio follows for this channel's videos. A change applies to the steps that run after you save."}
      </PageHead>
      <Problems error={archive.error ?? remove.error} />
      <ChannelForm
        key={id}
        initial={settings}
        channelId={id}
        savedVoice={voiceVersionId !== null}
        submitLabel="Save"
        pending={save.isPending}
        error={save.error}
        onSubmit={(input) => save.mutate(input)}
      />
      {saved && <p role="status">Saved.</p>}
    </section>
  );
}
