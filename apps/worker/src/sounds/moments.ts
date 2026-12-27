import { cueTime } from "@media/scenes";
import { isBreath, SoundLevel, type Storyboard } from "@media/schema";
import { z } from "zod";
import { codeOf } from "../prompts/sounds.js";
import type { BreathWindow } from "./closing.js";
import type { Candidate } from "./library.js";
import { APART_MS } from "./movement.js";

// What the agents answer when they place sounds (FR-SD-1), and how the worker
// reads it. Strict formats have no optional field, and no limits: the limits
// are applied here, so a small slip never costs another run.

export const MomentsAnswer = z.strictObject({
  rationale: z.string(),
  moments: z.array(
    z.strictObject({
      scene: z.string(),
      on: z.string().nullable(),
      hear: z.string().min(1),
      names: z.array(z.string()),
      shape: z.enum(["hit", "stretch"]),
      seconds: z.number(),
      level: SoundLevel,
      why: z.string(),
    }),
  ),
});
export type MomentsAnswer = z.infer<typeof MomentsAnswer>;

export const ChoiceAnswer = z.strictObject({
  choices: z.array(
    z.strictObject({
      moment: z.string(),
      sounds: z.array(z.string()),
      /** Other words for a second search, when nothing fits. */
      instead: z
        .strictObject({
          hear: z.string(),
          names: z.array(z.string()),
          /** Plain titles, for the search online (FR-SD-5). */
          titles: z.array(z.string()),
        })
        .nullable(),
      why: z.string(),
    }),
  ),
});
export type ChoiceAnswer = z.infer<typeof ChoiceAnswer>;

