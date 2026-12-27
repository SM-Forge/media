import { Expression, PresenterPose } from "@media/schema";
import { AbsoluteFill } from "remotion";
import { z } from "zod";
import { inLines, largest, useRoom, withClearText } from "../clear.js";
import { Avatar, AvatarProvider, useAvatar } from "../avatar/avatar.js";
import { fade } from "../brand.js";
import { Ground, Shot, Specks } from "../finish.js";
import { useLook } from "../look.js";
import { defineScene } from "../scene.js";
import {
  back,
  ease,
  inOut,
  lerp,
  useCue,
  useDuration,
  useStartMs,
  useT,
} from "../time.js";
import { Backdrop, withClearBackdrop } from "./picture.js";
import { visual } from "./parts.js";
import { text } from "./text.js";
import {
  AREA,
  cue,
  fitSize,
  Label,
  label,
  Slam,
  SourceNote,
  useTypeShadow,
} from "./type.js";

const props = z.strictObject({
  title: z
    .strictObject({ text: text(22), on: cue })
    .nullable()
    .describe("a few words in large above the presenter, on their word"),
  pose: PresenterPose.describe("what the arms do when the word comes"),
  expression: Expression,
  on: cue.describe("the word on which the pose comes"),
  backdrop: visual.nullable().describe("an image behind the presenter"),
  label,
});

const HEIGHT = 840;
/** The presenter's chest goes into the ground here, where the captions run. */
const FLOOR = 1580;

/** The presenter, close, for a moment of their own. */
function Presenter({
  title,
  pose,
  expression,
  on,
  backdrop,
  label: tag,
}: z.infer<typeof props>) {
  const t = useT();
  const look = useLook();
  const shadow = useTypeShadow();
  const avatar = useAvatar();
  const startMs = useStartMs();
  const at = useCue(on, 0.5);
  const titleAt = useCue(title?.on, 0.35);
  const enter = look.sober ? ease(t, 0, 0.6) : back(t, -0.1, 0.42);
  const push = 0.05 * inOut(t, at, 0.5);
  const beats = [
    { startMs: 0, pose: "idle", expression: "neutral" } as const,
    { startMs: Math.round(startMs + at * 1000), pose, expression },
  ];
  const room = useRoom(1.03);
  const duration = useDuration();
  // Above the presenter's head, on two lines before it gets small.
  const broken =
    room.clear && title
      ? largest(
          title.text,
          room.width(960, AREA.top, 700) / (1 + 0.01 * duration),
          350,
          200,
          { tracking: -0.05 },
        )
      : null;
  const size = broken?.size ?? (title ? fitSize([title.text], 960, 200) : 0);
  return (
    <Shot
      ground={backdrop ? <Backdrop visual={backdrop} /> : <Ground />}
      zoom={1.03}
      over={
        <>
          <AbsoluteFill
            style={{
              background: `linear-gradient(transparent 67%, ${fade(look.ground, 90)} 77%, ${look.ground} 84%)`,
            }}
          />
          <Specks n={9} front />
          <Label value={tag} x={540} y={AREA.bottom - 14} />
          <SourceNote visuals={[backdrop]} />
        </>
      }
    >
      {/* A light behind the head, so the presenter stands off the ground. */}
      <div
        style={{
          position: "absolute",
          left: 540 - 470,
          top: 520,
          width: 940,
          height: 940,
          borderRadius: "50%",
          background: `radial-gradient(closest-side, ${fade(look.accent, look.side === "dark" ? 62 : 44)}, ${fade(look.accent, 16)} 62%, transparent)`,
          transform: `scale(${lerp(0.7, 1, enter) + 0.02 * Math.sin(t * 2)})`,
        }}
      />
      {title && (
        <div style={{ position: "absolute", left: 0, right: 0, top: AREA.top }}>
          <Slam at={titleAt} size={size} style={{ textShadow: shadow }}>
            {broken ? inLines(broken.lines) : title.text}
          </Slam>
        </div>
      )}
      <AbsoluteFill
        style={{
          alignItems: "center",
          top: FLOOR - HEIGHT,
          transform: `translateY(${(1 - enter) * 420}px) scale(${1 + push})`,
          transformOrigin: "50% 45%",
          filter: `drop-shadow(0 30px 50px ${fade("black", 46)})`,
        }}
      >
        <AvatarProvider look={avatar.look} cues={avatar.cues} beats={beats}>
          <Avatar height={HEIGHT} />
        </AvatarProvider>
      </AbsoluteFill>
    </Shot>
  );
}

export const presenter = defineScene({
  key: "presenter",
  version: 1,
  minMs: 1500,
  maxMs: 8000,
  requires: "avatar",
  description:
    "The channel's presenter, close, for a moment of their own: the hook, an opinion, a doubt, the question at the end. A pose and a face come on a word, a few words in large above, a real photo behind. Two or three times in a video at most.",
  itself: true,
  propsSchema: props,
  component: Presenter,
  shows: (p) => (p.title ? [p.title.text] : []),
  defaultProps: {
    title: { text: "Wait a second", on: null },
    pose: "point-up",
    expression: "surprised",
    on: null,
    backdrop: null,
    label: null,
  },
});

/** V12-36: the picture behind it can be recognised. */
export const presenter2 = withClearBackdrop(presenter);

/** V12-98: its words stay clear of what the platforms cut off or cover. */
export const presenter3 = withClearText(presenter2);
