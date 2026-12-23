import type { Platform } from "./common.js";
import type { StoryboardPlan } from "./plan.js";
import type { ScriptOutput } from "./steps.js";
import {
  STORYBOARD_SCHEMA_VERSION,
  storyboardIssues,
  type CaptionWord,
  type SceneResolver,
  type Storyboard,
} from "./storyboard.js";
import type { VoiceOutput } from "./voice.js";

/**
 * PRD FR-RD-3: how captions look, by the channel's `captionStyle`. `pop`
 * puts the current word in an accent pill; `calm` colours it; both run at
 * the bottom. `headline` (V11-02g, the owner's reference on #44) shows the
 * phrase at the top, word by word, the words still to come greyed out and
 * the script's highlighted words in an italic serif, under a section label.
 * An unknown name falls back to `pop`.
 */
export const CAPTION_STYLES = {
  pop: { maxWords: 3, highlight: "pill", position: "bottom" },
  calm: { maxWords: 5, highlight: "colour", position: "bottom" },
  headline: { maxWords: 12, highlight: "accent", position: "top" },
} as const satisfies Record<
  string,
  {
    maxWords: number;
    highlight: "pill" | "colour" | "accent";
    position: "bottom" | "top";
  }
>;
export type CaptionStyleName = keyof typeof CAPTION_STYLES;
export type CaptionStyle = (typeof CAPTION_STYLES)[CaptionStyleName];

export function captionStyle(name: string): CaptionStyle {
  return Object.hasOwn(CAPTION_STYLES, name)
    ? CAPTION_STYLES[name as CaptionStyleName]
    : CAPTION_STYLES.pop;
}

