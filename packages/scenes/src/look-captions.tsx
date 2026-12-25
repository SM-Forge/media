import {
  captionStyle,
  cueWord,
  type CaptionWord,
  type SafeZone,
} from "@media/schema";
import { useMemo } from "react";
import { useVideoConfig } from "remotion";
import { fade, useBrand } from "./brand.js";
import { useLook } from "./look.js";
import { back, lerp, useT } from "./time.js";

// V12-25: the captions of a video with a look, as in the approved Voyager
// video: short groups that end where the phrase does, large, on the picture.

const MAX_WORDS = 4;
const MAX_CHARS = 20;
const PHRASE_END = /[.,?!:;…]["»”’)]*$/;
/** A lone word this short joins the group before it. */
const ORPHAN = 7;

/** Groups of up to four words that never run across the end of a phrase or into the next scene. */
export function captionGroups(
  words: readonly CaptionWord[],
  cuts: readonly number[] = [],
): CaptionWord[][] {
  const ends = (w: CaptionWord, next: CaptionWord | undefined) =>
    !next ||
    PHRASE_END.test(w.text) ||
    cuts.some((c) => w.startMs < c && next.startMs >= c);
  const groups: CaptionWord[][] = [];
  let group: CaptionWord[] = [];
  let closed = true;
  words.forEach((w, i) => {
    group.push(w);
    const next = words[i + 1];
    const chars = group.reduce((n, g) => n + g.text.length + 1, 0);
    const end = ends(w, next);
    if (
      !end &&
      group.length < MAX_WORDS &&
      chars + (next?.text.length ?? 0) <= MAX_CHARS
    )
      return;
    const before = groups.at(-1);
    if (before && !closed && group.length === 1 && w.text.length < ORPHAN)
      before.push(w);
    else groups.push(group);
    group = [];
    closed = end;
  });
  return groups;
}

const UNITS =
  "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(
    " ",
  );
const TENS = "twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
/** A word to compare: a small number is the same in letters and in figures. */
export function asFigure(word: string): string {
  const w = cueWord(word);
  if (w === "hundred") return "100";
  if (UNITS.includes(w)) return String(UNITS.indexOf(w));
  const [ten, unit] = w.split("-");
  const tens = TENS.indexOf(ten!);
  if (tens < 0) return w;
  return String((tens + 2) * 10 + (unit ? UNITS.indexOf(unit) : 0));
}

/** Words this short say nothing on their own: "and", "in the". */
const SMALL = 3;

/**
 * Whether the scene already writes the group in large: all of its words that
 * say something, and most of the others.
 */
export function alreadyShown(
  group: readonly CaptionWord[],
  shown: readonly string[],
): boolean {
  const big = new Set(
    shown.flatMap((s) => s.split(/\s+/).map(asFigure)).filter(Boolean),
  );
  const words = group.map((w) => asFigure(w.text));
  const there = words.filter((w) => big.has(w)).length;
  return (
    there * 2 >= words.length &&
    there > 0 &&
    words.every((w) => big.has(w) || (w.length <= SMALL && !/\d/.test(w)))
  );
}

export function LookCaptions({
  words,
  style,
  zone,
  cuts,
  shown,
}: {
  words: readonly CaptionWord[];
  style: string;
  zone: SafeZone;
  /** When the scenes start, in ms. */
  cuts: readonly number[];
  /** What the scene on screen writes large. */
  shown: readonly string[];
}) {
  const t = useT();
  const b = useBrand();
  const look = useLook();
  const { width } = useVideoConfig();
  const groups = useMemo(() => captionGroups(words, cuts), [words, cuts]);
  const ms = t * 1000 + 30;
  const group = groups.findLast((g) => g[0]!.startMs <= ms);
  const cut = cuts.findLast((c) => c <= t * 1000) ?? 0;
  if (
    !group ||
    ms > group.at(-1)!.endMs + 380 ||
    // A shot changes just before its word: what was said over the last one leaves with it.
    group.at(-1)!.startMs < cut ||
    alreadyShown(group, shown)
  )
    return null;
  // Centred like the scenes, so both sides keep the larger margin.
  const side = Math.max(zone.left, zone.right - 30);
  const room = width - 2 * side;
  const chars = group.reduce((n, w) => n + w.text.length, 0);
  const size = Math.max(
    46,
    Math.min(76, Math.floor(room / (chars * 0.59 + group.length * 0.48))),
  );
  const pill = captionStyle(style).highlight !== "colour";
  const p = look.sober ? 1 : back(t, group[0]!.startMs / 1000 - 0.03, 0.2);
  return (
    <div
      data-caption-zone=""
      data-caption-style="look"
      style={{
        position: "absolute",
        left: side,
        right: side,
        bottom: zone.bottom,
        textAlign: "center",
        whiteSpace: "nowrap",
        transform: `scale(${lerp(0.86, 1, p)})`,
        fontFamily: b.font,
        fontWeight: 850,
        fontSize: size,
        letterSpacing: "-0.035em",
        lineHeight: 1.18,
      }}
    >
      {group.map((w, k) => {
        const said = ms >= w.startMs;
        const next = group[k + 1];
        const on = said && (!next || ms < next.startMs);
        return (
          <span
            key={`${w.startMs}-${k}`}
            aria-current={on ? "true" : undefined}
            style={{
              display: "inline-block",
              margin: "0 0.05em",
              padding: "0 0.17em",
              borderRadius: "0.22em",
              background: on && pill ? look.accent : "transparent",
              color: on
                ? pill
                  ? look.onAccent
                  : look.accent
                : w.highlight && said
                  ? look.accent
                  : look.ink,
              opacity: said ? 1 : 0.46,
              textShadow:
                on && pill
                  ? "none"
                  : `0 3px 18px ${fade(look.ground, 95)}, 0 0 4px ${fade(look.ground, 90)}`,
              transform: on && !look.sober ? "translateY(-3px)" : "none",
            }}
          >
            {w.text}
          </span>
        );
      })}
    </div>
  );
}
