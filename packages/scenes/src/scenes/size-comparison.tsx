import { z } from "zod";
import { fade } from "../brand.js";
import { Shot } from "../finish.js";
import { useLook } from "../look.js";
import { defineScene } from "../scene.js";
import { back, ease, inOut, lerp, shake, useCues, useT } from "../time.js";
import { Heavy, Inset, visual } from "./parts.js";
import { inTurn, text } from "./text.js";
import { AREA, cue, Label, label, SourceNote, Stamp, stamp } from "./type.js";

const props = z.strictObject({
  items: z
    .array(
      z.strictObject({
        name: text(20).describe(
          "short: names longer than 12 run into each other under the bars",
        ),
        value: text(14).describe("the amount as it is written: 35 mph"),
        amount: z
          .number()
          .positive()
          .describe("the same amount as a number, all in one unit"),
        on: cue,
      }),
    )
    .min(2)
    .max(4),
  style: z
    .enum(["bars", "circles"])
    .describe("bars: heights to scale; circles: areas to scale"),
  source: text(60).nullable().describe("where the numbers come from"),
  label,
  stamp,
});

/** V12-36: an amount can show the real thing it is the size of. */
const props2 = props.extend({
  items: z
    .array(
      props.shape.items.element.extend({
        visual: visual
          .nullable()
          .describe("an image of the thing: it fills its bar or its circle"),
      }),
    )
    .min(2)
    .max(4),
});
type Values = Omit<z.infer<typeof props>, "items"> & {
  items: (z.infer<typeof props>["items"][number] & {
    visual?: string | null;
  })[];
};

const BASE = 1262;
const TALLEST = 730;
const WIDEST = 950;

