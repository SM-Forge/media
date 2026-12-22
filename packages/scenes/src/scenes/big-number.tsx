import { z } from "zod";
import { useBrand } from "../brand.js";
import { defineScene } from "../scene.js";
import { Card, Stage, useEnter } from "./common.js";
import { text } from "./text.js";

const props = z.strictObject({
  value: text(12),
  label: text(60),
  sourceNote: text(80),
});

function BigNumber({ value, label, sourceNote }: z.infer<typeof props>) {
  const b = useBrand();
  const e = useEnter(3);
  return (
    <Stage>
      <Card style={{ textAlign: "center" }}>
        <div
          style={{
            fontSize: 220,
            fontWeight: 900,
            color: b.palette.accent,
            transform: `scale(${0.7 + 0.3 * e})`,
          }}
        >
          {value}
        </div>
        <div style={{ fontSize: 56, fontWeight: 600 }}>{label}</div>
        <div style={{ marginTop: 24, fontSize: 30, color: b.palette.muted }}>
          {sourceNote}
        </div>
      </Card>
    </Stage>
  );
}

export const bigNumber = defineScene({
  key: "big-number",
  version: 1,
  minMs: 1500,
  maxMs: 4000,
  description:
    "One large number or short value with a label. Every number needs a source note from the brief.",
  propsSchema: props,
  component: BigNumber,
  defaultProps: {
    value: "73%",
    label: "of developers use Git daily",
    sourceNote: "Placeholder figure for previews",
  },
});
