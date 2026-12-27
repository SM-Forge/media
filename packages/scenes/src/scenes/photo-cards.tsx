import { Img } from "remotion";
import { z } from "zod";
import { inLines, largest, useRoom, withClearText } from "../clear.js";
import { Shot } from "../finish.js";
import { useLook } from "../look.js";
import { defineScene } from "../scene.js";
import { back, ease, useCue, useCues, useDuration, useT } from "../time.js";
import { useVisual } from "../visuals.js";
import { MovingPicture, Placeholder, Print } from "./picture.js";
import { inTurn, text } from "./text.js";
import {
  AREA,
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

const card = z.strictObject({
  visual: z.string().min(1).describe("an image or a logo"),
  caption: text(24).nullable(),
  on: cue,
});
const props = z.strictObject({
  cards: z.array(card).min(1).max(3),
  title: z.strictObject({ text: text(22), on: cue }).nullable(),
  label,
  stamp,
});

/** Where the prints lie, for one, two and three of them: over one another, never in a row. */
const LAYOUTS = [
  [{ x: 90, y: 0, w: 900, h: 1, r: -1.8 }],
  [
    { x: 46, y: 0, w: 740, h: 0.56, r: -4 },
    { x: 292, y: 0.44, w: 740, h: 0.56, r: 3 },
  ],
  [
    { x: 40, y: 0, w: 650, h: 0.44, r: -5 },
    { x: 404, y: 0.27, w: 640, h: 0.44, r: 4 },
    { x: 78, y: 0.57, w: 680, h: 0.43, r: -2 },
  ],
];

function OnePrint({
  value,
  at,
  frame,
}: {
  value: z.infer<typeof card>;
  at: number;
  frame: {
    x: number;
    y: number;
    width: number;
    height: number;
    rotate: number;
  };
}) {
  const t = useT();
  const { sober } = useLook();
  const visual = useVisual(value.visual);
  if (t < at) return null;
  const inside = {
    width: frame.width - 32,
    height: frame.height - (value.caption ? 100 : 32),
  };
  // A logo, or an object much wider than its print, is shown whole.
  const whole =
    visual &&
    (visual.kind === "logo" ||
      visual.width / visual.height > (inside.width / inside.height) * 1.45);
  return (
    <Print
      {...frame}
      caption={value.caption}
      enter={sober ? ease(t, at, 0.5) : back(t, at, 0.36)}
    >
      {!visual ? (
        <Placeholder />
      ) : whole ? (
        <Img
          src={visual.url}
          style={{
            width: "100%",
            height: "100%",
            objectFit: "contain",
            transform: `scale(${(visual.kind === "logo" ? 0.72 : 1) + (t - at) * 0.012})`,
          }}
        />
      ) : (
        <MovingPicture visual={visual} {...inside} still={0.4} />
      )}
    </Print>
  );
}

function PhotoCards({
  cards,
  title,
  label: tag,
  stamp: mark,
}: z.infer<typeof props>) {
  const shadow = useTypeShadow();
  const at = useCues(
    cards.map((c) => c.on),
    (i) => 0.05 + i * 0.5,
  );
  // An empty table says nothing: the first print comes with the scene.
  at[0] = Math.min(at[0]!, 0.05);
  const titleAt = useCue(title?.on, 0.1);
  const clear = useRoom(1.05);
  const duration = useDuration();
  const broken =
    clear.clear && title
      ? largest(
          title.text,
          clear.width(960, AREA.top, 600) / (1 + 0.01 * duration),
          230,
          150,
          { tracking: -0.05 },
        )
      : null;
  const size = broken?.size ?? (title ? fitSize([title.text], 960, 150) : 0);
  const tall = size * (broken ? 0.94 * (broken.lines.length - 1) + 1 : 1);
  const top = AREA.top + (title ? tall + 30 : 10);
  const room = AREA.bottom - top;
  const layout = LAYOUTS[cards.length - 1]!;
  return (
    <Shot
      over={
        <>
          <Label value={tag} x={540} y={AREA.bottom - 30} />
          <Stamp value={mark} y={1060} />
          <SourceNote visuals={cards.map((c) => c.visual)} />
        </>
      }
    >
      {title && (
        <div style={{ position: "absolute", top: AREA.top, left: 0, right: 0 }}>
          <Slam at={titleAt} size={size} style={{ textShadow: shadow }}>
            {broken ? inLines(broken.lines) : title.text}
          </Slam>
        </div>
      )}
      {cards.map((c, i) => {
        const l = layout[i]!;
        return (
          <OnePrint
            key={i}
            value={c}
            at={at[i]!}
            frame={{
              x: l.x,
              y: top + l.y * room,
              width: l.w,
              height: l.h * room,
              rotate: l.r,
            }}
          />
        );
      })}
    </Shot>
  );
}

export const photoCards = defineScene({
  key: "photo-cards",
  version: 1,
  minMs: 1500,
  maxMs: 8000,
  real: true,
  description:
    "One to three real photos or logos as prints that land on the table one after the other, the first with the scene and the others on their words: the people, the places or the things a sentence lists.",
  propsSchema: props,
  component: PhotoCards,
  shows: (p) => [
    ...(p.title ? [p.title.text] : []),
    ...inTurn(p.cards.map((c) => ({ text: c.caption ?? "", on: c.on }))),
  ],
  defaultProps: {
    cards: [
      { visual: "example", caption: "The maker", on: null },
      { visual: "example", caption: "The workshop", on: null },
      { visual: "example", caption: "The machine", on: null },
    ],
    title: null,
    label: null,
    stamp: null,
  },
});

/** V12-98: its words stay clear of what the platforms cut off or cover. */
export const photoCards2 = withClearText(photoCards);
