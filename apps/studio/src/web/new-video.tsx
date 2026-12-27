import { appRepoProblem, type TopicInput } from "@media/schema";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState, type FormEvent, type KeyboardEvent } from "react";
import { useApi } from "./api.js";
import { Problems } from "./channel-form.js";
import { StartFields, startedText, useStartChoice } from "./make-tonight.js";
import { isPhone, usePhone } from "./phone.js";
import { SheetHead } from "./sheet.js";
import { QueryState } from "./status.js";
import { Segmented, useUi } from "./ui.js";

type TopicType = TopicInput["type"];

const TOPIC_LABELS: Record<TopicType, string> = {
  text: "Topic",
  url: "Page URL",
  app: "Web address of the app's repository",
};

function topicOf(type: TopicType, value: string): TopicInput {
  if (type === "url") return { type, url: value.trim() };
  if (type === "app") return { type, repo: value.trim() };
  return { type, text: value.trim() };
}

const TYPES: readonly (readonly [TopicType, string])[] = [
  ["text", "Free text"],
  ["url", "URL"],
  ["app", "App promo"],
];

/**
 * On a phone Return only puts the keyboard away: "When" is still under it, and
 * a video must not start before one has seen it.
 */
const returnKey = {
  enterKeyHint: "done",
  onKeyDown: (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Enter" || !isPhone()) return;
    e.preventDefault();
    e.currentTarget.blur();
  },
} as const;

/**
 * PRD FR-TP-1: a manual topic, as free text, a URL or an app repository
 * read on the web. A folder the worker can read still works, but no folder of
 * the owner's home is one (TRD §10.2). The dialog opens from every page.
 */
export function NewVideo({
  channelId,
  onClose,
}: {
  channelId?: string | undefined;
  onClose: () => void;
}) {
  const api = useApi();
  const navigate = useNavigate();
  const { toast } = useUi();
  const queryClient = useQueryClient();
  const channels = useQuery({
    queryKey: ["channels", "live"],
    queryFn: () => api.channels(),
  });
  // Nothing runs in the sample workspace, so it is not a choice.
  const own = channels.data?.filter((c) => !c.sample);
  const [chosen, setChannel] = useState(channelId ?? "");
  const channel = own?.some((c) => c.id === chosen) ? chosen : "";
  const [type, setType] = useState<TopicType>("text");
  const [value, setValue] = useState("");
  const [title, setTitle] = useState("");
  /** Why the app's address was refused, until it changes. */
  const [refused, setRefused] = useState<string | null>(null);
  const choice = useStartChoice();
  const phone = usePhone();
  const pickType = (to: TopicType) => {
    setType(to);
    setRefused(null);
  };
  const start = useMutation({
    mutationFn: () =>
      api.createVideo({
        channelId: channel,
        title: title.trim(),
        topic: topicOf(type, value),
        startAt: choice.startAt,
      }),
    onSuccess: async (video) => {
      choice.used();
      onClose();
      toast({
        text: startedText(video),
        detail: video.title,
        action: {
          label: "Open it",
          run: () =>
            void navigate({
              to: "/videos/$videoId",
              params: { videoId: video.id },
            }),
        },
      });
      await queryClient.invalidateQueries({ queryKey: ["videos"] });
    },
  });

  return (
    <>
      {phone && (
        <SheetHead id="new-video" onClose={onClose}>
          New video
        </SheetHead>
      )}
      <form
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          const problem = type === "app" ? appRepoProblem(value.trim()) : null;
          setRefused(problem);
          if (!problem && choice.ready) start.mutate();
        }}
        noValidate
      >
        <div className="modal-body">
          {!phone && <h2 id="new-video">New video</h2>}
          <p className="muted">Give it a topic, and say when to make it.</p>
          <QueryState
            pending={channels.isPending}
            shape="field"
            error={channels.error}
            retry={channels.refetch}
          />
          {own?.length === 0 && (
            <p>
              A video belongs to a channel.{" "}
              <Link to="/channels/new" onClick={onClose}>
                Create your first channel
              </Link>
            </p>
          )}
          <label className="field">
            <span>Channel</span>
            <select
              name="channel"
              data-autofocus={!channelId || undefined}
              value={channel}
              onChange={(e) => setChannel(e.target.value)}
            >
              <option value="">Choose a channel</option>
              {own?.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          {phone ? (
            <div className="field">
              <span>Topic type</span>
              <Segmented
                label="Topic type"
                value={type}
                options={TYPES}
                onChange={pickType}
              />
            </div>
          ) : (
            <label className="field">
              <span>Topic type</span>
              <select
                name="topicType"
                value={type}
                onChange={(e) => pickType(e.target.value as TopicType)}
              >
                {TYPES.map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="field">
            <span>{TOPIC_LABELS[type]}</span>
            {type === "text" ? (
              <textarea
                name="topic"
                data-autofocus={channelId || undefined}
                rows={2}
                value={value}
                onChange={(e) => setValue(e.target.value)}
              />
            ) : (
              <input
                {...returnKey}
                name="topic"
                inputMode="url"
                autoCapitalize="none"
                autoCorrect="off"
                value={value}
                placeholder={
                  type === "app" ? "https://github.com/you/your-app" : undefined
                }
                aria-invalid={refused !== null}
                onChange={(e) => {
                  setValue(e.target.value);
                  setRefused(null);
                }}
              />
            )}
            {type === "app" && (
              <small>
                The research reads it on the web, so it has to be public.
              </small>
            )}
          </label>
          <label className="field">
            <span>Working title</span>
            <input
              {...returnKey}
              name="title"
              value={title}
              maxLength={120}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          <StartFields choice={choice} />
          {refused && (
            <p role="alert" className="error">
              {refused}
            </p>
          )}
          <Problems error={start.error} />
        </div>
        <div className="modal-foot">
          <button type="button" className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="btn primary"
            disabled={
              start.isPending || !channels.data?.length || !choice.ready
            }
          >
            {choice.tonight ? "Make it tonight" : "Start video"}
          </button>
        </div>
      </form>
    </>
  );
}
