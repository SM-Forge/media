import type { Platform } from "./common.js";
import { findCue } from "./cues.js";
import { shownCues } from "./drawing.js";
import { sceneWordStarts, type StoryboardPlan } from "./plan.js";
import type { ScriptOutput } from "./steps.js";
import {
  STORYBOARD_SCHEMA_VERSION,
  storyboardIssues,
  type CaptionWord,
  type SceneResolver,
  type Storyboard,
} from "./storyboard.js";
import type { Take } from "./take.js";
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
 * TRD §8: the sides of Instagram and YouTube Shorts are measured (2026-12-27,
 * iPhone, 402 × 874 points). On the left the app cuts the video off, by 97 px
 * and 45 px; on the right its buttons cover 190 px and 156 px. TikTok is not
 * measured. Top and bottom stay as they were for every platform: the apps cover
 * less, at most 216 px and 377 px, but the captions are good at this height,
 * and the rest is room for the row of buttons Instagram adds to some posts
 * (476 px). Facebook has none, so it changes the margins of no video.
 */
export const SAFE_ZONES: Partial<Record<Platform, SafeZone>> = {
  instagram: { top: 260, bottom: 420, left: 120, right: 195 },
  tiktok: { top: 260, bottom: 420, left: 90, right: 150 },
  youtube_shorts: { top: 260, bottom: 420, left: 90, right: 160 },
};

/**
 * V12-98: how far down the frame the right margin counts. Above it there is
 * only the cut, as wide on the right as on the left. Instagram's column starts
 * the highest, at 871 (TRD §8); a platform whose buttons start higher moves it.
 * Not a part of SafeZone: that travels in a final's own input, which a worker
 * from before would refuse.
 */
export const BUTTONS_FROM = 860;

