import { z } from "zod";
import { sized, lineEm, useRoom, withClearText } from "../clear.js";
import { fade } from "../brand.js";
import { COUNTRIES, OTHER_LAND, WORLD_WIDTH } from "../countries.js";
import { Shot } from "../finish.js";
import { useLook } from "../look.js";
import { defineScene } from "../scene.js";
import { back, clamp, ease, inOut, lerp, useCues, useT } from "../time.js";
import { Heavy } from "./parts.js";
import { text } from "./text.js";
import { AREA, cue, Label, label, Stamp, stamp } from "./type.js";

const props = z.strictObject({
  places: z
    .array(
      z.strictObject({
        country: z
          .string()
          .regex(/^[A-Z]{2}$/)
          .refine((code) => code in COUNTRIES, "no such country on the map")
          .describe("ISO 3166-1 alpha-2: SE, BR, US"),
        name: text(20)
          .nullable()
          .describe("what to write there; left out: the country's name"),
        on: cue,
      }),
    )
    .min(1)
    .max(5),
  route: z
    .boolean()
    .describe("true: a line goes from each place to the next, in this order"),
  label,
  stamp,
});

/** Where the camera looks: a centre and how many px a unit of the map takes. */
interface View {
  x: number;
  y: number;
  k: number;
}
const CENTRE = { x: 540, y: 850 };
const WHOLE = 1080 / WORLD_WIDTH;

/** The view that holds all of these countries, with air around them. */
function viewOf(codes: readonly string[]): View {
  const boxes = codes.map((c) => COUNTRIES[c]!.box);
  const left = Math.min(...boxes.map((b) => b[0]));
  const top = Math.min(...boxes.map((b) => b[1]));
  const right = Math.max(...boxes.map((b) => b[0] + b[2]));
  const bottom = Math.max(...boxes.map((b) => b[1] + b[3]));
  return {
    x: (left + right) / 2,
    y: (top + bottom) / 2,
    // A tiny country keeps its neighbours around it.
    k: clamp(
      Math.min(700 / (right - left), 640 / (bottom - top)),
      WHOLE * 0.94,
      0.42,
    ),
  };
}

const between = (a: View, b: View, p: number): View => ({
  x: lerp(a.x, b.x, p),
  y: lerp(a.y, b.y, p),
  // Evenly in what the eye sees: a zoom is a ratio.
  k: a.k * (b.k / a.k) ** p,
});

