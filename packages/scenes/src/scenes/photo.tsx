import { PictureBox } from "@media/schema";
import { AbsoluteFill, Img } from "remotion";
import { z } from "zod";
import { inLines, largest, useRoom, withClearText } from "../clear.js";
import { fade } from "../brand.js";
import { Ground, Shot, Specks } from "../finish.js";
import { useLook } from "../look.js";
import { defineScene } from "../scene.js";
import { back, ease, lerp, useCue, useDuration, useT } from "../time.js";
import { useVisual } from "../visuals.js";
import {
  coverScale,
  MAX_ENLARGED,
  MovingPicture,
  Placeholder,
  Print,
  Scrim,
} from "./picture.js";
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
  visual: z.string().min(1).describe("an image"),
  cutout: z
    .boolean()
    .describe(
      "true for a product or object photographed on plain white, on a light side: it is shown without its background",
    ),
  focus: z
    .strictObject({
      box: PictureBox,
      on: cue,
      how: z.enum(["light", "circle", "zoom"]),
    })
    .nullable()
    .describe("the part of the picture to go to, from 0 to 1 of its sides"),
  title: z.strictObject({ text: text(26), on: cue }).nullable(),
  label,
  stamp,
});

function Photo({
  visual: id,
  cutout,
  focus,
  title,
  label: tag,
  stamp: mark,
  solid = false,
}: z.infer<typeof props> & { solid?: boolean }) {
  const t = useT();
  const look = useLook();
  const shadow = useTypeShadow();
  const visual = useVisual(id);
  const focusAt = useCue(focus?.on, 0.9);
  const titleAt = useCue(title?.on, 0.25);
  const target = focus && { box: focus.box, how: focus.how, at: focusAt };
  const room = useRoom();
  const duration = useDuration();
  // At the foot of the frame, beside the buttons: two lines before it is small.
  const broken =
    room.clear && title
      ? largest(
          title.text,
          room.width(920, 1100, AREA.bottom) / (1 + 0.01 * duration),
          330,
          190,
          { tracking: -0.05 },
        )
      : null;
  const size = broken?.size ?? (title ? fitSize([title.text], 920, 190) : 0);
  const tall = size * (broken ? broken.lines.length * 0.94 : 1);
  const heading = title && (
    <div
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        top: AREA.bottom - 40 - tall,
      }}
    >
      <Slam at={titleAt} size={size} style={{ textShadow: shadow }}>
        {broken ? inLines(broken.lines) : title.text}
      </Slam>
    </div>
  );
  const over = (
    <>
      {heading}
      <Label value={tag} x={540} y={AREA.top + 70} />
      <Stamp value={mark} y={title ? 960 : 1080} />
      <SourceNote visuals={[id]} solid={solid} />
    </>
  );

  if (visual && cutout && look.side === "light") {
    const width = Math.min(940, visual.width * 1.6);
    const height = (width * visual.height) / visual.width;
    const p = look.sober ? ease(t, 0, 0.6) : back(t, 0.05, 0.45);
    const middle = title ? 760 : 850;
    // On the ground itself: under the camera's push, `multiply` would have
    // nothing to take the white of the picture away with.
    const object = (
      <>
        <Ground />
        {/* A pool of light, so the object keeps its own colours on a loud ground. */}
        <div
          style={{
            position: "absolute",
            left: 540 - 700,
            top: middle - 560,
            width: 1400,
            height: 1120,
            background: `radial-gradient(closest-side, ${look.card} 52%, ${fade(look.card, 70)} 70%, transparent)`,
            opacity: p,
          }}
        />
        <div
          style={{
            position: "absolute",
            left: 540 - width * 0.42,
            top: middle + height * 0.42,
            width: width * 0.84,
            height: 90,
            borderRadius: "50%",
            background: fade(look.ink, 34),
            filter: "blur(30px)",
            opacity: p,
          }}
        />
        <Img
          src={visual.url}
          style={{
            position: "absolute",
            left: 540 - width / 2,
            top: middle - height / 2 + Math.sin(t * 1.6) * 10,
            width,
            mixBlendMode: "multiply",
            transform: `rotate(${Math.sin(t * 0.9) * 1.2}deg) scale(${lerp(0.7, 1, p) + t * 0.018})`,
            opacity: Math.min(1, p * 2),
          }}
        />
      </>
    );
    return <Shot ground={object} over={over} />;
  }

  const small = !!visual && coverScale(visual, 1080, 1920) > MAX_ENLARGED;
  if (!small && look.side === "dark")
    return (
      <Shot
        zoom={1}
        ground={
          <AbsoluteFill>
            {visual ? (
              <MovingPicture
                visual={visual}
                width={1080}
                height={1920}
                focus={target}
                centre={0.42}
              />
            ) : (
              <Placeholder />
            )}
            {/* The look's light falls on the picture too. */}
            <AbsoluteFill
              style={{
                background: `linear-gradient(150deg, ${fade(look.accent, 34)}, transparent 46%, ${fade(look.glow, 70)})`,
                mixBlendMode: "soft-light",
              }}
            />
            <Scrim />
            <Specks n={9} front />
          </AbsoluteFill>
        }
        over={over}
      />
    );

  // As a print: on the look's ground, or on a blurred copy of itself.
  const width = 948;
  const ratio = visual ? visual.height / visual.width : 1.1;
  const height = Math.min(
    AREA.bottom - AREA.top - (title ? 90 : 10),
    Math.max(width * ratio, visual ? visual.height * 1.6 : 0),
  );
  const enter = look.sober ? ease(t, 0, 0.6) : back(t, 0, 0.45);
  return (
    <Shot
      zoom={1.03}
      ground={
        look.side === "dark" && visual ? (
          <AbsoluteFill>
            <Img
              src={visual.url}
              style={{
                width: "100%",
                height: "100%",
                objectFit: "cover",
                filter: "blur(36px) brightness(.5) saturate(1.2)",
                transform: `scale(${1.2 + t * 0.012})`,
              }}
            />
            <AbsoluteFill style={{ background: fade(look.ground, 40) }} />
            <Specks n={30} />
          </AbsoluteFill>
        ) : (
          <Ground />
        )
      }
      over={over}
    >
      <Print
        x={(1080 - width) / 2}
        y={AREA.top + (AREA.bottom - AREA.top - (title ? 90 : 10) - height) / 2}
        width={width}
        height={height}
        rotate={-1.4}
        enter={enter}
      >
        {visual ? (
          <MovingPicture
            visual={visual}
            width={width - 32}
            height={height - 32}
            focus={target}
            centre={0.5}
          />
        ) : (
          <Placeholder />
        )}
      </Print>
    </Shot>
  );
}

export const photo = defineScene({
  key: "photo",
  version: 1,
  minMs: 1000,
  maxMs: 8000,
  real: true,
  description:
    "A real photo that fills the frame on a dark side, or lies on the ground as a print on a light side. The camera moves over it and can go to one detail on a word: `light` dims the rest, `circle` draws around it, `zoom` goes close. Real pictures carry a video: use them first.",
  propsSchema: props,
  component: Photo,
  shows: (p) => (p.title ? [p.title.text] : []),
  defaultProps: {
    visual: "example",
    cutout: false,
    focus: null,
    title: { text: "The real place", on: null },
    label: { text: "Boston, 1919", on: null },
    stamp: null,
  },
});

/** V12-36: what is written in the picture never shows through its credit. */
export const photo2 = defineScene({
  ...photo,
  version: 2,
  component: (p) => <Photo {...p} solid />,
});

/** V12-98: its words stay clear of what the platforms cut off or cover. */
export const photo3 = withClearText(photo2);
