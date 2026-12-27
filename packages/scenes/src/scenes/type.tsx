import type { CSSProperties, ReactNode } from "react";
import { Easing } from "remotion";
import { z } from "zod";
import { ACCENT_SERIF_CSS, fade, useBrand } from "../brand.js";
import { sized, useRoom } from "../clear.js";
import { useLook } from "../look.js";
import { back, ease, lerp, shake, useCue, useT } from "../time.js";
import { useVisuals, sourceLine } from "../visuals.js";
import { text } from "./text.js";

/** The word something lands on: the script's exact word, `#2` for its second time; null: as the scene opens. */
export const cue = z
  .string()
  .min(1)
  .max(60)
  .nullable()
  .describe(
    'the exact word of the script it lands on, spoken during this scene ("burst", or "the #2" for its second time); null: as the scene opens',
  );

export const label = z
  .strictObject({ text: text(34), on: cue })
  .nullable()
  .describe("a small label stuck on the picture; left out: none");
export const stamp = z
  .strictObject({ text: text(14), on: cue })
  .nullable()
  .describe("a stamp slammed across the shot; never in a sober video");

/** V12-44: who says so, never what the number is: readStoryboard holds it against the research. */
export const source = text(60)
  .nullable()
  .describe(
    "the site or publication the number comes from, by its name; never what the number is",
  );

/** The frame's room for what matters: under the source line, above the captions. */
export const AREA = { top: 345, bottom: 1385, side: 64 } as const;

