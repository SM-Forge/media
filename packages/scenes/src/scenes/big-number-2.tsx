import { AbsoluteFill } from "remotion";
import { z } from "zod";
import { sized, stacked, useRoom, withClearText } from "../clear.js";
import { fade, useBrand } from "../brand.js";
import { Ground, Shot } from "../finish.js";
import { useLook } from "../look.js";
import { defineScene } from "../scene.js";
import {
  ease,
  inOut,
  lerp,
  shake,
  useCue,
  useDuration,
  useT,
} from "../time.js";
import { Backdrop, withClearBackdrop } from "./picture.js";
import { text } from "./text.js";
import {
  AREA,
  cue,
  fitSize,
  Label,
  label,
  Slam,
  source,
  SourceNote,
  Stamp,
  stamp,
  useTypeShadow,
} from "./type.js";

const props = z.strictObject({
  value: text(10).describe(
    "the number as the script gives it, short: 30, 1919, 2.3",
  ),
  unit: text(18)
    .nullable()
    .describe("what it counts, large under it: billion, people, miles an hour"),
  line: text(36).nullable().describe("a few words above it"),
  style: z
    .enum(["slam", "count", "dial"])
    .describe(
      "slam: it hits on the word; count: it climbs and stops on the word; dial: a ring fills up to `share`",
    ),
  share: z
    .number()
    .min(0)
    .max(1)
    .nullable()
    .describe("dial: how full the ring ends, 0.66 for two thirds"),
  on: cue,
  backdrop: z.string().min(1).nullable().describe("an image behind it"),
  source,
  label,
  stamp,
});

/** The number on its way up, written like the final one. */
export function countTo(value: string, p: number): string {
  if (p >= 1) return value;
  const m = /\d[\d,.\s]*/.exec(value);
  if (!m) return value;
  const raw = m[0].trimEnd();
  const decimals = /\.(\d{1,2})$/.exec(raw)?.[1]?.length ?? 0;
  const to = Number(raw.replace(/[,\s]/g, ""));
  if (!Number.isFinite(to)) return value;
  const now = (to * Math.max(0, p)).toLocaleString("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
    useGrouping: /[,\s]\d{3}/.test(raw),
  });
  return value.slice(0, m.index) + now + value.slice(m.index + raw.length);
}

/** The camera's push over the scene, and what the number grows by each second. */
const ZOOM = 1.07;
const GROWTH = 0.01;
/** How much larger the number is at the end of a scene; the camera goes a little past it. */
const grownBy = (seconds: number) =>
  lerp(1, ZOOM, 1.2) * (1 + GROWTH * (seconds + 0.3));

