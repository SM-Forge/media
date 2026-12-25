import { useCurrentFrame } from "remotion";
import { z } from "zod";
import { useBrand } from "../brand.js";
import { defineScene } from "../scene.js";
import { Card, Stage } from "./common.js";
import { text } from "./text.js";

const props = z.strictObject({ keyword: text(20), line: text(70) });

function CtaEnd({ keyword, line }: z.infer<typeof props>) {
  const b = useBrand();
  const frame = useCurrentFrame();
  const pulse = 1 + 0.04 * Math.sin(frame / 4);
  return (
    <Stage>
      <Card style={{ textAlign: "center" }}>
        <div style={{ fontSize: 44, color: b.palette.muted }}>Comment</div>
        <div
          style={{
            fontSize: 150,
            fontWeight: 900,
            color: b.palette.accent,
            transform: `scale(${pulse})`,
            margin: "20px 0",
          }}
        >
          {keyword}
        </div>
        <div style={{ fontSize: 50, fontWeight: 600 }}>{line}</div>
      </Card>
    </Stage>
  );
}

export const ctaEnd = defineScene({
  key: "cta-end",
  version: 1,
  minMs: 2500,
  maxMs: 5000,
  retired: true,
  description:
    "Closing offer: comment the keyword to get something. Only when the script asks for a keyword.",
  propsSchema: props,
  component: CtaEnd,
  defaultProps: { keyword: "GIT", line: "and get my alias cheat sheet" },
});
