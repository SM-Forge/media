import {
  captionStyle,
  type CaptionWord,
  type Language,
  type SafeZone,
  type Storyboard,
} from "@media/schema";
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";
import { ACCENT_SERIF_CSS, useBrand } from "./brand.js";
import {
  CAPTION_MIN_PX,
  CAPTION_ROOM,
  fittingSize,
  textEm,
} from "./caption-fit.js";

/** What is on screen at `ms`: the group of `maxWords` holding the word being spoken, and which one it is. */
export function captionAt(
  words: readonly CaptionWord[],
  ms: number,
  maxWords: number,
): { words: CaptionWord[]; current: number } | undefined {
  const spoken = words.findIndex((w) => ms >= w.startMs && ms < w.endMs);
  // Between two words, the last group stays until the next word starts.
  const index =
    spoken >= 0 ? spoken : words.findLastIndex((w) => w.endMs <= ms);
  if (index < 0) return undefined;
  const start = Math.floor(index / maxWords) * maxWords;
  return {
    words: words.slice(start, start + maxWords),
    current: spoken >= 0 ? spoken - start : -1,
  };
}

export const CAPTION_MAX_PX = 72;
export { CAPTION_MIN_PX };
/** A bold sans character is about 0.62 em wide; a pill adds about 1 em. */
const CHAR_EM = 0.62;
const PILL_EM = 1;

/**
 * T4 finding 3: long words overflowed the frame. The size shrinks until
 * the longest word fits on a line and the group fits on two lines, inside
 * `width` px, never below CAPTION_MIN_PX.
 */
export function captionFontSize(
  words: readonly string[],
  width: number,
): number {
  const longest = Math.max(1, ...words.map((w) => w.length));
  const total = words.reduce((n, w) => n + w.length * CHAR_EM + PILL_EM, 0);
  const size = Math.min(
    CAPTION_MAX_PX,
    width / (longest * CHAR_EM + PILL_EM),
    (2 * width) / Math.max(total, 1),
  );
  return Math.max(CAPTION_MIN_PX, Math.floor(size));
}

/** The captions stand this much left of the middle, away from the buttons. */
const LEFT_OF_MIDDLE = 30;
/** The padding of a word in a pill, on both sides. */
const PADDING_EM = 0.5;

/** The widest line of the words at `size`, in em, broken where CAPTION_ROOM ends. */
export function widestLine(
  words: readonly string[],
  size: number,
  pill: boolean,
): number {
  let line = 0;
  let widest = 0;
  for (const word of words) {
    const em = textEm(word) + (pill ? PADDING_EM : 0);
    const longer = line === 0 ? em : line + 0.25 + em;
    line = longer * size <= CAPTION_ROOM ? longer : em;
    widest = Math.max(widest, line);
  }
  return widest;
}

/**
 * PRD FR-RD-3: captions word by word, the current word highlighted, at most
 * the caption style's number of words, inside the safe zone (TRD §8).
 */
export function Captions({
  words,
  style,
  zone,
  sections,
  language = "en",
}: {
  words: readonly CaptionWord[];
  style: string;
  zone: SafeZone;
  sections?: Storyboard["captions"]["sections"];
  language?: Language;
}) {
  if (captionStyle(style).position === "top")
    return (
      <HeadlineCaptions
        words={words}
        zone={zone}
        sections={sections ?? []}
        language={language}
      />
    );
  return <BottomCaptions words={words} style={style} zone={zone} />;
}

function BottomCaptions({
  words,
  style,
  zone,
}: {
  words: readonly CaptionWord[];
  style: string;
  zone: SafeZone;
}) {
  const b = useBrand();
  const frame = useCurrentFrame();
  const { fps, width } = useVideoConfig();
  const { maxWords, highlight } = captionStyle(style);
  const shown = captionAt(words, (frame / fps) * 1000, maxWords);
  if (!shown) return null;
  const pill = highlight === "pill";
  const texts = shown.words.map((w) => w.text);
  const asked = captionFontSize(texts, CAPTION_ROOM);
  // The same distance to both sides of where the captions stand.
  const middle = width / 2 - LEFT_OF_MIDDLE;
  const fontSize = fittingSize(
    asked,
    widestLine(texts, asked, pill),
    2 * Math.min(middle - zone.left, width - zone.right - middle),
  );
  // The room shrinks with the words: a line never breaks at another one.
  const inner = Math.round((CAPTION_ROOM * fontSize) / asked);
  const left = middle - inner / 2;
  return (
    <AbsoluteFill
      data-caption-zone=""
      style={{
        justifyContent: "flex-end",
        alignItems: "center",
        padding: `${zone.top}px ${width - left - inner}px ${zone.bottom}px ${left}px`,
      }}
    >
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          justifyContent: "center",
          gap: Math.round(fontSize / 4),
          maxWidth: inner,
          fontFamily: b.font,
          fontSize,
          fontWeight: 800,
          lineHeight: 1.25,
        }}
      >
        {shown.words.map((w, i) => {
          const on = i === shown.current;
          return (
            <span
              key={`${w.startMs}-${i}`}
              aria-current={on ? "true" : undefined}
              style={{
                padding: pill ? "0.05em 0.25em" : 0,
                borderRadius: pill ? b.radius / 2 : 0,
                background: pill
                  ? on
                    ? b.palette.accent
                    : b.palette.card
                  : "transparent",
                color: on
                  ? pill
                    ? b.palette.card
                    : b.palette.accent
                  : b.palette.fg,
                overflowWrap: "anywhere",
              }}
            >
              {w.text}
            </span>
          );
        })}
      </div>
    </AbsoluteFill>
  );
}

