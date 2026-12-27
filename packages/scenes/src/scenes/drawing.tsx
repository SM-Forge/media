import {
  Drawing,
  DRAWING_GROUNDS,
  DrawingRequest,
  readSvg,
} from "@media/schema";
import { AbsoluteFill } from "remotion";
import type { z } from "zod";
import {
  blockFor,
  inLines,
  largest,
  useRoom,
  withClearText,
} from "../clear.js";
import { fade, useBrand } from "../brand.js";
import { DrawingGroundView, DrawingView, useTimed } from "../drawing-player.js";
import { EXAMPLE_DRAWING } from "../example-drawing.js";
import { Grain, Ground, Vignette } from "../finish.js";
import { OtherSide, useLook } from "../look.js";
import { defineScene } from "../scene.js";
import { useDuration, clamp, useT } from "../time.js";
import { wrapSize } from "./parts.js";
import { AREA, fitSize, Slam, useTypeShadow } from "./type.js";

/** A drawing is stored the way it was checked: nothing in it is left to refuse. */
const isClean = (svg: string): boolean => {
  try {
    return readSvg(svg).refused.length === 0;
  } catch {
    return false;
  }
};
const props = DrawingRequest.extend({
  drawing: Drawing.refine((d) => isClean(d.svg), {
    path: ["svg"],
    message: "the drawing has something that is not allowed",
  })
    .nullable()
    .default(null)
    .describe("made by the drawing step from the brief; null before it"),
});

/** The few words a drawing slams or stamps, in the look's own type. */
function Words({ words }: { words: Drawing["words"] }) {
  const t = useT();
  const look = useLook();
  const shadow = useTypeShadow();
  const room = useRoom();
  const duration = useDuration();
  return useTimed(words).map((w, i) => {
    const stamp = w.style === "stamp";
    if (t < w.at || t > w.end || (stamp && look.sober)) return null;
    const most = clamp(w.size, 70, 280);
    const top = clamp(w.y, AREA.top, AREA.bottom - most);
    const { lines, size } = room.clear
      ? largest(
          w.text,
          room.width(stamp ? 760 : 940, top, top + most) /
            (1 + 0.01 * duration) -
            (stamp ? 40 : 0),
          stamp ? 1 : most * 1.3,
          most,
          { tracking: -0.05 },
        )
      : { lines: [w.text], size: fitSize([w.text], stamp ? 760 : 940, most) };
    return (
      <div
        key={i}
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: clamp(w.y, AREA.top, AREA.bottom - size),
          textAlign: "center",
          transform: stamp ? "rotate(-5deg)" : undefined,
        }}
      >
        <Slam
          at={w.at}
          size={size}
          style={
            stamp
              ? {
                  display: "inline-block",
                  background: look.accent,
                  color: look.onAccent,
                  padding: "0.12em 0.3em",
                  borderRadius: "0.16em",
                }
              : { textShadow: shadow }
          }
        >
          {inLines(lines)}
        </Slam>
      </div>
    );
  });
}

/** A drawing made for this one line, played by the library (FR-SB-6). */
function Shown({ brief, drawing }: z.infer<typeof props>) {
  const b = useBrand();
  const look = useLook();
  const room = useRoom();
  const block = blockFor(room, brief, {
    ...{ top: 700, bottom: 1200, left: 64, right: 1016, max: 64 },
    ...{ leading: 1.12, tracking: 0 },
  });
  return (
    <AbsoluteFill
      style={{
        background: look.ground,
        color: look.ink,
        overflow: "hidden",
      }}
    >
      {drawing && drawing.ground !== "look" ? (
        <DrawingGroundView ground={drawing.ground} />
      ) : (
        <Ground />
      )}
      {drawing ? (
        <DrawingView drawing={drawing} />
      ) : (
        <div
          style={{
            position: "absolute",
            left: block.left,
            width: block.width,
            top: 700,
            textAlign: "center",
          }}
        >
          <span
            style={{
              fontFamily: b.font,
              fontWeight: 750,
              fontSize: room.clear ? block.size : wrapSize(brief, 940, 420, 64),
              lineHeight: 1.12,
            }}
          >
            {brief}
          </span>
        </div>
      )}
      <Vignette />
      {/* The captions stay readable over whatever is drawn there. */}
      <AbsoluteFill
        style={{
          background: `linear-gradient(transparent 68%, ${fade(look.ground, 58)} 77%, ${fade(look.ground, 66)})`,
        }}
      />
      <Grain />
      {drawing && <Words words={drawing.words} />}
    </AbsoluteFill>
  );
}

/** On a ground of the other side, as in the Library, the words and the veil go with the ground. */
function DrawingScene(p: z.infer<typeof props>) {
  const look = useLook();
  const side = p.drawing && DRAWING_GROUNDS[p.drawing.ground];
  const other = side && side !== look.side;
  return other ? (
    <OtherSide>
      <Shown {...p} />
    </OtherSide>
  ) : (
    <Shown {...p} />
  );
}

export const drawing = defineScene({
  key: "drawing",
  version: 1,
  minMs: 2500,
  maxMs: 10_000,
  moves: true,
  description:
    "A drawing made for this one line, when no photo, clip, page or other scene can show it: an inside, a mechanism, a moment nobody filmed. Say in the brief what it shows and what changes; name the scene that takes its place if it fails. At most two in a video.",
  itself: true,
  propsSchema: props,
  agentProps: DrawingRequest,
  component: DrawingScene,
  shows: (p) => (p.drawing?.words ?? []).map((w) => w.text),
  defaultProps: {
    brief:
      "A lighthouse comes on at nightfall, and its beam finds a small boat.",
    instead: null,
    drawing: EXAMPLE_DRAWING,
  },
});

/** V12-98: its words stay clear of what the platforms cut off or cover. */
export const drawing2 = withClearText(drawing);