const NARROW = /[iljtfrI1.,'’!:;|()\s-]/;
const WIDE = /[mwMW%@&—]/;
/** Roughly how wide a line of heavy sans is, in em. */
export function widthInEm(line: string, tracking = -0.045): number {
  return [...line].reduce(
    (n, c) =>
      n +
      tracking +
      (NARROW.test(c)
        ? 0.36
        : WIDE.test(c)
          ? 0.95
          : /[A-Z]/.test(c)
            ? 0.74
            : /\d/.test(c)
              ? 0.68
              : 0.62),
    0,
  );
}
/** The largest size at which every line fits in `width` px. */
export const fitSize = (
  lines: readonly string[],
  width: number,
  max: number,
): number =>
  Math.floor(
    Math.min(
      max,
      ...lines.map((l) => width / Math.max(0.4, widthInEm(l)) / 1.02),
    ),
  );

/** Type that stays readable on a picture. */
export const useTypeShadow = (): string => {
  const { side, ground } = useLook();
  return side === "dark"
    ? `0 8px 46px ${fade(ground, 92)}, 0 2px 10px ${fade(ground, 60)}`
    : `0 0 40px ${fade(ground, 90)}`;
};

/** Big type that slams in on its word; in a sober video it settles instead. */
export function Slam({
  at,
  size,
  children,
  style,
}: {
  at: number;
  size: number;
  children: ReactNode;
  style?: CSSProperties;
}) {
  const t = useT();
  const b = useBrand();
  const { sober, ink } = useLook();
  if (t < at) return <div style={{ height: size * 0.94 }} />;
  const p = sober ? ease(t, at, 0.7) : ease(t, at, 0.2, Easing.out(Easing.exp));
  return (
    <div
      style={{
        textAlign: "center",
        fontFamily: b.font,
        fontWeight: 900,
        fontSize: size,
        letterSpacing: "-0.05em",
        lineHeight: 0.94,
        whiteSpace: "nowrap",
        color: ink,
        transform: `${sober ? "" : shake(t, at + 0.06, 13, 0.3)} scale(${lerp(sober ? 1.05 : 2.1, 1, p) + (t - at) * 0.01})`,
        opacity: sober ? p : Math.min(1, p * 2),
        filter: p < 0.9 ? `blur(${(1 - p) * (sober ? 5 : 14)}px)` : undefined,
        ...style,
      }}
    >
      {children}
    </div>
  );
}

/** A label stuck on the picture, a little crooked. */
export function Label({
  value,
  x,
  y,
  rotate = -3,
  size = 46,
  fallback = 0.5,
}: {
  value: z.infer<typeof label>;
  x: number;
  y: number;
  rotate?: number;
  size?: number;
  fallback?: number;
}) {
  const t = useT();
  const b = useBrand();
  const { card, onCard, sober } = useLook();
  const at = useCue(value?.on, fallback);
  const room = useRoom();
  if (!value || t < at) return null;
  const p = sober ? ease(t, at, 0.4) : back(t, at, 0.3);
  // The card itself stays clear, so its edges count too.
  const wide = room.width(820, y - 50, y + 50, x) - 1.3 * size;
  return (
    <div
      style={{
        position: "absolute",
        left: x,
        top: y,
        transform: `translate(-50%, -50%) rotate(${sober ? 0 : rotate + Math.sin(t * 2.4) * 0.6}deg) scale(${lerp(sober ? 1 : 1.6, 1, p)})`,
        opacity: Math.min(1, p * 1.6),
        whiteSpace: "nowrap",
        fontFamily: b.font,
        fontWeight: 800,
        fontSize: room.clear
          ? sized([value.text], wide, size, { tracking: -0.02 })
          : Math.min(size, fitSize([value.text], 820, size)),
        letterSpacing: "-0.02em",
        background: card,
        color: onCard,
        padding: "0.32em 0.62em",
        borderRadius: "0.32em",
        boxShadow: `0 18px 44px ${fade("black", 38)}, 0 0 0 2px ${fade(onCard, 8)}`,
      }}
    >
      {value.text}
    </div>
  );
}

/** A rubber stamp: it hits, and the ink is not even. */
export function Stamp({
  value,
  x = 540,
  y,
  rotate = -9,
  fallback = 0.8,
}: {
  value: z.infer<typeof stamp>;
  x?: number;
  y: number;
  rotate?: number;
  fallback?: number;
}) {
  const t = useT();
  const b = useBrand();
  const { alert, onAlert, sober } = useLook();
  const at = useCue(value?.on, fallback);
  const room = useRoom();
  if (!value || sober || t < at) return null;
  const p = ease(t, at, 0.14, Easing.in(Easing.quad));
  const words = value.text.toUpperCase();
  const size = room.clear
    ? sized([words], room.width(640, y - 60, y + 60, x), 128)
    : fitSize([words], 640, 128);
  return (
    <div
      style={{
        position: "absolute",
        left: x,
        top: y,
        transform: `translate(-50%, -50%) ${shake(t, at + 0.12, 14)} rotate(${rotate}deg) scale(${lerp(2.4, 1, p)})`,
        opacity: Math.min(1, p * 1.4),
        whiteSpace: "nowrap",
        fontFamily: b.font,
        fontWeight: 900,
        fontSize: size,
        lineHeight: 1,
        letterSpacing: "-0.03em",
        textTransform: "uppercase",
        color: onAlert,
        background: alert,
        padding: "0.2em 0.34em",
        borderRadius: 20,
        outline: `7px solid ${fade(onAlert, 88)}`,
        outlineOffset: -21,
        boxShadow: `0 26px 60px ${fade("black", 46)}`,
      }}
    >
      {value.text}
    </div>
  );
}

/** Where the real thing on screen comes from (FR-LIB-3): always there, never the agent's choice. */
export function SourceNote({
  visuals,
  note = null,
  solid = false,
}: {
  visuals: readonly (string | null | undefined)[];
  note?: string | null;
  /** On a picture that may hold writing of its own: nothing shows through (V12-36). */
  solid?: boolean;
}) {
  const b = useBrand();
  const { side, ground, ink } = useLook();
  const room = useRoom();
  const line = sourceLine(
    useVisuals(visuals.filter((v) => typeof v === "string")),
    note,
  );
  if (!line) return null;
  return (
    <div
      data-source=""
      style={{
        position: "absolute",
        top: 262,
        left: 70,
        right: 70,
        textAlign: "center",
      }}
    >
      <span
        style={{
          display: "inline-block",
          // Its padding and its border may stand at the edge.
          maxWidth: Math.min(900, room.width(900, 262, 400) + 44),
          boxSizing: "border-box",
          fontFamily: b.mono,
          fontWeight: 600,
          // Many credits still leave the top of the scene free (V12-36).
          fontSize:
            solid && line.length > 110 ? 17 : line.length > 58 ? 21 : 24,
          lineHeight: 1.35,
          padding: "8px 20px",
          borderRadius: 26,
          color: ink,
          background: solid ? ground : fade(ground, side === "dark" ? 72 : 86),
          border: `2px solid ${fade(ink, 18)}`,
        }}
      >
        {line}
      </span>
    </div>
  );
}

export const SERIF = ACCENT_SERIF_CSS;
