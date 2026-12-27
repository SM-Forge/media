import { AbsoluteFill, Img } from "remotion";
import { z } from "zod";
import { lineEm, sized, useRoom, withClearText } from "../clear.js";
import { fade } from "../brand.js";
import { Grain, Vignette } from "../finish.js";
import { OtherSide, useLook } from "../look.js";
import { defineScene } from "../scene.js";
import {
  back,
  clamp,
  ease,
  inOut,
  lerp,
  useCues,
  useDuration,
  useT,
} from "../time.js";
import { useVisual } from "../visuals.js";
import { Placeholder, Scrim } from "./picture.js";
import { Heavy, Sheet, visual } from "./parts.js";
import { text } from "./text.js";
import { AREA, cue, SourceNote, widthInEm } from "./type.js";

const props = z.strictObject({
  visual: visual.describe("an image"),
  labels: z
    .array(
      z.strictObject({
        text: text(22),
        x: z.number().min(0).max(1),
        y: z.number().min(0).max(1),
        on: cue,
      }),
    )
    .min(1)
    .max(4)
    .describe(
      "what is where: `x` and `y` from 0 to 1 of the picture's sides, on the thing itself",
    ),
});

const SIZE = 58;
const HEIGHT = 104;
const NO_PICTURE = { width: 900, height: 1200 };
/** The dot on a named thing: its radius. */
const DOT = 20;
/** V12-44: a thing no longer than this on the frame is lost under its dot, on a phone. */
const SEEN = 5 * DOT;

/** How much the picture is enlarged: all the named things stay in the frame, whatever its shape. */
function enlarged(
  labels: readonly { x: number }[],
  { width, height }: { width: number; height: number },
): number {
  const xs = labels.map((l) => l.x);
  const spread = (Math.max(...xs) - Math.min(...xs)) * width;
  const cover = Math.max(1080 / width, 1920 / height);
  return Math.max(1080 / width, Math.min(cover, 800 / Math.max(spread, 1)));
}

/** Names on a picture: a line grows out of each thing to its label, on its word. */
function Labels({
  visual: id,
  labels,
  solid = false,
}: z.infer<typeof props> & { solid?: boolean }) {
  const t = useT();
  const look = useLook();
  const duration = useDuration();
  const found = useVisual(id);
  const at = useCues(
    labels.map((l) => l.on),
    (i) => 0.4 + i * 0.7,
  );
  const size = found ?? NO_PICTURE;
  const xs = labels.map((l) => l.x);
  const ys = labels.map((l) => l.y);
  const centre = {
    x: (Math.min(...xs) + Math.max(...xs)) / 2,
    y: (Math.min(...ys) + Math.max(...ys)) / 2,
  };
  const along = Math.min(1.1, t / Math.max(0.1, duration));
  const zoom = enlarged(labels, size) * (1 + 0.07 * along);
  const w = size.width * zoom;
  const h = size.height * zoom;
  const full = h >= 1920;
  const left = clamp(540 - centre.x * w, 1080 - w, 0);
  const top = full
    ? clamp(830 - centre.y * h, 1920 - h, 0)
    : clamp(830 - centre.y * h, AREA.top - 60, Math.max(AREA.top, 1500 - h));
  const spots = labels.map((l) => [left + l.x * w, top + l.y * h] as const);
  // Each label on the side of the frame its thing is on, none over another.
  const boxes = labels.map((l, i) => {
    const wide = Math.min(560, widthInEm(l.text) * SIZE + 72);
    const [x, y] = spots[i]!;
    const right = x > 540;
    return {
      wide,
      right,
      x: right ? 1080 - 50 - wide : 50,
      y: y + (y > 860 ? -230 : 170),
    };
  });
  // The paper of a label may stand at the edge, its words not.
  const room = useRoom();
  let below = AREA.top + 10;
  for (const box of [...boxes].sort((a, b) => a.y - b.y)) {
    box.y = Math.max(box.y, below);
    below = box.y + HEIGHT + 26;
  }
  let above = AREA.bottom - HEIGHT;
  for (const box of [...boxes].sort((a, b) => b.y - a.y)) {
    box.y = Math.min(box.y, above);
    above = box.y - HEIGHT - 26;
  }
  if (room.clear)
    for (const [i, box] of boxes.entries()) {
      const free = room.sides(box.y, box.y + HEIGHT, 74, 1006);
      const size = sized([labels[i]!.text], 512, SIZE, { tracking: -0.04 });
      box.wide = lineEm(labels[i]!.text, { tracking: -0.04 }) * size + 72;
      box.x = box.right ? free.right + 24 - box.wide : free.left - 24;
    }
  return (
    <AbsoluteFill style={{ background: look.ground, overflow: "hidden" }}>
      {!full && found && (
        <Img
          src={found.url}
          style={{
            position: "absolute",
            left: -200,
            top: -200,
            width: 1480,
            height: 2320,
            objectFit: "cover",
            filter: `blur(46px) ${look.side === "dark" ? "brightness(.5)" : "brightness(1.1) saturate(.7)"}`,
          }}
        />
      )}
      <div
        style={{
          position: "absolute",
          left,
          top,
          width: w,
          height: h,
          boxShadow: full ? undefined : `0 40px 90px ${fade("black", 50)}`,
        }}
      >
        {found ? (
          <Img
            src={found.url}
            style={{ width: "100%", height: "100%", display: "block" }}
          />
        ) : (
          <Placeholder />
        )}
      </div>
      <Scrim bottom={78} />
      <Vignette />
      <Grain />
      <svg width={1080} height={1920} style={{ position: "absolute" }}>
        {labels.map((_, i) => {
          const start = at[i]!;
          if (t < start) return null;
          const [x, y] = spots[i]!;
          const box = boxes[i]!;
          const bx = clamp(x, box.x + 40, box.x + box.wide - 40);
          const by = box.y > y ? box.y + 8 : box.y + HEIGHT - 8;
          const p = inOut(t, start, 0.28);
          const ring = look.sober ? 1 : ease(t, start, 0.6);
          return (
            <g key={i}>
              <path
                d={`M${x} ${y}L${lerp(x, bx, p)} ${lerp(y, by, p)}`}
                stroke={look.accent}
                strokeWidth={9}
                strokeLinecap="round"
                style={{
                  filter: `drop-shadow(0 4px 8px ${fade("black", 60)})`,
                }}
              />
              <circle
                cx={x}
                cy={y}
                r={lerp(20, 110, ring)}
                fill="none"
                stroke={look.accent}
                strokeWidth={8}
                opacity={1 - ring}
              />
              <circle
                cx={x}
                cy={y}
                r={DOT + 3 * Math.sin(t * 5)}
                fill={look.accent}
                stroke={look.card}
                strokeWidth={7}
              />
            </g>
          );
        })}
      </svg>
      {labels.map((l, i) => {
        const start = at[i]! + 0.16;
        if (t < start) return null;
        const box = boxes[i]!;
        const p = look.sober ? ease(t, start, 0.4) : back(t, start, 0.3);
        return (
          <Sheet
            key={i}
            style={{
              position: "absolute",
              left: box.x,
              top: box.y,
              width: box.wide,
              height: HEIGHT,
              borderRadius: 24,
              display: "grid",
              placeItems: "center",
              transform: `scale(${lerp(0.6, 1, p)})`,
              opacity: Math.min(1, p * 2),
            }}
          >
            <Heavy width={box.wide - 48} max={SIZE} colour={look.onCard}>
              {l.text}
            </Heavy>
          </Sheet>
        );
      })}
      <SourceNote visuals={[id]} solid={solid} />
    </AbsoluteFill>
  );
}

