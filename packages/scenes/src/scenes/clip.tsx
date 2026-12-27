import { PictureBox } from "@media/schema";
import { AbsoluteFill, Loop, OffthreadVideo, useVideoConfig } from "remotion";
import { z } from "zod";
import { inLines, largest, useRoom, withClearText } from "../clear.js";
import { fade } from "../brand.js";
import { Shot, Specks } from "../finish.js";
import { useLook } from "../look.js";
import { defineScene } from "../scene.js";
import { back, ease, lerp, useCue, useDuration, useT } from "../time.js";
import { useVisual, type SceneVisual } from "../visuals.js";
import { Placeholder, Print, Scrim } from "./picture.js";
import { text } from "./text.js";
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

const props = z.strictObject({
  visual: z.string().min(1).describe("a video"),
  startMs: z
    .number()
    .int()
    .min(0)
    .describe("where in the clip to start: at the moment worth seeing"),
  crop: PictureBox.nullable().describe(
    "the part of the clip to keep, from 0 to 1 of its sides: without its black bars, for example; left out: all of it",
  ),
  title: z.strictObject({ text: text(26), on: cue }).nullable(),
  label,
  stamp,
});

const WHOLE = { x: 0, y: 0, width: 1, height: 1 };
/** Moving pictures stand being enlarged more than a photo. */
const MAX_ENLARGED = 2;

/** The clip, muted, covering its box, looped when it is shorter than the scene. */
function Footage({
  visual,
  crop,
  startMs,
  width,
  height,
}: {
  visual: SceneVisual;
  crop: PictureBox;
  startMs: number;
  width: number;
  height: number;
}) {
  const { fps } = useVideoConfig();
  const t = useT();
  const duration = useDuration();
  const length = visual.durationMs ?? 60_000;
  // Too late in the clip to last the scene: start earlier.
  const from = Math.max(0, Math.min(startMs, length - duration * 1000 - 300));
  const left = Math.max(1000, length - from - 100);
  const s = Math.max(
    width / (crop.width * visual.width),
    height / (crop.height * visual.height),
  );
  const w = visual.width * s;
  const h = visual.height * s;
  return (
    <div
      style={{
        position: "absolute",
        inset: 0,
        overflow: "hidden",
        transform: `scale(${1.01 + 0.012 * t})`,
      }}
    >
      <Loop
        durationInFrames={Math.max(1, Math.floor((left / 1000) * fps))}
        layout="none"
      >
        <OffthreadVideo
          muted
          src={visual.url}
          trimBefore={Math.round((from / 1000) * fps)}
          style={{
            position: "absolute",
            width: w,
            height: h,
            maxWidth: "none",
            left: width / 2 - (crop.x + crop.width / 2) * w,
            top: height / 2 - (crop.y + crop.height / 2) * h,
          }}
        />
      </Loop>
    </div>
  );
}

function Clip({
  visual: id,
  startMs,
  crop,
  title,
  label: tag,
  stamp: mark,
}: z.infer<typeof props>) {
  const t = useT();
  const look = useLook();
  const shadow = useTypeShadow();
  const visual = useVisual(id);
  const titleAt = useCue(title?.on, 0.25);
  const kept = crop ?? WHOLE;
  const wide = (visual?.width ?? 1080) * kept.width;
  const tall = (visual?.height ?? 1920) * kept.height;
  const room = useRoom();
  const duration = useDuration();
  // At the foot of the frame, beside the buttons: two lines before it is small.
  const broken =
    room.clear && title
      ? largest(
          title.text,
          room.width(920, 1100, AREA.bottom) / (1 + 0.01 * duration),
          330,
          180,
          { tracking: -0.05 },
        )
      : null;
  const size = broken?.size ?? (title ? fitSize([title.text], 920, 180) : 0);
  const high = size * (broken ? broken.lines.length * 0.94 : 1);
  const over = (
    <>
      {title && (
        <div
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: AREA.bottom - 30 - high,
          }}
        >
          <Slam at={titleAt} size={size} style={{ textShadow: shadow }}>
            {broken ? inLines(broken.lines) : title.text}
          </Slam>
        </div>
      )}
      <Label value={tag} x={540} y={AREA.top + 50} />
      <Stamp value={mark} y={1090} />
      <SourceNote visuals={[id]} />
    </>
  );
  if (Math.max(1080 / wide, 1920 / tall) <= MAX_ENLARGED)
    return (
      <Shot
        zoom={1}
        ground={
          <AbsoluteFill>
            {visual ? (
              <Footage
                visual={visual}
                crop={kept}
                startMs={startMs}
                width={1080}
                height={1920}
              />
            ) : (
              <Placeholder />
            )}
            <Scrim />
            <Specks n={7} front />
          </AbsoluteFill>
        }
        over={over}
      />
    );
  // As large as the file allows: a tall print of its middle.
  const width = 968;
  const height = Math.round(
    Math.min(
      AREA.bottom - AREA.top - (title ? 80 : 0),
      Math.max((width * tall) / wide, tall * MAX_ENLARGED),
    ),
  );
  const p = look.sober ? ease(t, 0, 0.6) : back(t, 0, 0.42);
  return (
    <Shot zoom={1.03} over={over}>
      <div
        style={{
          position: "absolute",
          left: 90,
          top: AREA.top + 60,
          width: 900,
          height: height - 60,
          borderRadius: 80,
          background: fade(look.accent, 46),
          filter: "blur(90px)",
          opacity: lerp(0, 0.7, p),
        }}
      />
      <Print
        x={(1080 - width) / 2}
        y={AREA.top + (AREA.bottom - AREA.top - (title ? 80 : 0) - height) / 2}
        width={width}
        height={height}
        rotate={1.1}
        enter={p}
      >
        {visual ? (
          <Footage
            visual={visual}
            crop={kept}
            startMs={startMs}
            width={width - 32}
            height={height - 32}
          />
        ) : (
          <Placeholder />
        )}
      </Print>
    </Shot>
  );
}

export const clip = defineScene({
  key: "clip",
  version: 1,
  minMs: 1500,
  maxMs: 10_000,
  real: true,
  moves: true,
  description:
    "Real footage, without its sound: the thing itself, moving. As large as the file allows. Start it at the moment worth seeing.",
  propsSchema: props,
  component: Clip,
  shows: (p) => (p.title ? [p.title.text] : []),
  defaultProps: {
    visual: "example",
    startMs: 0,
    crop: null,
    title: null,
    label: { text: "Real footage", on: null },
    stamp: null,
  },
});

/** V12-98: its words stay clear of what the platforms cut off or cover. */
export const clip2 = withClearText(clip);
