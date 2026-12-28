import {
  asksForKeyword,
  DEFAULT_PACE,
  narration,
  narrationBeats,
  paceFromStyle,
  Platform,
  safeZoneFor,
  scriptLines,
  speakingOf,
  STEP_OUTPUTS,
  ResearchBrief,
  type ResearchInput,
  type ScriptInput,
  type StoryboardInput,
  type StepKind,
  type FinalInput,
  type PublishPackInput,
  heardSounds,
  isStepOn,
  soundCredits,
  PreviewOutput,
  type PreviewInput,
  type Visual,
  type VoiceInput,
  chosenThumbnail,
  type ThumbnailInput,
  ThumbnailOutput,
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
  /** Where the channel has an account, whatever its state (FR-PO-1). */
  accounts?: readonly Platform[];
}

export type InputBuilder = (ctx: InputContext) => unknown;

/** An approved step that this Studio cannot read: an older one saved it in another format. */
export class OldFormatError extends Error {
  constructor(readonly kind: StepKind) {
    super(`the ${kind} is in the format of an older Studio`);
    this.name = "OldFormatError";
  }
}

/** The approved output of a step that a later one cannot do without. */
function outputOf<K extends StepKind>(
  kind: K,
  approved: InputContext["approved"],
) {
  const output = STEP_OUTPUTS[kind].safeParse(approved[kind]?.output);
  if (!output.success) throw new OldFormatError(kind);
  return output.data as ReturnType<(typeof STEP_OUTPUTS)[K]["parse"]>;
}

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
  // Whether the sources agree is the owner's to read, not the writer's.
  const brief = { ...outputOf("research", approved) };
  delete brief.sources;
  return {
    title: video.title,
    language: channel.language,
    brief,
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
    script: outputOf("script", approved),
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
    mostDrawings: channel.drawingsPerVideo,
  };
}

/** TRD §7: the voice job reads the approved script (with its chosen hook) in the video's own voice (FR-VO-11), or the channel's. */
export function voiceInput({
  video,
  channel,
  approved,
}: InputContext): VoiceInput {
  const script = outputOf("script", approved);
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
    plan: outputOf("storyboard", approved).plan,
    script: outputOf("script", approved),
    voice: outputOf("voice", approved),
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
 * TRD §7 `thumbnail`: three new ideas from the approved storyboard (V12-99).
 * The Studio puts another task in it when the owner asks for one.
 */
export function thumbnailInput({
  video,
  channel,
  approved,
}: InputContext): ThumbnailInput {
  return {
    task: { type: "ideas" },
    language: channel.language,
    title: video.title,
    script: outputOf("script", approved),
    plan: outputOf("storyboard", approved).plan,
    visuals: visualsOf(approved),
    facts: factsOf(approved).map((f) => f.claim),
    brandKit: channel.brandKit,
    avatar: channel.avatar?.look ?? null,
    styleMd: channel.styleMd,
    agentOrder: channel.agentOrder,
    comment: null,
    // Read when the job starts (`inputAtStart`).
    recent: [],
  };
}

/**
 * TRD §7 `final`: what the approved preview composed, so the worker
 * composes the same Storyboard (ADR-M10) and renders it in the channel's
 * brand, inside its platforms' safe zone.
 */
export function finalInput({ channel, approved }: InputContext): FinalInput {
  return {
    ...pictureInput(channel, {
      plan: outputOf("storyboard", approved).plan,
      script: outputOf("script", approved),
      voice: outputOf("voice", approved),
      visuals: visualsOf(approved),
    }),
    sounds: heardSounds(
      PreviewOutput.safeParse(approved.preview?.output).data?.sounds,
    ),
  };
}

/** The preview adds sounds. Both renders use the very same picture settings. */
export function pictureInput(
  channel: InputContext["channel"],
  {
    plan,
    script,
    voice,
    visuals,
  }: Pick<PreviewInput, "plan" | "script" | "voice" | "visuals">,
): FinalInput {
  return {
    plan,
    script,
    voice,
    visuals,
    brandKit: channel.brandKit,
    avatar: channel.avatar?.look ?? null,
    presenter: channel.avatar?.presence === "always",
    sounds: [],
    zone: safeZoneFor(channel.platforms),
    check: true,
  };
}

/** TRD §7: the publish pack is written from the approved script, for the channel's platforms and those it has an account on. */
export function publishPackInput({
  video,
  channel,
  approved,
  accounts = [],
}: InputContext): PublishPackInput {
  const script = outputOf("script", approved);
  const thumbnail = ThumbnailOutput.safeParse(approved.thumbnail?.output).data;
  const cover = thumbnail && chosenThumbnail(thumbnail);
  return {
    language: channel.language,
    title: video.title,
    script,
    platforms: Platform.options.filter(
      (p) => channel.platforms.includes(p) || accounts.includes(p),
    ),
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
    // Left out for a title card: a pack from before this step has no such part.
    ...(cover && {
      cover: { pngAssetId: cover.pngAssetId, jpegAssetId: cover.jpegAssetId },
    }),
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
  ...(isStepOn("thumbnail") && { thumbnail: thumbnailInput }),
  final: finalInput,
  publish_pack: publishPackInput,
};