/** The intersection of the channel's platform safe zones: the largest margin on each side. */
export function safeZoneFor(platforms: readonly Platform[]): SafeZone {
  const its = platforms.flatMap((p) => SAFE_ZONES[p] ?? []);
  const zones = its.length > 0 ? its : Object.values(SAFE_ZONES);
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
 * Where each scene starts: on its word when it names one, else at its
 * section's start; undefined for one that shares the time of the one before.
 */
function sceneAnchors(
  plan: StoryboardPlan,
  script: ScriptOutput,
  words: readonly CaptionWord[],
  sections: readonly number[],
): (number | undefined)[] {
  const inSection = sceneWordStarts(plan.scenes, script);
  // The captions are the script's words in order: a section's words follow its first.
  const first = sections.map((ms, k) =>
    k === 0 ? 0 : words.findIndex((w) => w.startMs === ms),
  );
  return plan.scenes.map((s, i) => {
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
}

/** Each scene's start, before its bounds: those with no anchor share the time by their planned lengths. */
function anchoredStarts(
  anchors: readonly (number | undefined)[],
  planned: readonly number[],
  total: number,
): number[] {
  const starts: number[] = [];
  for (let i = 0; i < anchors.length;) {
    let to = i + 1;
    while (to < anchors.length && anchors[to] === undefined) to += 1;
    // The first scene of all starts the video, whatever it was planned on.
    const from = i === 0 ? 0 : anchors[i]!;
    const span = (anchors[to] ?? total) - from;
    const sum = planned.slice(i, to).reduce((a, b) => a + b, 0);
    let before = 0;
    for (const d of planned.slice(i, to)) {
      starts.push(from + (span * before) / sum);
      before += d;
    }
    i = to;
  }
  return starts;
}

/** What lands in a scene stays on screen at least this long before the cut. */
export const LANDED_MS = 600;
/** Further from its word than this, a scene is about something already said. */
export const MAX_SLIP_MS = 900;

type Bounds = Parameters<typeof fitStarts>[1];

/**
 * V12-28 (FR-SB-7): the scenes on the take's own words. The voice may be
 * faster than the plan supposed: a scene with no time left gives its place to
 * its neighbours, so a storyboard that was approved always plays. The last
 * thing that lands in a scene is seen before the cut.
 */
function settled(
  plan: StoryboardPlan,
  anchors: readonly (number | undefined)[],
  words: readonly CaptionWord[],
  bounds: Bounds,
  total: number,
): { kept: number[]; starts: number[] } {
  let kept = plan.scenes.map((_, i) => i);
  for (;;) {
    const wanted = anchoredStarts(
      kept.map((i) => anchors[i]),
      kept.map((i) => plan.scenes[i]!.durationMs),
      total,
    );
    const lasts = (at: readonly number[], k: number) =>
      (at[k + 1] ?? total) - at[k]!;
    const limits = kept.map((i, k) => {
      const b = bounds[i];
      if (!b) return undefined;
      const from = wanted[k]!;
      const until = from + lasts(wanted, k);
      const during = words.filter((w) => w.endMs > from && w.startMs < until);
      const texts = during.map((w) => w.text);
      const landed = shownCues(plan.scenes[i]!)
        .map((cue) => during[findCue(texts, cue)]?.startMs)
        .filter((ms) => ms !== undefined);
      const needs = landed.length
        ? Math.max(...landed) + LANDED_MS - from
        : b.minMs;
      return {
        maxMs: b.maxMs,
        minMs: Math.min(b.maxMs, Math.max(b.minMs, needs)),
      };
    });
    const own = kept.map((i) => bounds[i]);
    const fits = (at: readonly number[]) =>
      at.every((ms, k) => {
        const b = own[k];
        return (
          Math.abs(ms - wanted[k]!) <= MAX_SLIP_MS &&
          (!b || (lasts(at, k) >= b.minMs && lasts(at, k) <= b.maxMs))
        );
      });
    // Seeing the last thing land matters less than having room for every scene.
    const seen = fitStarts(wanted, limits, total);
    const starts = fits(seen) ? seen : fitStarts(wanted, own, total);
    const tight = kept.findIndex(
      (_, k) =>
        lasts(starts, k) < (own[k]?.minMs ?? 1) ||
        starts[k]! - wanted[k]! > MAX_SLIP_MS,
    );
    // The first scene and the last one stay: the hook and the ending.
    const around = [tight - 1, tight, tight + 1].filter(
      (k) => k > 0 && k < kept.length - 1,
    );
    if (tight < 0 || around.length === 0) return { kept, starts };
    const room = (k: number) =>
      lasts(wanted, k) / (bounds[kept[k]!]?.minMs ?? 1);
    const rooms = around.map(room);
    const out = around[rooms.indexOf(Math.min(...rooms))];
    kept = kept.filter((_, k) => k !== out);
  }
}

export interface Composition {
  storyboard: Storyboard;
  issues: { path: (string | number)[]; message: string }[];
  /** The scenes the take left no time for (V12-28). */
  leftOut: string[];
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
 * word, scenes start on their words instead (V12-25), and one that the take
 * leaves no time for is left out (V12-28). Captions are the voice's words.
 * `issues` holds every broken Storyboard rule (empty = it can play).
 */
export function composeStoryboard(
  plan: StoryboardPlan,
  script: ScriptOutput,
  voice: Take & Pick<VoiceOutput, "mouthCues">,
  resolve?: SceneResolver,
): Composition {
  const starts = sectionStarts(script, voice.words);
  const bounds = plan.scenes.map((s) => resolve?.(s.scene));
  const total = voice.durationMs;
  const onWords =
    plan.look || plan.scenes.some((s) => s.from !== undefined)
      ? settled(
          plan,
          sceneAnchors(plan, script, voice.words, starts),
          voice.words,
          bounds,
          total,
        )
      : undefined;
  const ends = onWords
    ? [...onWords.starts.slice(1), total]
    : sharedEnds(plan, starts, bounds, total);
  const planned = onWords
    ? onWords.kept.map((i) => plan.scenes[i]!)
    : plan.scenes;
  const scenes: Storyboard["scenes"] = planned.map((s, i) => ({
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
    ...(planned.some((s) => s.presenter)
      ? {
          presenterBeats: planned.flatMap((s, i) =>
            s.presenter
              ? [{ startMs: scenes[i]!.startMs, ...s.presenter }]
              : [],
          ),
        }
      : {}),
    ...(plan.music ? { music: plan.music } : {}),
  };
  return {
    storyboard,
    issues: storyboardIssues(storyboard, resolve),
    leftOut: plan.scenes.filter((s) => !planned.includes(s)).map((s) => s.id),
  };
}
