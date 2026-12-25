import { z } from "zod";
import { useBrand } from "../brand.js";
import { defineScene } from "../scene.js";
import { Stage, useEnter } from "./common.js";
import { text } from "./text.js";

const props = z.strictObject({
  title: text(60),
  subtitle: text(80).nullable(),
});

function TitleCard({ title, subtitle }: z.infer<typeof props>) {
  const b = useBrand();
  const grow = useEnter();
  const e = useEnter(4);
  return (
    <Stage>
      <div style={{ textAlign: "center" }}>
        <div
          style={{
            fontSize: 112,
            fontWeight: 800,
            lineHeight: 1.05,
            letterSpacing: -2,
            transform: `scale(${0.9 + 0.1 * grow})`,
          }}
        >
          {title}
        </div>
        {subtitle && (
          <div
            style={{
              marginTop: 40,
              fontSize: 52,
              color: b.palette.muted,
              opacity: e,
            }}
          >
            {subtitle}
          </div>
        )}
      </div>
    </Stage>
  );
}

export const titleCard = defineScene({
  key: "title-card",
  version: 1,
  minMs: 1500,
  maxMs: 4000,
  retired: true,
  description: "Opening title with an optional subtitle. Use for the hook.",
  propsSchema: props,
  component: TitleCard,
  defaultProps: {
    title: "Stop writing git commands twice",
    subtitle: "Three aliases that save you hours",
  },
});
