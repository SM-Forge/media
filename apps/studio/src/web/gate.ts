import {
  STEP_LABELS,
  type GateAction,
  type Step,
  type StepKind,
  type VideoDetail,
} from "@media/schema";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useApi } from "./api.js";

// What the owner can do with a step, for the page of a video on a computer
// (review.tsx) and on a phone (phone-video.tsx).

export const nameOf = (kind: StepKind) => STEP_LABELS[kind].toLowerCase();

/** What making a step again is called, where "Regenerate" says too little. */
export const CHANGE_LABELS: Partial<Record<StepKind, string>> = {
  voice: "Speak it again",
  preview: "Redo the sounds",
  final: "Render it again",
};

/** What the message says after an action. */
export function said(step: Step, { action }: GateAction): string {
  const name = STEP_LABELS[step.kind];
  switch (action) {
    case "approve":
      return `${name} approved`;
    case "edit":
      return `${name} v${step.version + 1} saved and approved`;
    case "regenerate":
      return `${name} v${step.version + 1} is being made`;
    case "reject":
      return step.status === "failed" ? "Video discarded" : "Video rejected";
  }
}

export interface Act {
  mutate: (action: GateAction) => void;
  isPending: boolean;
  error: Error | null;
}

/** Decides on `step`; `onDone` runs once the page has the updated video. */
export function useGate(
  video: VideoDetail,
  step: Step,
  onDone: (action: GateAction) => void,
) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (action: GateAction) => api.gate(step.id, action),
    onSuccess: async (updated, action) => {
      queryClient.setQueryData(["video", video.id], updated);
      onDone(action);
      await Promise.all(
        ["videos", "status", "events"].map((key) =>
          queryClient.invalidateQueries({ queryKey: [key] }),
        ),
      );
    },
  });
}

/** TRD §6: a step that failed for good waits for the owner. */
export function useRetry(video: VideoDetail, step: Step) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.retryStep(step.id),
    onSuccess: async (updated) => {
      queryClient.setQueryData(["video", video.id], updated);
      await queryClient.invalidateQueries({ queryKey: ["videos"] });
    },
  });
}

/** Why it waits for the owner after a failure. */
export function failedNote(step: Step): string {
  if (step.failure?.reason === "cancelled")
    return "You stopped it. Retry it when you want.";
  return step.failure?.cause === undefined
    ? "It failed after its automatic retries."
    : "It was not tried again: that would not help.";
}
