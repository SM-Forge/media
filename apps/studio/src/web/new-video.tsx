import type { ChannelSummary, TopicInput } from "@media/schema";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { useApi } from "./api.js";
import { Problems } from "./channel-form.js";

type TopicType = TopicInput["type"];

const TOPIC_LABELS: Record<TopicType, string> = {
  text: "Topic",
  url: "Page URL",
  app: "App repository (absolute path of a local clone)",
};

function topicOf(type: TopicType, value: string): TopicInput {
  if (type === "url") return { type, url: value.trim() };
  if (type === "app") return { type, repo: value.trim() };
  return { type, text: value.trim() };
}

/**
 * PRD FR-TP-1: a manual topic, as free text, a URL or an app repository.
 * Until V1-26 the research runs without web access: a URL is named to the
 * agent but not opened, and an app repo must be a local folder.
 */
export function NewVideo({
  channels,
  channelId,
}: {
  channels: ChannelSummary[];
  channelId?: string | undefined;
}) {
  const api = useApi();
  const queryClient = useQueryClient();
  const [channel, setChannel] = useState(channelId ?? "");
  const [type, setType] = useState<TopicType>("text");
  const [value, setValue] = useState("");
  const [title, setTitle] = useState("");
  const start = useMutation({
    mutationFn: () =>
      api.createVideo({
        channelId: channel,
        title: title.trim(),
        topic: topicOf(type, value),
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["videos"] });
      setValue("");
      setTitle("");
    },
  });
  const live = channels.filter((c) => !c.archivedAt);

  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        start.mutate();
      }}
      noValidate
    >
      <fieldset>
        <legend>New video</legend>
        <label className="field">
          <span>Channel</span>
          <select
            name="channel"
            value={channel}
            onChange={(e) => setChannel(e.target.value)}
          >
            <option value="">Choose a channel</option>
            {live.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Topic type</span>
          <select
            name="topicType"
            value={type}
            onChange={(e) => setType(e.target.value as TopicType)}
          >
            <option value="text">Free text</option>
            <option value="url">URL</option>
            <option value="app">App promo</option>
          </select>
        </label>
        <label className="field">
          <span>{TOPIC_LABELS[type]}</span>
          {type === "text" ? (
            <textarea
              name="topic"
              rows={2}
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          ) : (
            <input
              name="topic"
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          )}
        </label>
        <label className="field">
          <span>Working title</span>
          <input
            name="title"
            value={title}
            maxLength={120}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <Problems error={start.error} />
        {start.isSuccess && <p role="status">Started: research is queued.</p>}
        <button type="submit" disabled={start.isPending}>
          Start video
        </button>
      </fieldset>
    </form>
  );
}
