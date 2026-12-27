import { z } from "zod";
import {
  inLines,
  largest,
  sized,
  useRoom,
  withClearText,
  wrapped,
} from "../clear.js";
import { fade, useBrand } from "../brand.js";
import { Shot } from "../finish.js";
import { useLook } from "../look.js";
import { defineScene } from "../scene.js";
import { back, ease, inOut, lerp, shake, useCues, useT } from "../time.js";
import { Heavy, Inset, visual, wrapSize } from "./parts.js";
import { inTurn, text } from "./text.js";
import {
  AREA,
  cue,
  fitSize,
  Label,
  label,
  source,
  SourceNote,
  Stamp,
  stamp,
} from "./type.js";

const props = z.strictObject({
  items: z
    .array(
      z.strictObject({
        name: text(20).describe(
          "short: a name longer than 12 is written small",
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
  source,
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
const FULL = 950;
const SPACE = 44;
/** The widest bar, and the widest column one stands in. */
const BAR = 300;
const COLUMN = 400;
/** The part of its column a line may take, so that two of them do not touch. */
const WORDS = 0.9;

/** The narrowest column of a circle, as a part of an even share of the frame. */
const LEAST = 0.85;

/** How large the largest circle can be, so that each one's words keep a column to be read in. */
function largestCircle(
  parts: readonly number[],
  least: number,
  WIDEST: number,
): number {
  let size = WIDEST * 0.62;
  const total = () =>
    parts.reduce((n, p) => n + Math.max(least, p * size), 0) +
    SPACE * (parts.length - 1);
  while (total() > WIDEST) size -= 2;
  return size;
}

/** Amounts drawn to scale; the camera pulls back when a bigger one comes in. */
function SizeComparison({
  items,
  style,
  source: from,
  label: tag,
  stamp: mark,
  kept = false,
}: Values & {
  /** V12-44: every name and amount has its own column, inside the frame's margins. */
  kept?: boolean;
}) {
  const t = useT();
  const look = useLook();
  const at = useCues(
    items.map((i) => i.on),
    (i) => i * 0.9,
  );
  // The first one stands there as the scene opens.
  at[0] = 0;
  const round = style === "circles";
  // Names stand under the drawing, beside the buttons: all of it moves in.
  const room = useRoom(1.05);
  const free = room.sides(BASE, AREA.bottom, AREA.side, 1080 - AREA.side);
  const WIDEST = room.clear ? free.right - free.left : FULL;
  const centre = room.clear ? (free.left + free.right) / 2 : 540;
  const size = items.map((i) => (round ? Math.sqrt(i.amount) : i.amount));
  const biggest = Math.max(...size);
  const slot = (WIDEST - SPACE * (items.length - 1)) / items.length;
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
  // An amount on two lines stands above the tallest one.
  const twoLines =
    room.clear && !round && items.some((i) => i.value.includes(" "));
  const tallest = TALLEST - (tag ? 110 : 0) - (twoLines ? 90 : 0);
  const least = slot * LEAST;
  const circle = kept
    ? largestCircle(
        size.map((s) => s / biggest),
        least,
        WIDEST,
      )
    : WIDEST * 0.62;
  const tall = round ? Math.min(tallest, circle) : tallest;
  const px = (s: number) => Math.max(8, (s / full) * tall);
  const widths = size.map((s, i) => {
    if (!round) return Math.min(slot, kept ? COLUMN : BAR);
    if (!kept) return Math.max(slot * 0.72, px(s));
    // One that is not there yet takes no more than its words need.
    const there = i === 0 ? 1 : inOut(t, at[i]! - 0.12, 0.6);
    return lerp(least, Math.max(least, px(s)), there);
  });
  const total = widths.reduce((n, w) => n + w, 0) + SPACE * (items.length - 1);
  const fit = Math.min(1, WIDEST / total);
  const lefts = widths.map(
    (_, i) =>
      centre -
      (total * fit) / 2 +
      widths.slice(0, i).reduce((n, w) => n + (w + SPACE) * fit, 0),
  );
  // How wide each one's words may be: up to halfway to its neighbours, and the margins.
  const middles = widths.map((w, i) => lefts[i]! + (w * fit) / 2);
  const wordsOf = (i: number) => {
    if (!kept) return Math.max(slot, widths[i]! * fit);
    const middle = middles[i]!;
    const left = i === 0 ? free.left : (middles[i - 1]! + middle) / 2;
    const right =
      i === items.length - 1 ? free.right : (middle + middles[i + 1]!) / 2;
    return 2 * Math.min(middle - left, right - middle) * WORDS;
  };
  return (
    <Shot
      over={
        <>
          <Label value={tag} x={540} y={AREA.top + 40} />
          <Stamp value={mark} y={760} />
          <SourceNote visuals={items.map((i) => i.visual)} note={from} />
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
        const middle = middles[i]!;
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
        const d = round ? h : Math.min(w, BAR) * 0.78;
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
              {kept ? (
                <Name width={wordsOf(i)}>{item.name}</Name>
              ) : (
                <Heavy width={wordsOf(i)} max={54}>
                  {item.name}
                </Heavy>
              )}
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
                  {room.clear ? (
                    <Amount
                      width={wordsOf(i)}
                      max={top ? 132 : 88}
                      colour={top ? look.accent : look.ink}
                    >
                      {item.value}
                    </Amount>
                  ) : (
                    <Heavy
                      width={wordsOf(i)}
                      max={top ? 132 : 88}
                      colour={top ? look.accent : look.ink}
                    >
                      {item.value}
                    </Heavy>
                  )}
                </div>
              </>
            )}
          </div>
        );
      })}
    </Shot>
  );
}

/** An amount goes on two lines before it gets small. */
function Amount({
  children,
  width,
  max,
  colour,
}: {
  children: string;
  width: number;
  max: number;
  colour: string;
}) {
  const b = useBrand();
  const { lines, size } = largest(children, width, 210, max, {
    ...{ tracking: -0.04, leading: 0.98 },
  });
  return (
    <div
      style={{
        textAlign: "center",
        fontFamily: b.font,
        fontWeight: 850,
        fontSize: size,
        letterSpacing: "-0.04em",
        lineHeight: 0.98,
        whiteSpace: "nowrap",
        color: colour,
      }}
    >
      {inLines(lines)}
    </div>
  );
}

/** The smallest name that stays on one line. */
const ONE_LINE = 36;

/** The smallest name that can be read: a word still too long for its column is broken. */
const READABLE = 24;

/** A long name goes on two lines before it gets small. */
function Name({ children, width }: { children: string; width: number }) {
  const b = useBrand();
  const { clear } = useRoom();
  const line = clear
    ? sized([children], width, 54, { tracking: -0.04 })
    : fitSize([children], width, 54);
  const whole = line >= ONE_LINE;
  const word = clear
    ? wrapped(children, width, 82, 40, { tracking: -0.04, leading: 1.02 })
    : fitSize(children.split(/\s+/), width, 40);
  return (
    <div
      style={{
        width,
        textAlign: "center",
        fontFamily: b.font,
        fontWeight: 850,
        fontSize: whole
          ? line
          : Math.max(
              READABLE,
              Math.min(word, wrapSize(children, width, 82, 40)),
            ),
        overflowWrap: "anywhere",
        whiteSpace: whole ? "nowrap" : "normal",
        textWrap: "balance",
        letterSpacing: "-0.04em",
        lineHeight: 1.02,
      }}
    >
      {children}
    </div>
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

/** V12-44: no name or amount is cut at an edge or runs into the next one. */
export const sizeComparison3 = defineScene({
  ...sizeComparison2,
  version: 3,
  component: (values: z.infer<typeof props2>) => (
    <SizeComparison {...values} kept />
  ),
});

/** V12-98: its words stay clear of what the platforms cut off or cover. */
export const sizeComparison4 = withClearText(sizeComparison3);
