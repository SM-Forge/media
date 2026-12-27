import { z } from "zod";
import { useRoom, withClearText, wrapped } from "../clear.js";
import { fade, useBrand } from "../brand.js";
import { Shot } from "../finish.js";
import { useLook } from "../look.js";
import { defineScene } from "../scene.js";
import { back, ease, inOut, lerp, shake, useCues, useT } from "../time.js";
import { Disc, glyph, Inset, Sheet, visual, wrapSize } from "./parts.js";
import { inTurn, text } from "./text.js";
import { AREA, cue, SourceNote, Stamp, stamp } from "./type.js";

const props = z.strictObject({
  links: z
    .array(
      z.strictObject({
        text: text(34),
        icon: glyph.nullable(),
        visual: visual.nullable().describe("an image"),
        on: cue,
      }),
    )
    .min(2)
    .max(4),
  end: z
    .enum(["alarm", "accent"])
    .describe("alarm: it ends badly; accent: it ends well, or neither"),
  stamp,
});

/** One thing causes the next: each push lands on its word. */
function Chain({
  links,
  end,
  stamp: mark,
  insets = false,
}: z.infer<typeof props> & {
  /** Its pictures fill a side of their card (V12-36). */
  insets?: boolean;
}) {
  const t = useT();
  const b = useBrand();
  const look = useLook();
  const at = useCues(
    links.map((l) => l.on),
    (i) => i * 0.9,
  );
  at[0] = 0;
  const n = links.length;
  const step = (AREA.bottom - AREA.top) / n;
  const pictured = insets && links.some((l) => l.visual);
  const height = Math.min(pictured ? 330 : 250, step - 62);
  const width = pictured ? 830 : 720;
  const middle = (i: number) => AREA.top + step * (i + 0.5);
  const room = useRoom(1.05);
  /** The edges of a card: its words, a little inside them, are clear. */
  const left = (i: number) => {
    if (!room.clear) return i % 2 ? 1080 - 60 - width : 60;
    const y = middle(i);
    const free = room.sides(y - height / 2, y + height / 2, 60 + 34, 1020 - 36);
    return i % 2 ? free.right + 30 - width : free.left - 24;
  };
  return (
    <Shot
      over={
        <>
          <Stamp value={mark} y={900} />
          <SourceNote visuals={links.map((l) => l.visual)} solid={insets} />
        </>
      }
    >
      <svg width={1080} height={1920} style={{ position: "absolute" }}>
        {links.slice(1).map((_, i) => {
          // From under one card to the top of the next, swinging out to its side.
          const from = [i % 2 ? 330 : 750, middle(i) + height / 2 - 6] as const;
          const to = [
            i % 2 ? 420 : 660,
            middle(i + 1) - height / 2 - 26,
          ] as const;
          const p = inOut(t, at[i + 1]! - 0.32, 0.34);
          const path = `M${from.join(" ")} C${from[0]} ${to[1] - 10} ${to[0]} ${from[1] + 10} ${to.join(" ")}`;
          return (
            <g key={i}>
              <path
                d={path}
                fill="none"
                stroke={fade(look.ink, 22)}
                strokeWidth={10}
                strokeDasharray="3 24"
                strokeLinecap="round"
              />
              <path
                d={path}
                fill="none"
                stroke={look.accent}
                strokeWidth={14}
                strokeLinecap="round"
                pathLength={1}
                strokeDasharray={`${p} 2`}
                opacity={p > 0.01 ? 1 : 0}
              />
              <path
                d={`M${to[0] - 30} ${to[1] - 12}L${to[0]} ${to[1] + 20}L${to[0] + 30} ${to[1] - 12}`}
                fill="none"
                stroke={look.accent}
                strokeWidth={14}
                strokeLinecap="round"
                strokeLinejoin="round"
                opacity={ease(t, at[i + 1]! - 0.06, 0.08)}
              />
            </g>
          );
        })}
      </svg>
      {links.map((l, i) => {
        const start = at[i]!;
        const on = t >= start;
        const last = i === n - 1;
        const inset = insets ? l.visual : null;
        const beside = inset ? height * 1.12 : 0;
        const now = on && (last || t < at[i + 1]!);
        const p = look.sober ? ease(t, start, 0.5) : back(t, start, 0.34);
        const bad = last && end === "alarm";
        const disc = Math.min(168, height - 50);
        const before = inset
          ? beside + 30
          : (l.visual ?? l.icon)
            ? 34 + disc + 30
            : 34;
        const y = middle(i);
        const words = room.clear
          ? Math.min(
              width - 40,
              room.sides(y, y + height / 2).right - left(i),
            ) -
            before -
            12
          : width - (inset ? beside + 76 : (l.visual ?? l.icon) ? 280 : 90);
        const fill = bad ? look.alert : last ? look.accent : look.card;
        const ink = bad ? look.onAlert : last ? look.onAccent : look.onCard;
        const place = {
          position: "absolute",
          left: left(i),
          top: middle(i) - height / 2,
          width,
          height,
          borderRadius: 34,
        } as const;
        if (!on)
          return (
            <div
              key={i}
              style={{
                ...place,
                boxSizing: "border-box",
                border: `5px dashed ${fade(look.ink, 26)}`,
              }}
            />
          );
        return (
          <Sheet
            key={i}
            style={{
              ...place,
              display: "flex",
              alignItems: "center",
              gap: 30,
              padding: inset ? "0 36px 0 0" : "0 40px 0 34px",
              ...(inset ? { overflow: "hidden" } : {}),
              ...(last
                ? {
                    background: `linear-gradient(160deg, color-mix(in srgb, ${fill} 84%, ${look.glow}), ${fill} 58%)`,
                  }
                : {}),
              opacity: now ? 1 : 0.86,
              // The push of the one before.
              transform: `${last && !look.sober ? shake(t, start + 0.05, 15) : ""} translateX(${look.sober ? 0 : (1 - p) * (i % 2 ? 220 : -220)}px) rotate(${look.sober ? 0 : (i % 2 ? 1.2 : -1.2) + (1 - p) * (i % 2 ? 7 : -7)}deg) scale(${lerp(0.9, now ? 1.03 : 1, p)})`,
            }}
          >
            {inset && (
              <Inset
                visual={inset}
                style={{ width: beside, height: "100%", flexShrink: 0 }}
              />
            )}
            {!inset && (l.visual ?? l.icon) && (
              <Disc
                visual={l.visual}
                icon={l.icon}
                size={disc}
                style={{ flexShrink: 0 }}
              />
            )}
            <div
              style={{
                fontFamily: b.font,
                fontWeight: 850,
                letterSpacing: "-0.035em",
                lineHeight: 1.06,
                color: ink,
                fontSize: room.clear
                  ? wrapped(l.text, words, height - 40, 84, {
                      ...{ leading: 1.06, tracking: -0.035 },
                    })
                  : wrapSize(l.text, words, height - 40, 84),
              }}
            >
              {l.text}
            </div>
          </Sheet>
        );
      })}
    </Shot>
  );
}

export const chain = defineScene({
  key: "chain",
  version: 1,
  minMs: 1800,
  maxMs: 9000,
  description:
    "Two to four links: each one causes the next, and lands on its word with an arrow from the one before. For a cause and what followed, a plan that went wrong, a reaction.",
  propsSchema: props,
  component: Chain,
  shows: (p) => inTurn(p.links),
  defaultProps: {
    links: [
      { text: "Warm air comes in", icon: "cloud", visual: null, on: null },
      { text: "The pressure climbs", icon: "bolt", visual: null, on: null },
      { text: "It gives way", icon: "warning", visual: null, on: null },
    ],
    end: "alarm",
    stamp: null,
  },
});

/** V12-36: a link's real picture fills a side of its card. */
export const chain2 = defineScene({
  ...chain,
  version: 2,
  insets: true,
  description:
    "Two to four links: each one causes the next, and lands on its word with an arrow from the one before. A real picture fills a side of its card. For a cause and what followed, a plan that went wrong, a reaction.",
  component: (p) => <Chain {...p} insets />,
});

/** V12-98: its words stay clear of what the platforms cut off or cover. */
export const chain3 = withClearText(chain2);
