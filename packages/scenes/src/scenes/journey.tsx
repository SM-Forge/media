import { AbsoluteFill } from "remotion";
import { z } from "zod";
import { inLines, largest, useRoom, withClearText } from "../clear.js";
import { fade, useBrand } from "../brand.js";
import { Shot } from "../finish.js";
import type { GlyphName } from "../glyphs.js";
import { useLook } from "../look.js";
import { defineScene } from "../scene.js";
import { back, ease, inOut, lerp, useCue, useDuration, useT } from "../time.js";
import { Disc, Glyph, glyph, Heavy, visual } from "./parts.js";
import { text } from "./text.js";
import {
  cue,
  fitSize,
  Label,
  label,
  Slam,
  SourceNote,
  Stamp,
  stamp,
  useTypeShadow,
} from "./type.js";

const place = z.strictObject({
  name: text(18),
  icon: glyph.nullable(),
  visual: visual.nullable().describe("an image or a logo"),
});
const props = z.strictObject({
  from: place,
  to: place,
  traveller: glyph.describe("what goes from one to the other"),
  leaves: cue,
  arrives: cue,
  distance: z
    .strictObject({ text: text(20), on: cue })
    .nullable()
    .describe("how far or how long, large, on the way"),
  label,
  stamp,
});

type Point = readonly [number, number];
const A: Point = [250, 1130];
const B: Point = [830, 560];
/** V12-98: nearer the middle, so that each name has room around its place. */
const INWARDS = 60;
const C1: Point = [330, 640];
const C2: Point = [620, 420];

/** V12-36: with real pictures the two places are larger, and the first a little higher. */
const LARGE = 330;
const A_LARGE: Point = [255, 1070];
/** How far along the way the edge of a large picture is, at each end. */
const EDGE = [0.13, 0.81] as const;

const along = (p: number, a: Point, b: Point): Point => {
  const q = 1 - p;
  return [0, 1].map(
    (k) =>
      q ** 3 * a[k]! +
      3 * q * q * p * C1[k]! +
      3 * q * p * p * C2[k]! +
      p ** 3 * b[k]!,
  ) as unknown as Point;
};
/** Which way a shape points as it is drawn, in degrees; the others stay upright. */
const HEADING: Partial<Record<GlyphName, number>> = { plane: -45, rocket: -90 };

const pathOf = (a: Point, b: Point) =>
  `M${a.join(" ")} C${C1.join(" ")} ${C2.join(" ")} ${b.join(" ")}`;

/** A place's name, on two lines before it gets small. */
function PlaceName({ children, width }: { children: string; width: number }) {
  const b = useBrand();
  const { lines, size } = largest(children, width, 124, 66, {
    ...{ tracking: -0.04, leading: 1.02 },
  });
  return (
    <div
      style={{
        textAlign: "center",
        fontFamily: b.font,
        fontWeight: 850,
        fontSize: size,
        letterSpacing: "-0.04em",
        lineHeight: 1.02,
        whiteSpace: "nowrap",
      }}
    >
      {inLines(lines)}
    </div>
  );
}

