import { captionStyle, type CaptionWord, type SafeZone } from "@media/schema";
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";
import { useBrand } from "./brand.js";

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
export const CAPTION_MIN_PX = 40;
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

/**
 * PRD FR-RD-3: captions word by word, the current word highlighted, at most
 * the caption style's number of words, inside the safe zone (TRD §8).
 */
export function Captions({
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
  const inner = width - zone.left - zone.right;
  const fontSize = captionFontSize(
    shown.words.map((w) => w.text),
    inner,
  );
  return (
    <AbsoluteFill
      data-caption-zone=""
      style={{
        justifyContent: "flex-end",
        alignItems: "center",
        padding: `${zone.top}px ${zone.right}px ${zone.bottom}px ${zone.left}px`,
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
          const pill = highlight === "pill";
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
