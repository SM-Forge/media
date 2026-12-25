import { z } from "zod";
import { useBrand } from "../brand.js";
import { defineScene } from "../scene.js";
import { Stage, useEnter } from "./common.js";
import { text } from "./text.js";

const props = z.strictObject({
  leftLabel: text(20),
  leftText: text(70),
  rightLabel: text(20),
  rightText: text(70),
});

function Column({
  label,
  body,
  accent,
  enter,
}: {
  label: string;
  body: string;
  accent: string;
  enter: number;
}) {
  const b = useBrand();
  return (
    <div
      style={{
        flex: 1,
        background: b.palette.card,
        borderRadius: b.radius,
        padding: 40,
        opacity: enter,
        transform: `translateY(${(1 - enter) * 60}px)`,
        borderTop: `12px solid ${accent}`,
      }}
    >
      <div style={{ fontSize: 40, fontWeight: 800, color: accent }}>
        {label}
      </div>
      <div style={{ fontSize: 44, marginTop: 20, lineHeight: 1.25 }}>
        {body}
      </div>
    </div>
  );
}

function CompareSplit(p: z.infer<typeof props>) {
  const b = useBrand();
  const left = useEnter();
  const right = useEnter(10);
  return (
    <Stage>
      <div style={{ display: "flex", gap: 32, width: "100%" }}>
        <Column
          label={p.leftLabel}
          body={p.leftText}
          accent={b.palette.muted}
          enter={left}
        />
        <Column
          label={p.rightLabel}
          body={p.rightText}
          accent={b.palette.accent}
          enter={right}
        />
      </div>
    </Stage>
  );
}

export const compareSplit = defineScene({
  key: "compare-split",
  version: 1,
  minMs: 2500,
  maxMs: 6000,
  retired: true,
  description: "Two columns compared side by side (before/after, A vs B).",
  propsSchema: props,
  component: CompareSplit,
  defaultProps: {
    leftLabel: "Merge",
    leftText: "Keeps every branch commit, adds a merge commit",
    rightLabel: "Rebase",
    rightText: "Replays your commits on top: a straight line",
  },
});
