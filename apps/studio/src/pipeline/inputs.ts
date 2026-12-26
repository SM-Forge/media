import {
  asksForKeyword,
  DEFAULT_PACE,
  narration,
  narrationBeats,
  paceFromStyle,
  safeZoneFor,
  scriptLines,
  speakingOf,
  StoryboardOutput,
  VoiceOutput,
  ResearchBrief,
  ScriptOutput,
  type ResearchInput,
  type ScriptInput,
  type StoryboardInput,
  type StepKind,
  type FinalInput,
  type PublishPackInput,
  heardSounds,
  soundCredits,
  PreviewOutput,
  type PreviewInput,
  type Visual,
  type VoiceInput,
} from "@media/schema";
import type { channel, video } from "../db/schema.js";

/** What a step's input is built from: the video, its channel, and the approved output of every earlier step. */
export interface InputContext {
  video: Pick<
    typeof video.$inferSelect,
    "id" | "channelId" | "title" | "topic" | "voice"
  >;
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

/** TRD §7: the script job gets the approved brief and the channel's style, CTA keyword, language and agents. */
export function scriptInput({
  video,
  channel,
  approved,
}: InputContext): ScriptInput {
  return {
    title: video.title,
    language: channel.language,
    brief: ResearchBrief.parse(approved.research?.output),
    styleMd: channel.styleMd,
    ctaKeyword: channel.ctaKeyword,
    agentOrder: channel.agentOrder,
    comment: null,
  };
}

/** What the research found to show; none in the briefs from before (V12-22). */
const visualsOf = (approved: InputContext["approved"]): Visual[] =>
  ResearchBrief.safeParse(approved.research?.output).data?.visuals ?? [];

const factsOf = (approved: InputContext["approved"]) =>
  ResearchBrief.safeParse(approved.research?.output).data?.facts ?? [];

/** TRD §7: the storyboard job gets the approved script, the research's visuals, and the channel's style and caption style. */
export function storyboardInput({
  video,
  channel,
  approved,
}: InputContext): StoryboardInput {
  return {
    channelId: video.channelId,
    language: channel.language,
    script: ScriptOutput.parse(approved.script?.output),
    styleMd: channel.styleMd,
    captionStyle: channel.brandKit.captionStyle,
    agentOrder: channel.agentOrder,
    comment: null,
    avatar: channel.avatar !== null,
    presenter: channel.avatar?.presence === "always",
    visuals: visualsOf(approved),
    facts: factsOf(approved).map((f) => f.claim),
    sources: [...new Set(factsOf(approved).map((f) => f.source))],
    brandKit: channel.brandKit,
  };
}

/** TRD §7: the voice job reads the approved script (with its chosen hook) in the video's own voice (FR-VO-11), or the channel's. */
export function voiceInput({
  video,
  channel,
  approved,
}: InputContext): VoiceInput {
  const script = ScriptOutput.parse(approved.script?.output);
  const voice = video.voice ?? channel.voice;
  return {
    language: channel.language,
    text: narration(script),
    voice,
    comment: null,
    // V1-29a: the STYLE.md pace, and a beat at each section change.
    pace: paceFromStyle(channel.styleMd) ?? DEFAULT_PACE,
    beats: narrationBeats(script),
    // FR-VO-10: who speaks line by line gets each line's mood.
    ...(speakingOf(voice, channel.language) === "directed"
      ? { lines: scriptLines(script) }
      : {}),
    // V11-02c: mouth shapes for the avatar scenes, only when there is an avatar.
    ...(channel.avatar ? { lipSync: true } : {}),
  };
}

/**
 * TRD §7 `preview`: the storyboard and voice versions to compose (ADR-M10),
 * and what they hold, so the worker places the sound effects on the real
 * timing (FR-SD-1).
 */
export function previewInput({
  video,
  channel,
  approved,
}: InputContext): PreviewInput {
  return {
    storyboardStepVersion: approved.storyboard!.version,
    voiceStepVersion: approved.voice!.version,
    title: video.title,
    plan: StoryboardOutput.parse(approved.storyboard?.output).plan,
    script: ScriptOutput.parse(approved.script?.output),
    voice: VoiceOutput.parse(approved.voice?.output),
    visuals: visualsOf(approved),
    styleMd: channel.styleMd,
    agentOrder: channel.agentOrder,
    comment: null,
    // Read when the job starts (`inputAtStart`).
    banned: [],
    recent: [],
    kept: [],
  };
}

/**
 * TRD §7 `final`: what the approved preview composed, so the worker
 * composes the same Storyboard (ADR-M10) and renders it in the channel's
 * brand, inside its platforms' safe zone.
 */
export function finalInput({ channel, approved }: InputContext): FinalInput {
  return {
    plan: StoryboardOutput.parse(approved.storyboard?.output).plan,
    script: ScriptOutput.parse(approved.script?.output),
    voice: VoiceOutput.parse(approved.voice?.output),
    brandKit: channel.brandKit,
    avatar: channel.avatar?.look ?? null,
    presenter: channel.avatar?.presence === "always",
    visuals: visualsOf(approved),
    sounds: heardSounds(
      PreviewOutput.safeParse(approved.preview?.output).data?.sounds,
    ),
    zone: safeZoneFor(channel.platforms),
    check: true,
  };
}

/** TRD §7: the publish pack is written from the approved script, for the channel's platforms. */
export function publishPackInput({
  video,
  channel,
  approved,
}: InputContext): PublishPackInput {
  const script = ScriptOutput.parse(approved.script?.output);
  return {
    language: channel.language,
    title: video.title,
    script,
    platforms: channel.platforms,
    ctaKeyword: asksForKeyword(script, channel.ctaKeyword)
      ? channel.ctaKeyword
      : null,
    styleMd: channel.styleMd,
    agentOrder: channel.agentOrder,
    brandKit: channel.brandKit,
    zone: safeZoneFor(channel.platforms),
    comment: null,
    credits: soundCredits(
      PreviewOutput.safeParse(approved.preview?.output).data?.sounds,
    ),
  };
}

/**
 * The input of each step, built when the step is created (FR-PL-1 order).
 * Each pipeline task adds its step here (script V1-15, storyboard V1-16…);
 * the pipeline stops before a step that has no builder yet.
 */
export const INPUT_BUILDERS: Partial<Record<StepKind, InputBuilder>> = {
  research: researchInput,
  script: scriptInput,
  storyboard: storyboardInput,
  voice: voiceInput,
  preview: previewInput,
  final: finalInput,
  publish_pack: publishPackInput,
};