/** A light wash takes the colours of a whole picture away: it is always on the dark side. */
function LabelsOnDark(values: z.infer<typeof props>) {
  const scene = <Labels {...values} solid />;
  return useLook().side === "light" ? <OtherSide>{scene}</OtherSide> : scene;
}

export const labels = defineScene({
  key: "labels",
  version: 1,
  minMs: 1500,
  maxMs: 8000,
  real: true,
  description:
    "Names on a real picture: a line grows out of each part to its label as the voice names it. For what is what: the parts of a machine, an animal, a place, a fake page.",
  propsSchema: props,
  component: Labels,
  shows: (p) => p.labels,
  defaultProps: {
    visual: "example",
    labels: [
      { text: "The sun", x: 0.71, y: 0.3, on: null },
      { text: "The summit", x: 0.24, y: 0.47, on: null },
      { text: "The valley", x: 0.58, y: 0.8, on: null },
    ],
  },
});

/** V12-36: what is written in the picture never shows through its credit. */
export const labels2 = defineScene({
  ...labels,
  version: 2,
  component: LabelsOnDark,
  captionsOnOther: (_p, _t, _when, side) => side === "light",
});

const props3 = props.extend({
  labels: z
    .array(
      props.shape.labels.element.extend({
        size: z
          .number()
          .min(0)
          .max(1)
          .describe(
            "how long the thing itself is, its longer side, as a part of the picture's width",
          ),
      }),
    )
    .min(1)
    .max(4)
    .describe(
      "what is where: `x` and `y` from 0 to 1 of the picture's sides, on the thing itself; only things a viewer sees at a glance on a phone",
    ),
});

/** V12-44: each label says how large its thing is, so that one nobody would see is told to the agent. */
export const labels3 = defineScene({
  ...labels2,
  version: 3,
  propsSchema: props3,
  unclear: ({ visual: id, labels: named }, visuals) => {
    const picture = visuals.find((v) => v.assetId === id);
    if (!picture) return undefined;
    const width = picture.width * enlarged(named, picture);
    const lost = named.filter((l) => l.size * width < SEEN);
    if (lost.length === 0) return undefined;
    const least = Math.ceil((SEEN / width) * 100) / 100;
    return `${lost.map((l) => `"${l.text}"`).join(", ")} would point at something too small to see (at least ${least} of this picture's width): name something larger, or show it close with a photo scene that zooms in on it`;
  },
  defaultProps: {
    ...labels.defaultProps,
    labels: labels.defaultProps.labels.map((l) => ({ ...l, size: 0.3 })),
  },
});

/** V12-98: its words stay clear of what the platforms cut off or cover. */
export const labels4 = withClearText(labels3);
