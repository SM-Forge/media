import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useApi } from "./api.js";
import { refreshPlan } from "./autopilot-topics.js";
import { MakeVideo, startedText } from "./make-tonight.js";
import { useUi } from "./ui.js";

/** What the owner can do with a topic, on its card and on its page. */
export function useTopicActions() {
  const api = useApi();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { toast } = useUi();
  // Also the Autopilot's plan: the topic can have had an hour in it.
  const refresh = () => refreshPlan(queryClient);
  const restore = useMutation({
    mutationFn: (topicId: string) => api.restoreTopic(topicId),
    onSuccess: refresh,
  });
  const dismiss = useMutation({
    mutationFn: (topicId: string) => api.dismissTopic(topicId),
    onSuccess: (topic) => {
      toast({
        text: "Topic dismissed",
        detail: topic.title,
        action: { label: "Undo", run: () => restore.mutate(topic.id) },
      });
      return refresh();
    },
  });
  const [chosen, setChosen] = useState<{ id: string; title: string } | null>(
    null,
  );
  const make = async (topicId: string, startAt: string | undefined) => {
    const created = await api.videoFromTopic(topicId, startAt);
    const open = () =>
      navigate({ to: "/videos/$videoId", params: { videoId: created.id } });
    void refresh();
    if (!startAt) return open();
    // The owner may choose more of them for the night.
    toast({
      text: startedText(created),
      detail: created.title,
      action: { label: "Open it", run: () => void open() },
    });
  };
  return {
    busy: dismiss.isPending || restore.isPending,
    error: dismiss.error ?? restore.error,
    dismiss: (topicId: string) => dismiss.mutate(topicId),
    restore: (topicId: string) => restore.mutate(topicId),
    makeVideo: setChosen,
    dialog: chosen && (
      <MakeVideo
        title={chosen.title}
        onMake={(startAt) => make(chosen.id, startAt)}
        onClose={() => setChosen(null)}
      />
    ),
  };
}
