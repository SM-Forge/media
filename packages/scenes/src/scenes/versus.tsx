import { AbsoluteFill } from "remotion";
import { z } from "zod";
import { fade, useBrand } from "../brand.js";
import { Grain, Ground, Vignette } from "../finish.js";
import { OtherSide, useLook } from "../look.js";
import { defineScene } from "../scene.js";
import { back, ease, inOut, lerp, shake, useCue, useT } from "../time.js";
import { useVisual } from "../visuals.js";
import { MovingPicture } from "./picture.js";
import { Disc, glyph, Heavy, visual, wrapSize } from "./parts.js";
import { text } from "./text.js";
import { cue, SourceNote, useTypeShadow } from "./type.js";

const side = z.strictObject({
  name: text(18),
  fact: text(34).nullable().describe("the one thing that sets it apart"),
  icon: glyph.nullable(),
  visual: visual.nullable().describe("an image or a logo"),
  on: cue,
});
const props = z.strictObject({
  first: side,
  second: side,
  winner: z
    .strictObject({ which: z.enum(["first", "second"]), on: cue })
    .nullable()
    .describe("the one that takes the frame over, on a word; left out: a draw"),
});

/** The two halves meet on a slope. */
const SPLIT = 850;
const SLOPE = 90;
const BADGE = 950;

function Half({
  value,
  at,
  middle,
  won,
}: {
  value: z.infer<typeof side>;
  at: number;
  /** Where its middle is, down the frame. */
  middle: number;
  /** -1 when it lost, 1 when it won. */
  won: number;
}) {
  const t = useT();
  const b = useBrand();
  const look = useLook();
  const shadow = useTypeShadow();
  const found = useVisual(value.visual);
  const photo = found && found.kind !== "logo";
  const p = look.sober ? ease(t, at, 0.6) : back(t, at, 0.38);
  const thing = !photo && (value.icon ?? value.visual);
  return (
    <AbsoluteFill style={{ background: look.ground }}>
      {photo ? (
        <>
          <div
            style={{
              position: "absolute",
              left: 0,
              top: middle - 560,
              width: 1080,
              height: 1120,
            }}
          >
            <MovingPicture
              visual={found}
              width={1080}
              height={1120}
              still={0.4}
            />
          </div>
          <AbsoluteFill
            style={{
              background: `linear-gradient(${fade(look.ground, 45)}, ${fade(look.ground, 62)})`,
            }}
          />
        </>
      ) : (
        <Ground />
      )}
      {t < at + 0.2 && (
        // Its half never stands empty before its word.
        <div
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: middle,
            transform: "translateY(-50%)",
            textAlign: "center",
            fontFamily: b.font,
            fontWeight: 900,
            fontSize: 380,
            lineHeight: 1,
            color: look.ink,
            opacity: 0.16 * (1 - ease(t, at, 0.2)),
          }}
        >
          ?
        </div>
      )}
      <div
        style={{
          position: "absolute",
          left: 60,
          right: 60,
          top: middle,
          transform: `translateY(-50%) translateX(${look.sober ? 0 : (1 - p) * (middle < SPLIT ? -500 : 500)}px) scale(${1 + 0.1 * won})`,
          opacity: Math.min(1, p * 2) * (won < 0 ? 1 + 0.55 * won : 1),
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 18,
          textAlign: "center",
          textShadow: shadow,
        }}
      >
        {thing && <Disc visual={value.visual} icon={value.icon} size={150} />}
        <Heavy width={900} max={thing ? 130 : 160}>
          {value.name}
        </Heavy>
        {value.fact && (
          <div
            style={{
              fontFamily: b.font,
              fontWeight: 750,
              fontSize: wrapSize(value.fact, 840, 130, 70),
              lineHeight: 1.08,
              letterSpacing: "-0.03em",
              color: look.accent,
              maxWidth: 860,
              opacity: ease(t, at + 0.15, 0.3),
            }}
          >
            {value.fact}
          </div>
        )}
      </div>
    </AbsoluteFill>
  );
}

/** Two sides, one frame: each comes in on its word, and one can win. */
function Versus({ first, second, winner }: z.infer<typeof props>) {
  const t = useT();
  const b = useBrand();
  const look = useLook();
  // One of them is there as the scene opens.
  const firstAt = Math.min(useCue(first.on, 0), 0.1);
  const secondAt = useCue(second.on, 0.8);
  const winAt = useCue(winner?.on, 2);
  const w = winner ? inOut(t, winAt, look.sober ? 0.9 : 0.5) : 0;
  const way = winner?.which === "first" ? 1 : -1;
  const y = SPLIT + way * w * 190;
  const badge = look.sober
    ? ease(t, secondAt, 0.4)
    : back(t, secondAt - 0.05, 0.3);
  return (
    <AbsoluteFill
      style={{
        background: look.ground,
        overflow: "hidden",
        transform: look.sober ? undefined : shake(t, secondAt, 14),
      }}
    >
      <Half
        value={second}
        at={secondAt}
        middle={y + 300 - way * w * 40}
        won={winner ? -way * w : 0}
      />
      <AbsoluteFill
        style={{
          clipPath: `polygon(0 0, 1080px 0, 1080px ${y - SLOPE}px, 0 ${y + SLOPE}px)`,
        }}
      >
        <OtherSide>
          <Half
            value={first}
            at={firstAt}
            middle={y - 285 - way * w * 20}
            won={winner ? way * w : 0}
          />
          <SourceNote visuals={[first.visual, second.visual]} />
        </OtherSide>
      </AbsoluteFill>
      <svg width={1080} height={1920} style={{ position: "absolute" }}>
        <path
          d={`M-20 ${y + SLOPE + 2}L1100 ${y - SLOPE - 2}`}
          stroke={look.accent}
          strokeWidth={16}
          style={{ filter: `drop-shadow(0 8px 18px ${fade("black", 45)})` }}
        />
      </svg>
      <div
        style={{
          position: "absolute",
          // On the slope, beside the words.
          left: BADGE,
          top: y - (SLOPE * (BADGE - 540)) / 540,
          width: 132,
          height: 132,
          borderRadius: "50%",
          display: "grid",
          placeItems: "center",
          background: look.accent,
          color: look.onAccent,
          fontFamily: b.font,
          fontWeight: 900,
          fontStyle: "italic",
          fontSize: 60,
          letterSpacing: "-0.05em",
          boxShadow: `0 20px 44px ${fade("black", 48)}, 0 0 0 10px ${look.ground}`,
          transform: `translate(-50%, -50%) rotate(-8deg) scale(${lerp(0, 1, badge) * (1 - 0.35 * w)})`,
        }}
      >
        VS
      </div>
      <Vignette />
      <Grain />
    </AbsoluteFill>
  );
}

export const versus = defineScene({
  key: "versus",
  version: 1,
  minMs: 1800,
  maxMs: 8000,
  description:
    "Two sides against each other, one above and one below, dark against light: each with a name and the one fact that sets it apart, on its word; one can win at the end. For a choice, a myth against the fact, two ways to do it.",
  propsSchema: props,
  component: Versus,
  shows: (p) => [
    p.first.name,
    p.first.fact ?? "",
    { text: p.second.name, on: p.second.on },
    { text: p.second.fact ?? "", on: p.second.on },
  ],
  defaultProps: {
    first: {
      name: "The myth",
      fact: "Nine brains",
      icon: "cross",
      visual: null,
      on: null,
    },
    second: {
      name: "The fact",
      fact: "One brain, eight arms",
      icon: "check",
      visual: null,
      on: null,
    },
    winner: { which: "second", on: null },
  },
});
