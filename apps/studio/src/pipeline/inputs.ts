import type { ResearchInput, StepKind, TopicInput } from "@media/schema";
import type { channel } from "../db/schema.js";

/** What a step's input is built from: the video, its channel, and the approved output of every earlier step. */
export interface InputContext {
  video: { id: string; title: string; topic: TopicInput };
  channel: typeof channel.$inferSelect;
  approved: Partial<Record<StepKind, { version: number; output: unknown }>>;
}

export type InputBuilder = (ctx: InputContext) => unknown;

/** TRD §7: the research job gets the topic, the channel's language and agent order. */
export function researchInput({ video, channel }: InputContext): ResearchInput {
  return {
    title: video.title,
    topic: video.topic,
    language: channel.language,
    agentOrder: channel.agentOrder,
    comment: null,
  };
}

/**
 * The input of each step, built when the step is created (FR-PL-1 order).
 * Each pipeline task adds its step here (script V1-15, storyboard V1-16…);
 * the pipeline stops before a step that has no builder yet.
 */
export const INPUT_BUILDERS: Partial<Record<StepKind, InputBuilder>> = {
  research: researchInput,
};