/** Margins in px of a 1080×1920 frame that a platform's UI covers (TRD §8). */
export interface SafeZone {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/**
 * TRD §8 ⏳: per-platform margins are to be measured from each platform's
 * current UI during v1. Until then every platform gets the same
 * conservative margins, those the scene stage already keeps clear.
 */
export const SAFE_ZONES: Record<Platform, SafeZone> = {
  instagram: { top: 260, bottom: 420, left: 90, right: 150 },
  tiktok: { top: 260, bottom: 420, left: 90, right: 150 },
  youtube_shorts: { top: 260, bottom: 420, left: 90, right: 150 },
};

const ALL_PLATFORMS = Object.keys(SAFE_ZONES) as Platform[];

/** The intersection of the channel's platform safe zones: the largest margin on each side. */
export function safeZoneFor(platforms: readonly Platform[]): SafeZone {
  const zones = (platforms.length > 0 ? platforms : ALL_PLATFORMS).map(
    (p) => SAFE_ZONES[p],
  );
  return {
    top: Math.max(...zones.map((z) => z.top)),
    bottom: Math.max(...zones.map((z) => z.bottom)),
    left: Math.max(...zones.map((z) => z.left)),
    right: Math.max(...zones.map((z) => z.right)),
  };
}

/**
 * When each script section starts in the take: the start of its first
 * word. The captions are the script's words in order (V1-17), so a
 * section's first word is found by counting words; the first section
 * starts at 0.
 */
export function sectionStarts(
  script: ScriptOutput,
  words: readonly CaptionWord[],
): number[] {
  const counts = script.sections.map(
    (s) => s.text.split(/\s+/).filter(Boolean).length,
  );
  const total = counts.reduce((a, b) => a + b, 0);
  let first = 0;
  return counts.map((count, k) => {
    // Captions and script should have the same words; if not, scale.
    const index = Math.min(
      words.length - 1,
      Math.round((first * words.length) / Math.max(total, 1)),
    );
    first += count;
    return k === 0 ? 0 : (words[index]?.startMs ?? 0);
  });
}

/**
 * Durations as close as possible to `targets`, inside each scene's bounds,
 * adding up to `total`: scenes outside their bounds are pinned to them, and
 * the others share what is left in proportion to their targets. When the
 * bounds cannot add up to `total`, the result breaks them, and the
 * storyboard check says so.
 */
export function fitDurations(
  targets: readonly number[],
  bounds: readonly ({ minMs: number; maxMs: number } | undefined)[],
  total: number,
): number[] {
  const result = [...targets];
  const pinned = new Set<number>();
  for (let round = 0; round <= targets.length; round += 1) {
    const free = targets.map((_, i) => i).filter((i) => !pinned.has(i));
    if (free.length === 0) break;
    const left = total - [...pinned].reduce((n, i) => n + result[i]!, 0);
    const weight = free.reduce((n, i) => n + targets[i]!, 0);
    for (const i of free)
      result[i] =
        weight > 0 ? (targets[i]! * left) / weight : left / free.length;
    const outside = free.filter((i) => {
      const b = bounds[i];
      return b !== undefined && (result[i]! < b.minMs || result[i]! > b.maxMs);
    });
    if (outside.length === 0) break;
    for (const i of outside) {
      const b = bounds[i]!;
      result[i] = Math.min(b.maxMs, Math.max(b.minMs, result[i]!));
      pinned.add(i);
    }
  }
  return result;
}

export interface Composition {
  storyboard: Storyboard;
  issues: { path: (string | number)[]; message: string }[];
}

/**
 * ADR-M10: the Storyboard (TRD §4.3) from the approved plan, script and
 * voice. Each section lasts from its first word to the next section's;
 * its scenes share that time in proportion to their planned lengths, then
 * fit their bounds (with `resolve`). Captions are the voice's words.
 * `issues` holds every broken Storyboard rule (empty = it can play).
 */
export function composeStoryboard(
  plan: StoryboardPlan,
  script: ScriptOutput,
  voice: VoiceOutput,
  resolve?: SceneResolver,
): Composition {
  const starts = sectionStarts(script, voice.words);
  const end = (k: number) => starts[k + 1] ?? voice.durationMs;
  const planned = new Map<number, number>();
  for (const s of plan.scenes)
    planned.set(s.section, (planned.get(s.section) ?? 0) + s.durationMs);
  const targets = plan.scenes.map(
    (s) =>
      ((end(s.section) - starts[s.section]!) * s.durationMs) /
      planned.get(s.section)!,
  );
  const durations = fitDurations(
    targets,
    plan.scenes.map((s) => resolve?.(s.scene)),
    voice.durationMs,
  );
  const scenes: Storyboard["scenes"] = [];
  let at = 0;
  let exact = 0;
  for (const [i, s] of plan.scenes.entries()) {
    exact += durations[i]!;
    const next =
      i === plan.scenes.length - 1 ? voice.durationMs : Math.round(exact);
    scenes.push({
      id: s.id,
      scene: s.scene,
      startMs: at,
      endMs: next,
      props: s.props,
    });
    at = next;
  }
  const storyboard: Storyboard = {
    schemaVersion: STORYBOARD_SCHEMA_VERSION,
    channelId: plan.channelId,
    language: plan.language,
    width: 1080,
    height: 1920,
    fps: 30,
    audio: { assetId: voice.audioAssetId, durationMs: voice.durationMs },
    captions: {
      style: plan.captions.style,
      words: voice.words,
      sections: script.sections.map((s, k) => ({
        kind: s.kind,
        startMs: starts[k]!,
      })),
    },
    scenes,
    ...(voice.mouthCues ? { mouthCues: voice.mouthCues } : {}),
    ...(plan.scenes.some((s) => s.presenter)
      ? {
          presenterBeats: plan.scenes.flatMap((s, i) =>
            s.presenter
              ? [{ startMs: scenes[i]!.startMs, ...s.presenter }]
              : [],
          ),
        }
      : {}),
    ...(plan.music ? { music: plan.music } : {}),
  };
  return { storyboard, issues: storyboardIssues(storyboard, resolve) };
}
