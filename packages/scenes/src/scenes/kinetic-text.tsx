import { Fragment } from "react";
import { useCurrentFrame } from "remotion";
import { z } from "zod";
import { defineScene } from "../scene.js";
import { Highlight, Stage, ramp } from "./common.js";
import { text } from "./text.js";

const props = z.strictObject({
  words: text(60),
  emphasis: text(20).nullable(),
});

const bare = (w: string) => w.replace(/\W/g, "");

function KineticText({ words, emphasis }: z.infer<typeof props>) {
  const frame = useCurrentFrame();
  return (
    <Stage>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 24,
          justifyContent: "center",
          fontSize: 104,
          fontWeight: 800,
        }}
      >
        {words.split(/\s+/).map((w, i) => {
          const t = ramp(frame, i * 5, i * 5 + 8);
          const word = (
            <span
              style={{
                opacity: t,
                transform: `translateY(${(1 - t) * 40}px)`,
                display: "inline-block",
              }}
            >
              {w}
            </span>
          );
          return (
            <Fragment key={i}>
              {emphasis && bare(w) === bare(emphasis) ? (
                <Highlight>{word}</Highlight>
              ) : (
                word
              )}
            </Fragment>
          );
        })}
      </div>
    </Stage>
  );
}

export const kineticText = defineScene({
  key: "kinetic-text",
  version: 1,
  minMs: 1500,
  maxMs: 3500,
  retired: true,
  description:
    "A short phrase (≤ 8 words) animating word by word; one word can be emphasised.",
  propsSchema: props,
  component: KineticText,
  defaultProps: { words: "Rebase keeps history clean", emphasis: "clean" },
});