/** The world, then the countries the voice names. */
function WorldMap({
  places,
  route,
  label: tag,
  stamp: mark,
}: z.infer<typeof props>) {
  const t = useT();
  const look = useLook();
  const at = useCues(
    places.map((p) => p.on),
    (i) => 0.35 + i * 0.9,
  );
  const codes = places.map((p) => p.country);
  const room = useRoom();
  const first = viewOf(codes.slice(0, 1));
  let view: View = {
    x: lerp(first.x, WORLD_WIDTH / 2, 0.35),
    y: lerp(first.y, 5600, 0.35),
    k: WHOLE * 1.7,
  };
  places.forEach((_, i) => {
    const target = viewOf(codes.slice(0, i + 1));
    view = between(
      view,
      target,
      inOut(t, Math.max(0, at[i]! - 0.45), look.sober ? 1.2 : 0.8),
    );
  });
  const k = view.k * (1 + 0.012 * t);
  const px = ([x, y]: readonly [number, number]) =>
    [CENTRE.x + (x - view.x) * k, CENTRE.y + (y - view.y) * k] as const;
  const sea = `color-mix(in srgb, ${look.ground} 90%, ${look.ink})`;
  const land = `color-mix(in srgb, ${look.ground} 72%, ${look.ink})`;
  return (
    <Shot
      zoom={1}
      over={
        <>
          <Label value={tag} x={540} y={AREA.top + 40} />
          <Stamp value={mark} y={1180} />
        </>
      }
    >
      <svg width={1080} height={1920} style={{ position: "absolute" }}>
        <rect width={1080} height={1920} fill={fade(sea, 55)} />
        <g
          transform={`translate(${CENTRE.x} ${CENTRE.y}) scale(${k}) translate(${-view.x} ${-view.y})`}
          strokeLinejoin="round"
        >
          {Array.from({ length: 25 }, (_, i) => (
            <path
              key={i}
              d={`M${(i * WORLD_WIDTH) / 24} 0V14500M0 ${i * 625}H${WORLD_WIDTH}`}
              stroke={fade(look.ink, 9)}
              strokeWidth={2.5}
              vectorEffect="non-scaling-stroke"
            />
          ))}
          <g
            fill={land}
            stroke={look.ground}
            strokeWidth={2.5}
            style={{ filter: undefined }}
          >
            <path d={OTHER_LAND} vectorEffect="non-scaling-stroke" />
            {Object.entries(COUNTRIES).map(([code, c]) => (
              <path key={code} d={c.d} vectorEffect="non-scaling-stroke" />
            ))}
          </g>
          {codes.map((code, i) => (
            <path
              key={code}
              d={COUNTRIES[code]!.d}
              fill={look.accent}
              stroke={look.ground}
              strokeWidth={4}
              vectorEffect="non-scaling-stroke"
              opacity={ease(t, at[i]!, 0.3)}
              style={{
                filter: `drop-shadow(0 ${10 / k}px ${14 / k}px ${fade("black", 45)})`,
              }}
            />
          ))}
        </g>
        {route &&
          places.slice(1).map((_, i) => {
            const [ax, ay] = px(COUNTRIES[codes[i]!]!.at);
            const [bx, by] = px(COUNTRIES[codes[i + 1]!]!.at);
            const lift = Math.hypot(bx - ax, by - ay) * 0.28;
            const p = inOut(t, at[i + 1]! - 0.35, 0.7);
            return (
              <path
                key={i}
                d={`M${ax} ${ay}Q${(ax + bx) / 2} ${(ay + by) / 2 - lift} ${bx} ${by}`}
                fill="none"
                stroke={look.ink}
                strokeWidth={10}
                strokeLinecap="round"
                pathLength={1}
                strokeDasharray={`${p} 2`}
                opacity={p > 0.004 ? 1 : 0}
                style={{
                  filter: `drop-shadow(0 6px 10px ${fade("black", 45)})`,
                }}
              />
            );
          })}
      </svg>
      {places.map((p, i) => {
        if (t < at[i]!) return null;
        const [x, y] = px(COUNTRIES[p.country]!.at);
        const enter = look.sober ? ease(t, at[i]!, 0.5) : back(t, at[i]!, 0.34);
        const name = p.name ?? COUNTRIES[p.country]!.name.slice(0, 22);
        const low = clamp(y, AREA.top + 130, AREA.bottom);
        // Its words are clear wherever the country is, and point at it.
        const type = { tracking: -0.04 };
        const half =
          (lineEm(name, type) * sized([name], 480, 74, type)) / 2 + 8;
        const free = room.sides(low - 160, low - 40, 0, 1080);
        const [from, to] = room.clear
          ? [free.left + half, free.right - half]
          : [220, 860];
        return (
          <div
            key={i}
            style={{
              position: "absolute",
              left: clamp(x, from, to),
              top: low,
              opacity: Math.min(1, enter * 2),
              transform: `translate(-50%, -100%) translateY(-30px) scale(${lerp(0.5, 1, enter)})`,
              transformOrigin: "50% 100%",
            }}
          >
            <div
              style={{
                background: look.card,
                padding: "14px 30px",
                borderRadius: 22,
                boxShadow: `0 20px 44px ${fade("black", 44)}`,
              }}
            >
              <Heavy width={480} max={74} colour={look.onCard}>
                {name}
              </Heavy>
            </div>
            <div
              style={{
                width: 0,
                margin: "-2px auto 0",
                // Its tip goes on pointing at the country.
                ...(room.clear && {
                  transform: `translateX(${clamp(x - clamp(x, from, to), 20 - half, half - 20)}px)`,
                }),
                borderLeft: "18px solid transparent",
                borderRight: "18px solid transparent",
                borderTop: `22px solid ${look.card}`,
              }}
            />
          </div>
        );
      })}
    </Shot>
  );
}

export const map = defineScene({
  key: "map",
  version: 1,
  minMs: 1800,
  maxMs: 8000,
  moves: true,
  description:
    "The world map: the camera flies to one to five countries, each lit on its word, and a line can go from each to the next. For where it happened, who does it, or how far it went.",
  itself: true,
  propsSchema: props,
  component: WorldMap,
  shows: (p) => p.places.map((x) => x.name ?? COUNTRIES[x.country]?.name ?? ""),
  defaultProps: {
    places: [
      { country: "BR", name: null, on: null },
      { country: "SE", name: null, on: null },
    ],
    route: true,
    label: null,
    stamp: null,
  },
});

/** V12-98: its words stay clear of what the platforms cut off or cover. */
export const map2 = withClearText(map);
