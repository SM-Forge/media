import { AbsoluteFill } from "remotion";
import { z } from "zod";
import { blockFor, useRoom, withClearText } from "../clear.js";
import { fade, useBrand } from "../brand.js";
import { Camera, Grain, Ground, Vignette } from "../finish.js";
import { OtherSide, useLook } from "../look.js";
import { defineScene } from "../scene.js";
import { ease, inOut, lerp, useCue, useT } from "../time.js";
import { useVisual } from "../visuals.js";
import { MovingPicture, Placeholder, Scrim } from "./picture.js";
import { Heavy, visual, wrapSize } from "./parts.js";
import { text } from "./text.js";
import { AREA, cue, SourceNote, Stamp, stamp, useTypeShadow } from "./type.js";

const state = z.strictObject({
  name: text(16).describe("Before, 1919, The plan"),
  text: text(40).nullable().describe("large, where there is no picture"),
  visual: visual.nullable().describe("an image"),
});
const props = z.strictObject({
  before: state,
  after: state,
  on: cue.describe("the word on which it changes"),
  keep: z
    .enum(["after", "both"])
    .describe("after: the new state covers all; both: they end side by side"),
  stamp,
});

/** Seconds until it changes, when no word says so. */
const CHANGE = 1.1;

/** The sides and the middle of a state that has the frame to itself. */
const WHOLE = { left: 100, right: 980, at: 540 };

/** One of the two states: its picture, or its words on the ground. */
function State({
  value,
  from,
  centre,
  wide,
  words,
}: {
  value: z.infer<typeof state>;
  /** Seconds into the scene when it is first seen. */
  from: number;
  /** The middle of what is left of it on screen. */
  centre: number;
  /** The room its words have. */
  wide: number;
  /** V12-98: the sides of that room once all has moved, and its middle then. */
  words: { left: number; right: number; at: number; half?: true };
}) {
  const t = useT();
  const b = useBrand();
  const look = useLook();
  const shadow = useTypeShadow();
  const found = useVisual(value.visual);
  const picture = value.visual !== null;
  const room = useRoom(1.05);
  // The words settle from a little larger; the name stands above them.
  const block = blockFor(room, value.text ?? "", {
    ...{
      top: room.clear ? 490 : 560,
      bottom: words.half ? Math.min(1220, room.buttons) : 1220,
    },
    ...{ left: words.left, right: words.right, centred: !words.half },
    ...{ max: 220, leading: 0.98, tracking: -0.05 },
  });
  const middle = block.left + block.width / 2 + centre - words.at;
  return (
    <AbsoluteFill style={{ background: look.ground, overflow: "hidden" }}>
      {picture ? (
        <>
          {found ? (
            <MovingPicture
              visual={found}
              width={1080}
              height={1920}
              still={0.3}
            />
          ) : (
            <Placeholder />
          )}
          <Scrim bottom={70} />
        </>
      ) : (
        <Ground />
      )}
      {value.text && (
        <Camera>
          <div
            style={{
              position: "absolute",
              top: block.top,
              height: block.bottom - block.top,
              left: room.clear ? middle - block.width / 2 : centre - wide / 2,
              width: room.clear ? block.width : wide,
              display: "grid",
              placeItems: "center",
              textAlign: "center",
              fontFamily: b.font,
              fontWeight: 900,
              fontSize: room.clear
                ? block.size
                : wrapSize(value.text, wide, 640, 220, { em: 0.6 }),
              letterSpacing: "-0.05em",
              lineHeight: 0.98,
              color: look.ink,
              textShadow: shadow,
              transform: `scale(${lerp(1.08, 1, ease(t, from, 0.6))})`,
            }}
          >
            {value.text}
          </div>
        </Camera>
      )}
      <div
        style={{
          position: "absolute",
          top: AREA.top + 20,
          left: room.clear ? middle : centre,
          transform: "translateX(-50%)",
          background: look.accent,
          padding: "14px 34px",
          borderRadius: 20,
          boxShadow: `0 18px 40px ${fade("black", 38)}`,
        }}
      >
        <Heavy
          width={room.clear ? Math.min(420, block.width) : 420}
          max={62}
          colour={look.onAccent}
        >
          {value.name}
        </Heavy>
      </div>
    </AbsoluteFill>
  );
}

/** The same thing, before and after: a bright edge wipes one into the other. */
function BeforeAfter({
  before,
  after,
  on,
  keep,
  stamp: mark,
}: z.infer<typeof props>) {
  const t = useT();
  const look = useLook();
  const at = useCue(on, CHANGE);
  const p = inOut(t, at - 0.1, look.sober ? 1.4 : 0.75);
  const stop = keep === "both" ? 540 : -40;
  const edge = lerp(1120, stop, p);
  // In a pair each half shows the middle of its own words.
  const half = keep === "both" ? p : 0;
  const pair = keep === "both";
  const wide = pair ? 430 : 880;
  return (
    <AbsoluteFill style={{ background: look.ground, overflow: "hidden" }}>
      <OtherSide>
        <State
          value={before}
          from={0}
          centre={lerp(540, 270, half)}
          wide={wide}
          words={pair ? { left: 55, right: 505, at: 270, half: true } : WHOLE}
        />
      </OtherSide>
      <AbsoluteFill style={{ clipPath: `inset(0 0 0 ${Math.max(0, edge)}px)` }}>
        <State
          value={after}
          from={at}
          centre={lerp(540, 810, half)}
          wide={wide}
          words={pair ? { left: 575, right: 1025, at: 810, half: true } : WHOLE}
        />
      </AbsoluteFill>
      {edge < 1110 && edge > -30 && (
        <div
          style={{
            position: "absolute",
            top: 0,
            bottom: 0,
            left: edge - 7,
            width: 14,
            background: look.accent,
            boxShadow: `0 0 60px 12px ${fade(look.accent, 60)}, 0 0 0 3px ${fade("white", 40)}`,
          }}
        />
      )}
      {keep === "both" && (
        // Two grounds side by side: the captions get one of their own.
        <div
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: lerp(1930, AREA.bottom - 36, p),
            height: 600,
            background: look.ground,
            borderTop: `14px solid ${look.accent}`,
          }}
        />
      )}
      <Vignette />
      <Grain />
      <Stamp value={mark} y={1240} fallback={at + 0.8} />
      <SourceNote visuals={[before.visual, after.visual]} />
    </AbsoluteFill>
  );
}

export const beforeAfter = defineScene({
  key: "before-after",
  version: 1,
  minMs: 1800,
  maxMs: 7000,
  description:
    "The same thing before and after: two real photos, or two short texts, and a bright edge that wipes one into the other on its word. For a repair, a change of mind, a place years later.",
  propsSchema: props,
  component: BeforeAfter,
  // Until the edge has crossed the middle, the captions are on the first state.
  captionsOnOther: (p, t, when) => t < when(p.on, CHANGE) + 0.27,
  shows: (p) => [
    p.before.name,
    p.before.text ?? "",
    { text: p.after.name, on: p.on },
    { text: p.after.text ?? "", on: p.on },
  ],
  defaultProps: {
    before: { name: "Before", text: "Stains everywhere", visual: null },
    after: { name: "After", text: "Fresh paint", visual: null },
    on: null,
    keep: "after",
    stamp: null,
  },
});

/** V12-98: its words stay clear of what the platforms cut off or cover. */
export const beforeAfter2 = withClearText(beforeAfter);
