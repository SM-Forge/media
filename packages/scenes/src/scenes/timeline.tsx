import { z } from "zod";
import { useRoom, withClearText, wrapped } from "../clear.js";
import { fade } from "../brand.js";
import { Shot } from "../finish.js";
import { useLook } from "../look.js";
import { defineScene } from "../scene.js";
import { back, ease, inOut, lerp, useCues, useT } from "../time.js";
import { useVisual } from "../visuals.js";
import { MovingPicture, Print } from "./picture.js";
import { Heavy, visual, wrapSize } from "./parts.js";
import { inTurn, text } from "./text.js";
import { cue, SourceNote } from "./type.js";
import { useBrand } from "../brand.js";

const point = z.strictObject({
  when: text(12).describe("a year, a date or a delay: 1919, 3 years later"),
  what: text(44),
  visual: visual.nullable().describe("an image"),
  on: cue,
});
const props = z.strictObject({
  points: z.array(point).min(2).max(5),
});

const RAIL = 150;
const LEFT = 250;
const WIDTH = 760;
/** Where the point being told stands. */
const CENTRE = 720;

function Moment({
  value,
  at,
  now,
  width,
}: {
  value: z.infer<typeof point>;
  at: number;
  /** 1 while it is the one being told, 0 before and after. */
  now: number;
  /** How wide its words can be. */
  width: number;
}) {
  const t = useT();
  const b = useBrand();
  const look = useLook();
  const found = useVisual(value.visual);
  const p = look.sober ? ease(t, at, 0.6) : back(t, at, 0.36);
  const said = t >= at;
  const height = 380;
  const { clear } = useRoom();
  // The moments to come are on the line already: only their date, faint.
  if (!said)
    return (
      <div
        style={{
          opacity: 0.26,
          transform: "scale(0.72)",
          transformOrigin: "0 60%",
        }}
      >
        <Heavy width={width} max={200}>
          {value.when}
        </Heavy>
      </div>
    );
  return (
    // One that was told goes up behind the platform's own signs: it steps back.
    <div style={{ opacity: lerp(clear ? 0.4 : 0.5, 1, now) }}>
      <div
        style={{
          transformOrigin: "0 60%",
          transform: `translateX(${(1 - p) * 60}px) scale(${lerp(0.72, 1, now)})`,
        }}
      >
        <Heavy width={width} max={200} colour={look.accent}>
          {value.when}
        </Heavy>
        <div
          style={{
            marginTop: 14,
            width,
            fontFamily: b.font,
            fontWeight: 750,
            fontSize: clear
              ? wrapped(value.what, width, 180, 88, {
                  ...{ leading: 1.1, tracking: -0.03 },
                })
              : wrapSize(value.what, width, 190, 88),
            lineHeight: 1.1,
            letterSpacing: "-0.03em",
            color: look.ink,
            opacity: ease(t, at + 0.12, 0.3),
          }}
        >
          {value.what}
        </div>
      </div>
      {found && (
        <Print
          x={10}
          y={400}
          width={620}
          height={height}
          rotate={-2}
          enter={look.sober ? ease(t, at + 0.1, 0.6) : back(t, at + 0.1, 0.4)}
        >
          <MovingPicture
            visual={found}
            width={588}
            height={height - 32}
            still={0.4}
          />
        </Print>
      )}
    </div>
  );
}

