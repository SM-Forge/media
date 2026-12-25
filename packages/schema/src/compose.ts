import type { Platform } from "./common.js";
import { sceneWordStarts, type StoryboardPlan } from "./plan.js";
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

/** A shot changes a little before the word it starts on, so the word lands on the new one. */
export const CUT_LEAD_MS = 70;

/**
 * V12-25: scene starts moved as little as possible so that each scene lasts
 * within its bounds. Unlike `fitDurations`, a scene that is too short or too
 * long only moves its neighbours: the others stay on their words. What cannot
 * fit is left to the storyboard check, which says so.
 */
export function fitStarts(
  starts: readonly number[],
  bounds: readonly ({ minMs: number; maxMs: number } | undefined)[],
  total: number,
): number[] {
  const at = [...starts];
  at[0] = 0;
  for (let i = 1; i < at.length; i += 1) {
    const b = bounds[i - 1];
    at[i] = Math.max(at[i]!, at[i - 1]! + (b?.minMs ?? 1));
    if (b) at[i] = Math.min(at[i]!, at[i - 1]! + b.maxMs);
  }
  let end = total;
  for (let i = at.length - 1; i > 0; i -= 1) {
    const b = bounds[i];
    at[i] = Math.min(at[i]!, end - (b?.minMs ?? 1));
    if (b) at[i] = Math.max(at[i]!, end - b.maxMs);
    end = at[i]!;
  }
  return at.map(Math.round);
}

/**
 * When each scene starts, before its bounds: on its word when it names one,
 * else at its section's start, and in between by the planned lengths.
 */
function wordStarts(
  plan: StoryboardPlan,
  script: ScriptOutput,
  words: readonly CaptionWord[],
  sections: readonly number[],
  total: number,
): number[] {
  const inSection = sceneWordStarts(plan.scenes, script);
  // The captions are the script's words in order: a section's words follow its first.
  const first = sections.map((ms, k) =>
    k === 0 ? 0 : words.findIndex((w) => w.startMs === ms),
  );
  const anchor = plan.scenes.map((s, i) => {
    if (i === 0) return 0;
    const n = inSection[i];
    const word =
      n !== null && n !== undefined && n >= 0
        ? words[first[s.section]! + n]?.startMs
        : undefined;
    const at =
      word ??
      (plan.scenes[i - 1]!.section === s.section
        ? undefined
        : sections[s.section]);
    return at === undefined ? undefined : Math.max(0, at - CUT_LEAD_MS);
  });
  const starts: number[] = [];
  for (let i = 0; i < anchor.length;) {
    let to = i + 1;
    while (to < anchor.length && anchor[to] === undefined) to += 1;
    const from = anchor[i]!;
    const span = (anchor[to] ?? total) - from;
    const planned = plan.scenes.slice(i, to).map((s) => s.durationMs);
    const sum = planned.reduce((a, b) => a + b, 0);
    let before = 0;
    for (const d of planned) {
      starts.push(from + (span * before) / sum);
      before += d;
    }
    i = to;
  }
  return starts;
}

export interface Composition {
  storyboard: Storyboard;
  issues: { path: (string | number)[]; message: string }[];
}

/** When each scene ends when none starts on a word: a section's scenes share its time by their planned lengths. */
function sharedEnds(
  plan: StoryboardPlan,
  starts: readonly number[],
  bounds: Parameters<typeof fitDurations>[1],
  total: number,
): number[] {
  const end = (k: number) => starts[k + 1] ?? total;
  const planned = new Map<number, number>();
  for (const s of plan.scenes)
    planned.set(s.section, (planned.get(s.section) ?? 0) + s.durationMs);
  const targets = plan.scenes.map(
    (s) =>
      ((end(s.section) - starts[s.section]!) * s.durationMs) /
      planned.get(s.section)!,
  );
  let exact = 0;
  return fitDurations(targets, bounds, total).map((d, i) => {
    exact += d;
    return i === targets.length - 1 ? total : Math.round(exact);
  });
}

/**
 * ADR-M10: the Storyboard (TRD §4.3) from the approved plan, script and
 * voice. Each section lasts from its first word to the next section's;
 * its scenes share that time in proportion to their planned lengths, then
 * fit their bounds (with `resolve`). With a look, or a scene that starts on a
 * word, scenes start on their words instead (V12-25). Captions are the voice's
 * words.
 * `issues` holds every broken Storyboard rule (empty = it can play).
 */
export function composeStoryboard(
  plan: StoryboardPlan,
  script: ScriptOutput,
  voice: VoiceOutput,
  resolve?: SceneResolver,
): Composition {
  const starts = sectionStarts(script, voice.words);
  const bounds = plan.scenes.map((s) => resolve?.(s.scene));
  const ends =
    plan.look || plan.scenes.some((s) => s.from !== undefined)
      ? [
          ...fitStarts(
            wordStarts(plan, script, voice.words, starts, voice.durationMs),
            bounds,
            voice.durationMs,
          ).slice(1),
          voice.durationMs,
        ]
      : sharedEnds(plan, starts, bounds, voice.durationMs);
  const scenes: Storyboard["scenes"] = plan.scenes.map((s, i) => ({
    id: s.id,
    scene: s.scene,
    startMs: i === 0 ? 0 : ends[i - 1]!,
    endMs: ends[i]!,
    props: s.props,
    ...(s.side ? { side: s.side } : {}),
  }));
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
    ...(plan.look ? { look: plan.look } : {}),
    ...(plan.sober ? { sober: true } : {}),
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