/** The headline band's height under the safe zone's top: label and three lines (V11-02g). */
export const HEADLINE_BAND = 300;
export const HEADLINE_MAX_PX = 68;
export const HEADLINE_MIN_PX = 44;

/** The words in phrases: a phrase ends on . ! ? or :, or after `maxWords`. */
export function headlinePhrases(
  words: readonly CaptionWord[],
  maxWords: number,
): [number, number][] {
  const phrases: [number, number][] = [];
  let start = 0;
  words.forEach((w, i) => {
    if (/[.!?:]["»”)]*$/.test(w.text) || i - start + 1 >= maxWords) {
      phrases.push([start, i + 1]);
      start = i + 1;
    }
  });
  if (start < words.length) phrases.push([start, words.length]);
  return phrases;
}

/** What the headline shows at `ms`: the phrase being spoken and how many of its words are said. */
export function headlineAt(
  words: readonly CaptionWord[],
  ms: number,
  maxWords: number,
): { from: number; to: number; said: number } | undefined {
  const spoken = words.findIndex((w) => ms >= w.startMs && ms < w.endMs);
  const index =
    spoken >= 0 ? spoken : words.findLastIndex((w) => w.endMs <= ms);
  if (index < 0) return undefined;
  const [from, to] = headlinePhrases(words, maxWords).find(
    ([a, b]) => index >= a && index < b,
  )!;
  return { from, to, said: index - from + 1 };
}

const SECTION_LABELS: Record<Language, Record<string, string>> = {
  en: {
    hook: "hook",
    context: "context",
    event: "what happened",
    point: "point",
    doubt: "but",
    proof: "proof",
    turn: "the turn",
    reveal: "the answer",
    outcome: "result",
    cta: "your turn",
  },
  fr: {
    hook: "accroche",
    context: "contexte",
    event: "les faits",
    point: "point",
    doubt: "mais",
    proof: "la preuve",
    turn: "le tournant",
    reveal: "la réponse",
    outcome: "résultat",
    cta: "à vous",
  },
};

/** The section label at `ms`, such as `// 01 — hook`. */
export function sectionLabel(
  sections: NonNullable<Storyboard["captions"]["sections"]>,
  ms: number,
  language: Language,
): string | undefined {
  const k = sections.findLastIndex((s) => s.startMs <= ms);
  if (k < 0) return undefined;
  const kind = sections[k]!.kind;
  const name = SECTION_LABELS[language]?.[kind] ?? kind;
  return `// ${String(k + 1).padStart(2, "0")} — ${name}`;
}

/** Shrinks the headline until the phrase fits three lines of `width` px. */
export function headlineFontSize(
  words: readonly string[],
  width: number,
): number {
  const chars = Math.max(1, words.join(" ").length);
  const size = (2.7 * width) / (chars * 0.55);
  return Math.max(HEADLINE_MIN_PX, Math.min(HEADLINE_MAX_PX, Math.floor(size)));
}

function HeadlineCaptions({
  words,
  zone,
  sections,
  language,
}: {
  words: readonly CaptionWord[];
  zone: SafeZone;
  sections: NonNullable<Storyboard["captions"]["sections"]>;
  language: Language;
}) {
  const b = useBrand();
  const frame = useCurrentFrame();
  const { fps, width } = useVideoConfig();
  const ms = (frame / fps) * 1000;
  const shown = headlineAt(words, ms, captionStyle("headline").maxWords);
  if (!shown) return null;
  const phrase = words.slice(shown.from, shown.to);
  // Above the platforms' buttons only the sides that an app cuts off matter:
  // the headline starts inside them, as wide as ever.
  const inner = CAPTION_ROOM;
  const fontSize = headlineFontSize(
    phrase.map((w) => w.text),
    inner,
  );
  const label = sectionLabel(sections, ms, language);
  return (
    <AbsoluteFill
      data-caption-zone=""
      data-caption-style="headline"
      style={{
        justifyContent: "flex-start",
        alignItems: "flex-start",
        padding: `${zone.top}px ${width - zone.left - inner}px 0 ${zone.left}px`,
      }}
    >
      {label && (
        <div
          data-section-label=""
          style={{
            fontFamily: b.mono,
            fontSize: 30,
            color: b.palette.muted,
            marginBottom: 18,
          }}
        >
          {label}
        </div>
      )}
      <div
        style={{
          maxWidth: inner,
          fontFamily: b.font,
          fontSize,
          fontWeight: 600,
          lineHeight: 1.15,
          color: b.palette.fg,
        }}
      >
        {phrase.map((w, i) => (
          <span
            key={`${w.startMs}-${i}`}
            data-said={i < shown.said ? "true" : "false"}
            style={{
              color: i < shown.said ? b.palette.fg : b.palette.muted,
              opacity: i < shown.said ? 1 : 0.45,
              ...(w.highlight
                ? {
                    fontFamily: ACCENT_SERIF_CSS,
                    fontStyle: "italic",
                    fontWeight: 400,
                    fontSize: "1.12em",
                    color: i < shown.said ? b.palette.accent : b.palette.muted,
                  }
                : {}),
            }}
          >
            {w.text}
            {i < phrase.length - 1 ? " " : ""}
          </span>
        ))}
      </div>
    </AbsoluteFill>
  );
}