/** Amounts drawn to scale; the camera pulls back when a bigger one comes in. */
function SizeComparison({
  items,
  style,
  source,
  label: tag,
  stamp: mark,
}: Values) {
  const t = useT();
  const look = useLook();
  const at = useCues(
    items.map((i) => i.on),
    (i) => i * 0.9,
  );
  // The first one stands there as the scene opens.
  at[0] = 0;
  const round = style === "circles";
  const size = items.map((i) => (round ? Math.sqrt(i.amount) : i.amount));
  const biggest = Math.max(...size);
  const GAP = 44;
  const slot = (WIDEST - GAP * (items.length - 1)) / items.length;
  // What fills the frame's height, item after item: the scale of the whole drawing.
  let full = size[0]! / 0.62;
  size.forEach((s, i) => {
    if (i === 0) return;
    const most = Math.max(...size.slice(0, i + 1));
    full = lerp(
      full,
      Math.max(most, i === size.length - 1 ? 0 : full),
      inOut(t, at[i]! - 0.12, 0.6),
    );
  });
  // A label at the top keeps clear of the tallest one.
  const tallest = tag ? TALLEST - 110 : TALLEST;
  const room = round ? Math.min(tallest, WIDEST * 0.62) : tallest;
  const px = (s: number) => Math.max(8, (s / full) * room);
  const widths = size.map((s) =>
    round ? Math.max(slot * 0.72, px(s)) : Math.min(slot, 300),
  );
  const total = widths.reduce((n, w) => n + w, 0) + GAP * (items.length - 1);
  const fit = Math.min(1, WIDEST / total);
  const lefts = widths.map(
    (_, i) =>
      540 -
      (total * fit) / 2 +
      widths.slice(0, i).reduce((n, w) => n + (w + GAP) * fit, 0),
  );
  return (
    <Shot
      over={
        <>
          <Label value={tag} x={540} y={AREA.top + 40} />
          <Stamp value={mark} y={760} />
          <SourceNote visuals={items.map((i) => i.visual)} note={source} />
        </>
      }
    >
      {/* Lines that slide down as the camera pulls back. */}
      {Array.from({ length: 14 }, (_, k) => {
        const y = BASE - px(size[0]! * 2 ** (k - 3));
        return y < AREA.top - 40 || y > BASE - 20 ? null : (
          <div
            key={k}
            style={{
              position: "absolute",
              left: 50,
              right: 50,
              top: y,
              height: 3,
              background: fade(look.ink, 11),
            }}
          />
        );
      })}
      <div
        style={{
          position: "absolute",
          left: 40,
          right: 40,
          top: BASE,
          height: 8,
          borderRadius: 4,
          background: look.ink,
        }}
      />
      {items.map((item, i) => {
        const start = at[i]!;
        const w = widths[i]! * fit;
        const middle = lefts[i]! + w / 2;
        const top = size[i] === biggest;
        const colour = top ? look.accent : look.dim;
        const shown = t >= start || i === 0;
        const p =
          i === 0
            ? lerp(0.55, 1, look.sober ? ease(t, 0, 0.7) : back(t, 0, 0.5))
            : look.sober
              ? ease(t, start, 0.7)
              : back(t, start, 0.42);
        const h = px(size[i]!) * fit * p;
        const d = round ? h : w * 0.78;
        return (
          <div key={i}>
            <div
              style={{
                position: "absolute",
                left: middle,
                top: BASE + 26,
                transform: "translateX(-50%)",
                opacity: shown ? 1 : 0.32,
              }}
            >
              <Heavy width={Math.max(slot, w)} max={54}>
                {item.name}
              </Heavy>
            </div>
            {!shown && (
              <div
                style={{
                  position: "absolute",
                  left: middle - 34,
                  top: BASE - 14,
                  width: 68,
                  height: 14,
                  background: fade(look.ink, 30),
                  borderRadius: 6,
                }}
              />
            )}
            {shown && (
              <>
                <div
                  style={{
                    position: "absolute",
                    left: middle - d / 2,
                    top: BASE - h,
                    width: d,
                    height: h,
                    borderRadius: round ? "50%" : "14px 14px 0 0",
                    background: round
                      ? `radial-gradient(circle at 34% 26%, color-mix(in srgb, ${colour} 66%, ${look.glow}), ${colour} 64%)`
                      : `linear-gradient(90deg, color-mix(in srgb, ${colour} 80%, ${look.glow}), ${colour} 34%, color-mix(in srgb, ${colour} 74%, ${look.onCard}))`,
                    boxShadow: `26px 0 50px ${fade("black", 24)}, inset 0 3px 0 ${fade("white", 34)}`,
                  }}
                />
                {item.visual && (
                  // The thing itself, inside an edge of its bar's colour.
                  <Inset
                    visual={item.visual}
                    style={{
                      position: "absolute",
                      left: middle - d / 2 + 8,
                      top: BASE - h + 8,
                      width: Math.max(0, d - 16),
                      height: Math.max(0, h - (round ? 16 : 8)),
                      borderRadius: round ? "50%" : "8px 8px 0 0",
                    }}
                  />
                )}
                <div
                  style={{
                    position: "absolute",
                    left: middle,
                    top: BASE - h - 26,
                    transform: `translate(-50%, -100%) ${look.sober ? "" : shake(t, start + 0.1, 10, 0.3)}`,
                    opacity: ease(t, start, 0.2),
                  }}
                >
                  <Heavy
                    width={Math.max(slot, w)}
                    max={top ? 132 : 88}
                    colour={top ? look.accent : look.ink}
                  >
                    {item.value}
                  </Heavy>
                </div>
              </>
            )}
          </div>
        );
      })}
    </Shot>
  );
}

export const sizeComparison = defineScene({
  key: "size-comparison",
  version: 1,
  minMs: 2000,
  maxMs: 8000,
  description:
    "Two to four amounts drawn to scale, side by side: each grows on its word, and the camera pulls back when a bigger one comes in. For a difference that must be seen: how much more, how much thinner. Only amounts from the script or the research.",
  propsSchema: props,
  component: SizeComparison,
  shows: (p) => [
    ...p.items.map((i) => i.name),
    ...inTurn(p.items.map((i) => ({ text: i.value, on: i.on }))),
  ],
  defaultProps: {
    items: [
      { name: "A person", value: "2 m", amount: 2, on: null },
      { name: "A house", value: "8 m", amount: 8, on: null },
      { name: "The tank", value: "15 m", amount: 15, on: null },
    ],
    style: "bars",
    source: "example figures",
    label: null,
    stamp: null,
  },
});

export const sizeComparison2 = defineScene({
  ...sizeComparison,
  version: 2,
  insets: true,
  description:
    "Two to four amounts drawn to scale, side by side, each filled with the real picture of its thing when there is one: each grows on its word, and the camera pulls back when a bigger one comes in. For a difference that must be seen: how much more, how much thinner. Only amounts from the script or the research.",
  propsSchema: props2,
  defaultProps: {
    ...sizeComparison.defaultProps,
    items: sizeComparison.defaultProps.items.map((item, i) => ({
      ...item,
      visual: i === 2 ? "example" : null,
    })),
  },
});
