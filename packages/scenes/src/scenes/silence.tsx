import { AbsoluteFill } from "remotion";
import { z } from "zod";
import { fade } from "../brand.js";
import { Camera, Grain, Specks, Vignette } from "../finish.js";
import { useLook } from "../look.js";
import { defineScene } from "../scene.js";
import { ease, inOut, useCue, useDuration, useT } from "../time.js";
import { text } from "./text.js";
import { cue, SERIF } from "./type.js";

const props = z.strictObject({
  text: text(60).describe("the few words that matter, from the script"),
  on: cue,
});

/** Almost nothing: after all the movement, the stillness is the effect. */
function Silence({ text: line, on }: z.infer<typeof props>) {
  const t = useT();
  const look = useLook();
  const duration = useDuration();
  const at = useCue(on, 0.35);
  const words = line.split(/\s+/);
  const breath = 0.5 + 0.5 * Math.sin(t * 1.5 - 1);
  return (
    <AbsoluteFill style={{ background: look.ground, overflow: "hidden" }}>
      <AbsoluteFill
        style={{
          background: `radial-gradient(${520 + breath * 90}px ${420 + breath * 70}px at 50% 43%, ${fade(look.glow, 78)}, transparent)`,
          opacity: inOut(t, 0, 1),
        }}
      />
      <Specks n={14} />
      <Camera from={1} to={1.04}>
        <AbsoluteFill
          style={{
            top: 330,
            height: 1000,
            justifyContent: "center",
            alignItems: "center",
          }}
        >
          <div
            style={{
              width: 820,
              textAlign: "center",
              fontFamily: SERIF,
              fontStyle: "italic",
              fontSize: line.length > 34 ? 84 : 104,
              lineHeight: 1.16,
              color: look.ink,
            }}
          >
            {words.map((w, i) => {
              const p = ease(t, at + i * 0.09, 0.7);
              return (
                <span
                  key={i}
                  style={{
                    opacity: p,
                    filter: p < 1 ? `blur(${(1 - p) * 9}px)` : undefined,
                  }}
                >
                  {w}
                  {i < words.length - 1 ? " " : ""}
                </span>
              );
            })}
          </div>
        </AbsoluteFill>
      </Camera>
      <Vignette amount={46} />
      <Grain amount={0.24} />
      <AbsoluteFill
        style={{
          background: look.ground,
          opacity: 0.6 * inOut(t, duration - 0.35, 0.35),
        }}
      />
    </AbsoluteFill>
  );
}

export const silence = defineScene({
  key: "silence",
  version: 1,
  minMs: 1500,
  maxMs: 5000,
  moves: true,
  bare: true,
  description:
    "Almost nothing on screen: one short sentence, a little light, no movement to speak of. For the one moment that must weigh: a death, a doubt, the thought before the end. Once in a video at most.",
  propsSchema: props,
  component: Silence,
  shows: (p) => [p.text],
  defaultProps: { text: "The warnings were there.", on: null },
});
