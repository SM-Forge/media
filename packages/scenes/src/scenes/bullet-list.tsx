import { useCurrentFrame, useVideoConfig } from "remotion";
import { z } from "zod";
import { useBrand } from "../brand.js";
import { defineScene } from "../scene.js";
import { Card, Stage, ramp } from "./common.js";
import { text } from "./text.js";

const props = z.strictObject({
  heading: text(50),
  items: z.array(text(50)).min(2).max(4),
});

function BulletList({ heading, items }: z.infer<typeof props>) {
  const b = useBrand();
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return (
    <Stage>
      <Card>
        <div style={{ fontSize: 64, fontWeight: 800, marginBottom: 32 }}>
          {heading}
        </div>
        {items.map((item, i) => {
          const t = ramp(
            frame,
            fps * 0.4 + i * fps * 0.5,
            fps * 0.7 + i * fps * 0.5,
          );
          return (
            <div
              key={i}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 24,
                fontSize: 50,
                margin: "22px 0",
                opacity: t,
                transform: `translateX(${(1 - t) * -60}px)`,
              }}
            >
              <div
                style={{
                  width: 22,
                  height: 22,
                  flex: "none",
                  borderRadius: 11,
                  background: b.palette.accent,
                }}
              />
              {item}
            </div>
          );
        })}
      </Card>
    </Stage>
  );
}

export const bulletList = defineScene({
  key: "bullet-list",
  version: 1,
  minMs: 3000,
  maxMs: 6000,
  retired: true,
  description:
    "A heading and 2 to 4 short bullet points that appear one by one.",
  propsSchema: props,
  component: BulletList,
  defaultProps: {
    heading: "Before you push",
    items: ["Run the tests", "Rebase on main", "Write a clear message"],
  },
});
