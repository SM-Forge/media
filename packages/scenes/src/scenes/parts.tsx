import type { CSSProperties, ReactNode } from "react";
import { Img } from "remotion";
import { z } from "zod";
import { fade, useBrand } from "../brand.js";
import { GLYPH_NAMES, GLYPHS, type GlyphName } from "../glyphs.js";
import { sized, useRoom } from "../clear.js";
import { useLook } from "../look.js";
import { useT } from "../time.js";
import { useVisual } from "../visuals.js";
import { fitSize } from "./type.js";

// V12-26: the pieces the scenes that explain are made of.

export const glyph = z.enum(GLYPH_NAMES);
export const visual = z.string().min(1);

export function Glyph({
  name,
  size,
  colour,
  style,
}: {
  name: GlyphName;
  size: number;
  colour?: string;
  style?: CSSProperties;
}) {
  const { ink } = useLook();
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      style={{ display: "block", ...style }}
    >
      <path d={GLYPHS[name]} fill={colour ?? ink} fillRule="evenodd" />
    </svg>
  );
}

/** A thing or a place, as a disc: its real picture where there is one, a shape where there is none. */
export function Disc({
  visual: id,
  icon,
  size,
  lit = false,
  style,
}: {
  visual: string | null;
  icon: GlyphName | null;
  size: number;
  lit?: boolean;
  style?: CSSProperties;
}) {
  const look = useLook();
  const found = useVisual(id);
  return (
    <div
      style={{
        width: size,
        height: size,
        boxSizing: "border-box",
        borderRadius: "50%",
        overflow: "hidden",
        display: "grid",
        placeItems: "center",
        background: found
          ? look.card
          : lit
            ? `radial-gradient(circle at 34% 26%, color-mix(in srgb, ${look.accent} 78%, ${look.card}), ${look.accent} 62%)`
            : `radial-gradient(circle at 34% 26%, ${look.card}, color-mix(in srgb, ${look.card} 82%, ${look.onCard}))`,
        border: `${Math.max(6, size * 0.035)}px solid ${lit ? look.accent : look.card}`,
        boxShadow: `0 ${size * 0.14}px ${size * 0.26}px ${fade("black", 40)}, inset 0 0 0 2px ${fade("black", 10)}`,
        ...style,
      }}
    >
      {found ? (
        <Img
          src={found.url}
          style={{
            width: found.kind === "logo" ? "68%" : "100%",
            height: found.kind === "logo" ? "68%" : "100%",
            objectFit: found.kind === "logo" ? "contain" : "cover",
          }}
        />
      ) : (
        <Glyph
          name={icon ?? "dot"}
          size={size * 0.52}
          colour={lit ? look.onAccent : look.onCard}
        />
      )}
    </div>
  );
}

/** A line of heavy type that fits its box. */
/** A real picture that fills one side of a card: large enough to be seen, not a dot beside the words (V12-36). */
export function Inset({
  visual: id,
  style,
}: {
  visual: string;
  style?: CSSProperties;
}) {
  const t = useT();
  const look = useLook();
  const found = useVisual(id);
  const logo = found?.kind === "logo";
  return (
    <div
      data-inset=""
      style={{
        position: "relative",
        overflow: "hidden",
        display: "grid",
        placeItems: "center",
        background: found
          ? look.card
          : `linear-gradient(150deg, ${look.glow}, ${look.dim})`,
        ...style,
      }}
    >
      {found && (
        <Img
          src={found.url}
          style={{
            position: "absolute",
            inset: logo ? "14%" : 0,
            width: logo ? "72%" : "100%",
            height: logo ? "72%" : "100%",
            objectFit: logo ? "contain" : "cover",
            transform: logo ? undefined : `scale(${1.02 + 0.02 * t})`,
          }}
        />
      )}
    </div>
  );
}

export function Heavy({
  children,
  width,
  max,
  colour,
  style,
}: {
  children: string;
  width: number;
  max: number;
  colour?: string;
  style?: CSSProperties;
}) {
  const b = useBrand();
  const { ink } = useLook();
  const { clear } = useRoom();
  return (
    <div
      style={{
        fontFamily: b.font,
        fontWeight: 850,
        fontSize: clear
          ? sized([children], width, max, { tracking: -0.04 })
          : fitSize([children], width, max),
        letterSpacing: "-0.04em",
        lineHeight: 1.02,
        whiteSpace: "nowrap",
        color: colour ?? ink,
        ...style,
      }}
    >
      {children}
    </div>
  );
}

/** Heavy type on several lines: the largest size that fits the box. */
export function wrapSize(
  line: string,
  width: number,
  height: number,
  max: number,
  { em = 0.6, leading = 1.12 } = {},
): number {
  const words = line.split(/\s+/);
  for (let size = max; size > 24; size -= 2) {
    const perLine = width / (size * em);
    let lines = 1;
    let used = 0;
    for (const w of words) {
      if (used > 0 && used + 1 + w.length > perLine) {
        lines += 1;
        used = w.length;
      } else used += (used > 0 ? 1 : 0) + w.length;
    }
    const longest = Math.max(...words.map((w) => w.length));
    if (longest <= perLine && lines * size * leading <= height) return size;
  }
  return 24;
}

/** A sheet of the look's own card, with light on its edge and a shadow under it. */
export function Sheet({
  children,
  style,
}: {
  children: ReactNode;
  style?: CSSProperties;
}) {
  const look = useLook();
  return (
    <div
      style={{
        boxSizing: "border-box",
        background: `linear-gradient(160deg, ${look.card}, color-mix(in srgb, ${look.card} 91%, ${look.onCard}))`,
        color: look.onCard,
        borderRadius: 34,
        boxShadow: `0 44px 84px ${fade("black", 40)}, 0 8px 18px ${fade("black", 22)}, inset 0 2px 0 ${fade("white", 70)}, 0 0 0 2px ${fade(look.onCard, 8)}`,
        ...style,
      }}
    >
      {children}
    </div>
  );
}

/** A caret that blinks. */
export function Caret({ height, colour }: { height: number; colour: string }) {
  const t = useT();
  return (
    <span
      style={{
        display: "inline-block",
        width: Math.max(4, height * 0.08),
        height,
        marginLeft: height * 0.08,
        verticalAlign: "-0.12em",
        background: colour,
        opacity: Math.floor(t * 2.2) % 2 ? 0.15 : 1,
      }}
    />
  );
}

/** Three dots: somebody is typing. */
export function Typing({ size, colour }: { size: number; colour: string }) {
  const t = useT();
  return (
    <div style={{ display: "flex", gap: size * 0.6 }}>
      {[0, 1, 2].map((i) => (
        <i
          key={i}
          style={{
            width: size,
            height: size,
            borderRadius: "50%",
            background: colour,
            opacity: 0.35 + 0.65 * Math.max(0, Math.sin(t * 7 - i * 0.9)),
            transform: `translateY(${-size * 0.4 * Math.max(0, Math.sin(t * 7 - i * 0.9))}px)`,
          }}
        />
      ))}
    </div>
  );
}