/** Something travels from A to B. */
function Journey({
  from,
  to,
  traveller,
  leaves,
  arrives,
  distance,
  label: tag,
  stamp: mark,
  large = false,
}: z.infer<typeof props> & {
  /** Its real pictures are large (V12-36). */
  large?: boolean;
}) {
  const t = useT();
  const look = useLook();
  const shadow = useTypeShadow();
  const duration = useDuration();
  const start = useCue(leaves, 0.3);
  const end = Math.max(
    start + 0.5,
    useCue(arrives, Math.max(start + 0.9, duration * 0.62)),
  );
  const farAt = useCue(distance?.on, (start + end) / 2);
  const p = inOut(t, start, end - start);
  const room = useRoom(1.05);
  const own = large && from.visual ? A_LARGE : A;
  const a: Point = room.clear ? [own[0] + INWARDS, own[1]] : own;
  const b: Point = room.clear ? [B[0] - INWARDS, B[1]] : B;
  const path = pathOf(a, b);
  // It goes from the edge of a large picture to the edge of the next: never over them.
  const way = lerp(
    large && from.visual ? EDGE[0] : 0,
    large && to.visual ? EDGE[1] : 1,
    p,
  );
  const [x, y] = along(way, a, b);
  const [ax, ay] = along(Math.max(0, way - 0.01), a, b);
  const [bx, by] = along(Math.min(1, way + 0.01), a, b);
  const turn = (Math.atan2(by - ay, bx - ax) * 180) / Math.PI;
  const heading = HEADING[traveller];
  // Beside the first place, as large as the words get there on one line or two.
  const farSides = room.clear
    ? room.sides(1000, 1200, a[0] + (large && from.visual ? 180 : 130), 1020)
    : { left: 460, right: 1020 };
  const far =
    room.clear && distance
      ? largest(
          distance.text,
          (farSides.right - farSides.left) / (1 + 0.01 * duration),
          280,
          150,
          { tracking: -0.05 },
        )
      : null;
  const there = t >= end - 0.05;
  const land = look.sober ? 0 : 1 - ease(t, end - 0.05, 0.5);
  // The camera leans towards what travels.
  const lean = look.sober ? 0.02 : 0.05;
  return (
    <Shot
      over={
        <>
          <Label value={tag} x={540} y={1330} />
          <Stamp value={mark} y={900} />
          <SourceNote visuals={[from.visual, to.visual]} solid={large} />
        </>
      }
    >
      <AbsoluteFill
        style={{
          transform: `translate(${(540 - x) * lean * 2}px, ${(850 - y) * lean * 2}px)`,
        }}
      >
        <svg width={1080} height={1920} style={{ position: "absolute" }}>
          <path
            d={path}
            fill="none"
            stroke={fade(look.ink, 34)}
            strokeWidth={9}
            strokeLinecap="round"
            strokeDasharray="2 30"
          />
          <path
            d={path}
            fill="none"
            stroke={look.accent}
            strokeWidth={13}
            strokeLinecap="round"
            pathLength={1}
            strokeDasharray={`${way} 2`}
            opacity={p > 0.004 ? 1 : 0}
            style={{ filter: `drop-shadow(0 0 18px ${fade(look.accent, 60)})` }}
          />
        </svg>
        {(
          [
            [from, a, true, 1],
            [
              to,
              b,
              there,
              there ? 1 + 0.2 * land : 0.9 + 0.02 * Math.sin(t * 4),
            ],
          ] as const
        ).map(([value, at, lit, scale], i) => {
          const size = large && value.visual ? LARGE : 230;
          return (
            <div
              key={i}
              style={{
                position: "absolute",
                left: at[0],
                top: at[1],
                transform: `translate(-50%, ${-size / 2}px) scale(${scale})`,
                transformOrigin: `50% ${size / 2}px`,
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: 22,
                opacity: lit ? 1 : 0.72,
              }}
            >
              <Disc
                visual={value.visual}
                icon={value.icon}
                size={size}
                lit={i === 1 && there}
              />
              <div style={{ textShadow: shadow }}>
                {room.clear ? (
                  <PlaceName
                    width={
                      // What leans towards the traveller moves it a little.
                      room.width(
                        420,
                        at[1] + size / 2,
                        at[1] + size / 2 + 150,
                        at[0] + (i === 0 ? -1 : 1) * 460 * lean,
                      )
                    }
                  >
                    {value.name}
                  </PlaceName>
                ) : (
                  <Heavy width={390} max={66}>
                    {value.name}
                  </Heavy>
                )}
              </div>
            </div>
          );
        })}
        {!look.sober && there && (
          <div
            style={{
              position: "absolute",
              left: b[0],
              top: b[1],
              width: lerp(230, 760, 1 - land),
              aspectRatio: 1,
              transform: "translate(-50%, -50%)",
              borderRadius: "50%",
              border: `10px solid ${look.accent}`,
              opacity: land,
            }}
          />
        )}
        <div
          style={{
            position: "absolute",
            left: x,
            top: y,
            transform: `translate(-50%, -50%) scale(${there ? 1 - ease(t, end, 0.25) : back(t, 0, 0.4)})`,
          }}
        >
          <div
            style={{
              width: 128,
              height: 128,
              borderRadius: "50%",
              display: "grid",
              placeItems: "center",
              background: look.accent,
              boxShadow: `0 18px 40px ${fade("black", 44)}, 0 0 0 10px ${fade(look.accent, 26)}`,
            }}
          >
            <Glyph
              name={traveller}
              size={74}
              colour={look.onAccent}
              style={
                heading === undefined
                  ? {}
                  : { transform: `rotate(${turn - heading}deg)` }
              }
            />
          </div>
        </div>
      </AbsoluteFill>
      {distance && (
        <div
          style={{
            position: "absolute",
            left: farSides.left,
            width: farSides.right - farSides.left,
            top: 1000 - (far && far.lines.length > 1 ? 60 : 0),
          }}
        >
          <Slam
            at={farAt}
            size={far ? far.size : fitSize([distance.text], 540, 150)}
            style={{ color: look.accent, textShadow: shadow }}
          >
            {far ? inLines(far.lines) : distance.text}
          </Slam>
        </div>
      )}
    </Shot>
  );
}

export const journey = defineScene({
  key: "journey",
  version: 1,
  minMs: 1800,
  maxMs: 7000,
  moves: true,
  description:
    "Something travels from A to B: a message, a ship, money, an idea. It leaves and arrives on words. For places on Earth where the countries matter, use the map.",
  propsSchema: props,
  component: Journey,
  shows: (p) => [p.from.name, p.to.name, ...(p.distance ? [p.distance] : [])],
  defaultProps: {
    from: { name: "The probe", icon: "rocket", visual: null },
    to: { name: "Earth", icon: "house", visual: null },
    traveller: "envelope",
    leaves: null,
    arrives: null,
    distance: { text: "22 hours", on: null },
    label: null,
    stamp: null,
  },
});

/** V12-36: the real pictures of the two places are large. */
export const journey2 = defineScene({
  ...journey,
  version: 2,
  insets: true,
  description:
    "Something travels from A to B: a message, a ship, money, an idea. It leaves and arrives on words. Its two ends are real pictures when there are any: the place, the machine, the person. For places on Earth where the countries matter, use the map.",
  component: (p) => <Journey {...p} large />,
});

/** V12-98: its words stay clear of what the platforms cut off or cover. */
export const journey3 = withClearText(journey2);