/** Moments on one line; the camera travels from each to the next on its word. */
function Timeline({ points }: z.infer<typeof props>) {
  const t = useT();
  const look = useLook();
  const at = useCues(
    points.map((p) => p.on),
    (i) => i * 1.1,
  );
  at[0] = 0;
  const step = points.some((p) => p.visual) ? 960 : 640;
  const go = points.map((_, i) =>
    i === 0 ? 1 : inOut(t, at[i]! - 0.3, look.sober ? 0.9 : 0.6),
  );
  const here = go.reduce((n, p) => n + p, 0) - 1;
  // The point being told stands above the buttons, as wide as the frame shows.
  const room = useRoom(1.02);
  const centre = room.clear ? Math.min(CENTRE, room.buttons - 280) : CENTRE;
  const free = room.sides(centre - 110, centre + 270, LEFT, LEFT + WIDTH);
  const y = centre - here * step;
  const length = (points.length - 1) * step;
  return (
    <Shot
      zoom={1.02}
      over={<SourceNote visuals={points.map((p) => p.visual)} />}
    >
      <div
        style={{
          position: "absolute",
          inset: 0,
          transform: `translateY(${y}px)`,
        }}
      >
        <div
          style={{
            position: "absolute",
            left: RAIL - 5,
            top: -1400,
            width: 10,
            height: length + 3000,
            background: `repeating-linear-gradient(${fade(look.ink, 30)} 0 26px, transparent 26px 44px)`,
            borderRadius: 5,
          }}
        />
        {Array.from({ length: Math.ceil((length + 2600) / 80) }, (_, i) => (
          <div
            key={i}
            style={{
              position: "absolute",
              left: RAIL - (i % 5 ? 34 : 60),
              top: -1300 + i * 80,
              width: i % 5 ? 22 : 48,
              height: 4,
              background: fade(look.ink, 22),
            }}
          />
        ))}
        <div
          style={{
            position: "absolute",
            left: RAIL - 7,
            top: -1400,
            width: 14,
            height: 1400 + here * step,
            background: look.accent,
            borderRadius: 7,
            boxShadow: `0 0 34px ${fade(look.accent, 60)}`,
          }}
        />
        {points.map((p, i) => {
          const told = t >= at[i]!;
          const r = 34;
          return (
            <div
              key={i}
              style={{ position: "absolute", left: 0, top: i * step }}
            >
              <div
                style={{
                  position: "absolute",
                  left: RAIL - r,
                  top: -r,
                  width: r * 2,
                  height: r * 2,
                  boxSizing: "border-box",
                  borderRadius: "50%",
                  background: told ? look.accent : look.ground,
                  border: `9px solid ${told ? look.accent : look.dim}`,
                  boxShadow: `0 0 0 10px ${look.ground}`,
                }}
              />
              {told && !look.sober && (
                <div
                  style={{
                    position: "absolute",
                    left: RAIL,
                    top: 0,
                    width: lerp(60, 420, ease(t, at[i]!, 0.7)),
                    aspectRatio: 1,
                    transform: "translate(-50%, -50%)",
                    borderRadius: "50%",
                    border: `8px solid ${look.accent}`,
                    opacity: 0.7 * (1 - ease(t, at[i]!, 0.7)),
                  }}
                />
              )}
              <div style={{ position: "absolute", left: LEFT, top: -110 }}>
                <Moment
                  width={free.right - free.left}
                  value={p}
                  at={at[i]!}
                  now={1 - Math.min(1, Math.abs(here - i))}
                />
              </div>
            </div>
          );
        })}
      </div>
    </Shot>
  );
}

export const timeline = defineScene({
  key: "timeline",
  version: 1,
  minMs: 2000,
  maxMs: 10_000,
  description:
    "Two to five moments on one line: the camera travels from each to the next as the voice gets there; a real photo can go with a moment. For a story that takes years, or hours.",
  propsSchema: props,
  component: Timeline,
  shows: (p) =>
    inTurn(p.points.map((x) => ({ text: `${x.when} ${x.what}`, on: x.on }))),
  defaultProps: {
    points: [
      { when: "1915", what: "The tank is built", visual: null, on: null },
      { when: "1919", what: "It bursts", visual: null, on: null },
      { when: "1925", what: "The verdict", visual: null, on: null },
    ],
  },
});

/** V12-98: its words stay clear of what the platforms cut off or cover. */
export const timeline2 = withClearText(timeline);