/** Read the leading id of a heading or a bare, possibly quoted id. */
const leadingId = (text: string) =>
  /^[\s#`"'“”‘’]*([\p{L}\p{N}_-]+)/u.exec(text)?.[1];

/** A moment of a breath names its breath, not a scene. */
const names = (breaths: readonly BreathWindow[], scene: string) =>
  breaths.find((b) => b.id === leadingId(scene));

/** How many moments are dropped because which scene they mean is unknown. */
export const unknownScenes = (
  answer: MomentsAnswer,
  storyboard: Storyboard,
  breaths: readonly BreathWindow[] = [],
  scope?: Scope,
): number =>
  answer.moments.filter(
    (m) => !names(breaths, m.scene) && !namedScene(m, storyboard, scope),
  ).length;

type Choice = ChoiceAnswer["choices"][number];
export type ReadChoices = ReadonlyMap<string, Choice>;

/** Resolve only ids and codes offered in this choice prompt. */
export function readChoices(
  answer: ChoiceAnswer,
  offered: readonly Moment[],
  found: Readonly<Record<string, readonly Candidate[]>>,
): { choices: ReadChoices; unmatched: number } {
  const ids = new Set(offered.map((m) => m.id));
  const codes = new Map(
    offered.flatMap(({ id }) =>
      (found[id] ?? []).map((_, i) => [codeOf(id, i), id] as const),
    ),
  );
  const choices = new Map<string, Choice>();
  let unmatched = 0;
  for (const choice of answer.choices) {
    const sounds = choice.sounds
      .map(leadingId)
      .filter((code) => code !== undefined);
    const fromCodes = new Set(sounds.flatMap((code) => codes.get(code) ?? []));
    const named = leadingId(choice.moment);
    const id =
      named && ids.has(named)
        ? named
        : fromCodes.size === 1
          ? [...fromCodes][0]
          : undefined;
    if (id === undefined) {
      unmatched++;
      continue;
    }

    const valid = sounds.filter((code) => codes.get(code) === id);
    // A row with broken codes must not hide a later pick or become a request to search again.
    if (valid.length === 0 && choice.sounds.length > 0) continue;
    const previous = choices.get(id);
    if (!previous || (previous.sounds.length === 0 && valid.length > 0))
      choices.set(id, { ...choice, moment: id, sounds: valid });
  }
  return { choices, unmatched };
}

export interface Moment {
  id: string;
  atMs: number;
  hear: string;
  names: string[];
  /** What to look for online; only a second search has some. */
  titles?: string[];
  shape: "hit" | "stretch";
  seconds: number;
  level: SoundLevel;
  why: string;
}

/** The most moments an agent may ask for. */
export const mostMoments = ({
  audio,
  sober,
}: Pick<Storyboard, "audio" | "sober">): number =>
  Math.max(2, Math.round(audio.durationMs / (sober ? 15_000 : 7_000)));

/** What to look for, as short as the library can use it. */
const inWords = ({ hear, names }: { hear: string; names: string[] }) => ({
  hear: hear.trim().slice(0, 300),
  names: names
    .map((n) => n.trim().slice(0, 60))
    .filter(Boolean)
    .slice(0, 4),
});

const SECONDS = { hit: [0.2, 3.5], stretch: [1, 6] } as const;
/** What goes on in the picture is heard as long as the picture, up to here (V12-39). */
const PICTURE_SECONDS = 10;
/** And a little over the cut, where it dies away. */
const OVER_CUT_S = 0.4;
/** From the loudest: what gives way when two moments are too close. */
const WEIGHT = { big: 3, strong: 2, normal: 1, quiet: 0 } as const;
/** A death or a disaster: its sounds are there, and nothing hits. */
const SOBER = {
  big: "normal",
  strong: "normal",
  normal: "normal",
  quiet: "quiet",
} as const satisfies Record<SoundLevel, SoundLevel>;

/** What is left to place when other sounds of the video stay (V12-55). */
export interface Scope {
  /** The ids of the scenes that changed. */
  scenes: readonly string[];
  /** How many more moments the video can take. */
  most: number;
  /** Where the sounds that stay are. */
  taken: readonly number[];
  /** One of them is the big hit. */
  big: boolean;
  /** Breaths that stay: nothing near them. */
  breaths?: readonly { start: number; end: number }[] | undefined;
}

/**
 * The scene a moment names: by its id, or by its kind (`journey`, `journey@2`,
 * as a comment names it, V12-59) when that leaves only one. Undefined: nothing
 * or more than one.
 */
export function namedScene(
  { scene: named, on }: Pick<MomentsAnswer["moments"][number], "scene" | "on">,
  { scenes, captions }: Storyboard,
  scope?: Scope,
): Storyboard["scenes"][number] | undefined {
  const id = leadingId(named) ?? "";
  const byId =
    scenes.find((s) => s.id === named) ?? scenes.find((s) => s.id === id);
  if (byId) return byId;
  const version = /@\d+/.exec(named)?.[0];
  const of = scenes.filter((s) => {
    const [kind] = s.scene.split("@");
    return (
      kind === id &&
      (!version || s.scene === kind + version) &&
      (!scope || scope.scenes.includes(s.id))
    );
  });
  if (of.length < 2 || !on) return of.length === 1 ? of[0] : undefined;
  // The one whose own voice has the word, as the prompt lists it.
  const said = of.filter((s) => {
    const own = captions.words.filter(
      (w) => w.startMs >= s.startMs - 80 && w.startMs < s.endMs - 80,
    );
    return cueTime(own, on, 0, Infinity) !== null;
  });
  return said.length === 1 ? said[0] : undefined;
}

/** The answer as moments of the video: on its real timing, few enough, far enough apart. */
export function readMoments(
  answer: MomentsAnswer,
  storyboard: Storyboard,
  breaths: readonly BreathWindow[] = [],
  scope?: Scope,
): Moment[] {
  const { captions, audio, sober } = storyboard;
  const placed = answer.moments.flatMap((m) => {
    const scene = namedScene(m, storyboard, scope);
    if (!scene) return [];
    const cue = m.on
      ? cueTime(captions.words, m.on, scene.startMs, scene.endMs)
      : 0;
    // A word that is not spoken there: the start of the scene is a fair guess.
    const atMs = scene.startMs + Math.round((cue ?? 0) * 1000);
    if (atMs > audio.durationMs - 300) return [];
    if (
      scope &&
      (!scope.scenes.includes(scene.id) ||
        scope.taken.some((t) => Math.abs(t - atMs) < APART_MS) ||
        scope.breaths?.some(
          (b) => atMs > b.start - APART_MS && atMs < b.end + APART_MS,
        ))
    )
      return [];
    const [min, max] = SECONDS[m.shape];
    const wholeScene = m.shape === "stretch" && atMs === scene.startMs;
    return [
      {
        atMs,
        ...inWords(m),
        shape: m.shape,
        seconds: wholeScene
          ? Math.min(
              PICTURE_SECONDS,
              (scene.endMs - scene.startMs) / 1000 + OVER_CUT_S,
            )
          : Math.min(max, Math.max(min, m.seconds)),
        level: sober ? SOBER[m.level] : m.level,
        why: m.why.trim().slice(0, 400),
      },
    ];
  });
  const kept: typeof placed = [];
  for (const m of [...placed].sort(
    (a, b) => WEIGHT[b.level] - WEIGHT[a.level] || a.atMs - b.atMs,
  )) {
    if (kept.length >= (scope?.most ?? mostMoments(storyboard))) break;
    if (kept.some((k) => Math.abs(k.atMs - m.atMs) < APART_MS)) continue;
    // One big hit: a second one is only strong.
    const level =
      m.level === "big" && (scope?.big || kept.some((k) => k.level === "big"))
        ? "strong"
        : m.level;
    kept.push({ ...m, level });
  }
  const ordinary = kept
    .sort((a, b) => a.atMs - b.atMs)
    .map((m, i) => ({ id: `m${i + 1}`, ...m }));
  const extra = breaths.flatMap((window): Moment[] => {
    const breath = answer.moments.find(
      (m) => names([window], m.scene) && m.shape === "stretch" && m.hear.trim(),
    );
    return breath
      ? [
          {
            id: window.id,
            atMs: window.start,
            ...inWords(breath),
            shape: "stretch",
            seconds: (window.end - window.start) / 1000,
            level: "quiet",
            why: breath.why.trim().slice(0, 400),
          },
        ]
      : [];
  });
  return [...ordinary, ...extra];
}

/** The moments nothing fits, in the other words the agent gave for them. */
export const secondSearch = (
  moments: readonly Moment[],
  choices: ReadChoices,
): Moment[] =>
  moments.flatMap((m) => {
    const answer = choices.get(m.id);
    const words = answer?.instead && inWords(answer.instead);
    return answer?.sounds.length === 0 && words?.hear
      ? [
          {
            ...m,
            ...words,
            titles: inWords({ hear: "", names: answer!.instead!.titles }).names,
          },
        ]
      : [];
  });