function BigNumber2({
  value,
  unit,
  line,
  style,
  share,
  on,
  backdrop,
  source: from,
  label: tag,
  stamp: mark,
  kept = false,
}: z.infer<typeof props> & {
  /** V12-44: the widest line keeps the frame's margins, however long it grows. */
  kept?: boolean;
}) {
  const t = useT();
  const b = useBrand();
  const look = useLook();
  const shadow = useTypeShadow();
  const at = useCue(on, 0.7);
  const dial = style === "dial";
  const climbs = style !== "slam" && at > 0.25;
  const grown = grownBy(useDuration());
  /** The width a line may start with, to end inside the margins. */
  const room = (width: number) =>
    kept ? Math.min(width, (1080 - 2 * AREA.side) / grown) : width;
  // While it climbs, every figure is as wide as a 0, also a 1.
  const drawn = kept && climbs ? value.replaceAll(/\d/g, "0") : value;
  const words = useRoom(ZOOM);
  // The number and its words, as large as they get together; a dial holds its own.
  const rows = [
    ...(line
      ? [{ text: line, max: 70, width: 900, leading: 1.5, tracking: -0.03 }]
      : []),
    { text: drawn, max: 480, width: 1000, leading: 0.94, tracking: -0.05 },
    ...(unit
      ? [{ text: unit, max: 190, width: 960, leading: 1.05, tracking: -0.05 }]
      : []),
  ];
  const stack =
    words.clear && !dial
      ? stacked(
          words,
          rows,
          { top: AREA.top, bottom: 1355, gap: 0 },
          grown / lerp(1, ZOOM, 1.2),
        )
      : null;
  const lineSize = !line
    ? 0
    : stack
      ? stack.sizes[0]!
      : words.clear
        ? sized([line], 480, 48, { tracking: -0.03 })
        : fitSize([line], dial ? 480 : room(900), dial ? 48 : 70);
  const size =
    stack?.sizes[line ? 1 : 0] ??
    fitSize([drawn], dial ? 520 : room(1000), dial ? 330 : 480);
  const unitSize = unit
    ? stack
      ? stack.sizes.at(-1)!
      : fitSize([unit], dial ? 480 : room(960), dial ? 96 : 190)
    : 0;
  const p = climbs ? inOut(t, 0.05, at) : 1;
  const hit = look.sober ? 0 : 1 - ease(t, at, 0.4);
  const number = (
    <div style={{ position: "relative" }}>
      {!look.sober && t > at && (
        <div
          style={{
            position: "absolute",
            left: "50%",
            top: "50%",
            width: lerp(300, 1500, ease(t, at, 0.6)),
            aspectRatio: 1,
            transform: "translate(-50%, -50%)",
            borderRadius: "50%",
            border: `10px solid ${fade(look.accent, 60)}`,
            opacity: 1 - ease(t, at, 0.6),
          }}
        />
      )}
      {climbs ? (
        <div
          style={{
            textAlign: "center",
            fontFamily: b.font,
            fontWeight: 900,
            fontSize: size,
            letterSpacing: "-0.05em",
            lineHeight: 0.94,
            fontVariantNumeric: "tabular-nums",
            whiteSpace: "nowrap",
            color: t >= at ? look.accent : look.ink,
            textShadow: shadow,
            transform: `${look.sober ? "" : shake(t, at, 15)} scale(${(t >= at ? 1 + 0.12 * hit : lerp(0.86, 1, p)) + Math.max(0, t - at) * GROWTH})`,
          }}
        >
          {countTo(value, p)}
        </div>
      ) : (
        <Slam
          at={at}
          size={size}
          style={{ color: look.accent, textShadow: shadow }}
        >
          {value}
        </Slam>
      )}
    </div>
  );
  const unitLine = unit && (
    <Slam
      at={climbs ? 0.15 : at + 0.14}
      size={unitSize}
      style={{ textShadow: shadow, lineHeight: 1.05 }}
    >
      {unit}
    </Slam>
  );
  const full = (share ?? 1) * (climbs ? p : ease(t, at, 0.8));
  const TICKS = 48;
  return (
    <Shot
      ground={backdrop ? <Backdrop visual={backdrop} /> : <Ground />}
      zoom={ZOOM}
      over={
        <>
          <Label value={tag} x={540} y={1300} fallback={1.1} />
          <Stamp value={mark} y={1262} />
          <SourceNote visuals={[backdrop]} note={from} />
        </>
      }
    >
      {!backdrop && (
        <AbsoluteFill
          style={{
            background: `radial-gradient(560px 420px at 50% 42%, ${fade(look.accent, look.side === "dark" ? 26 : 16)}, transparent)`,
            opacity: 0.6 + 0.4 * ease(t, at, 0.3),
          }}
        />
      )}
      {dial && (
        <svg
          width={1080}
          height={1000}
          viewBox="0 0 1080 1000"
          style={{ position: "absolute", top: 320 }}
        >
          <circle
            cx={540}
            cy={500}
            r={390}
            fill="none"
            stroke={fade(look.ink, 14)}
            strokeWidth={26}
          />
          <circle
            cx={540}
            cy={500}
            r={390}
            fill="none"
            stroke={look.accent}
            strokeWidth={26}
            strokeLinecap="round"
            pathLength={1}
            strokeDasharray={`${full} 1`}
            opacity={full > 0.004 ? 1 : 0}
            transform="rotate(-90 540 500)"
          />
          {Array.from({ length: TICKS }, (_, k) => (
            <rect
              key={k}
              x={536}
              y={148}
              width={8}
              height={k % 4 ? 16 : 30}
              rx={3}
              fill={k < full * TICKS ? look.accent : fade(look.ink, 24)}
              transform={`rotate(${(k * 360) / TICKS} 540 500)`}
            />
          ))}
        </svg>
      )}
      <AbsoluteFill
        style={{
          height: 1040,
          top: 330 + (stack?.shift ?? 0),
          justifyContent: "center",
          alignItems: "center",
        }}
      >
        <div style={{ width: "100%" }}>
          {line && (
            <div
              style={{
                textAlign: "center",
                fontFamily: b.font,
                fontWeight: 800,
                fontSize: lineSize,
                letterSpacing: "-0.03em",
                color: look.ink,
                textShadow: shadow,
                marginBottom: 22,
                opacity: ease(t, 0.08, 0.25),
                transform: `translateY(${(1 - ease(t, 0.08, 0.3)) * 40}px)`,
              }}
            >
              {line}
            </div>
          )}
          {number}
          {unitLine}
        </div>
      </AbsoluteFill>
    </Shot>
  );
}

export const bigNumber2 = defineScene({
  key: "big-number",
  version: 2,
  minMs: 1000,
  maxMs: 6000,
  description:
    "One number, huge: it slams in, climbs to its value or fills a dial, on the word that says it. A real photo can stand behind it. The number is in the script.",
  propsSchema: props,
  component: BigNumber2,
  shows: (p) => [[p.line, p.value, p.unit].filter(Boolean).join(" ")],
  defaultProps: {
    value: "73",
    unit: "percent",
    line: "Every single day",
    style: "dial",
    share: 0.73,
    on: null,
    backdrop: null,
    source: "example figure",
    label: null,
    stamp: null,
  },
});

/** V12-36: the picture behind it can be recognised. */
export const bigNumber3 = withClearBackdrop(bigNumber2);

/** V12-44: a wide number stays off the edges while it grows. */
export const bigNumber4 = defineScene({
  ...withClearBackdrop({
    ...bigNumber2,
    component: (values: z.infer<typeof props>) => (
      <BigNumber2 {...values} kept />
    ),
  }),
  version: 4,
});

/** V12-98: its words stay clear of what the platforms cut off or cover. */
export const bigNumber5 = withClearText(bigNumber4);
