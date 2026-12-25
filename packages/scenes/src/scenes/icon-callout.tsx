import { z } from "zod";
import { useBrand } from "../brand.js";
import { defineScene } from "../scene.js";
import { Stage, useEnter } from "./common.js";
import { text } from "./text.js";

/** 24 × 24 outline paths, drawn for this library. */
export const ICON_PATHS = {
  bolt: "M13 2 3 14h7l-1 8 10-12h-7z",
  lock: "M6 10V7a6 6 0 0 1 12 0v3h1v12H5V10zm3 0h6V7a3 3 0 0 0-6 0z",
  warning: "M12 2 1 21h22zm-1 7h2v6h-2zm0 8h2v2h-2z",
  check: "M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z",
  clock:
    "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1 5v5.4l4 2.4-.8 1.3L11 13V7z",
  cpu: "M7 7h10v10H7zM9 1v4M15 1v4M9 19v4M15 19v4M1 9h4M1 15h4M19 9h4M19 15h4",
  git: "M21.6 11 13 2.4a1.4 1.4 0 0 0-2 0L9.2 4.2l2.3 2.3a1.7 1.7 0 0 1 2.1 2.1l2.2 2.2a1.7 1.7 0 1 1-1 1l-2.1-2v5.4a1.7 1.7 0 1 1-1.4 0V9.8a1.7 1.7 0 0 1-.9-2.2L8.2 5.3 2.4 11a1.4 1.4 0 0 0 0 2l8.6 8.6a1.4 1.4 0 0 0 2 0l8.6-8.6a1.4 1.4 0 0 0 0-2z",
  search:
    "M10 2a8 8 0 0 1 6.3 12.9l5.4 5.4-1.4 1.4-5.4-5.4A8 8 0 1 1 10 2zm0 2a6 6 0 1 0 0 12 6 6 0 0 0 0-12z",
} as const;
const ICONS = Object.keys(ICON_PATHS) as [
  keyof typeof ICON_PATHS,
  ...(keyof typeof ICON_PATHS)[],
];

const props = z.strictObject({ icon: z.enum(ICONS), text: text(70) });

function IconCallout({ icon, text: line }: z.infer<typeof props>) {
  const b = useBrand();
  const e = useEnter();
  return (
    <Stage>
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 48,
        }}
      >
        <div
          style={{
            width: 300,
            height: 300,
            borderRadius: 80,
            background: b.palette.accentSoft,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            transform: `rotate(${(1 - e) * -20}deg) scale(${e})`,
          }}
        >
          <svg viewBox="0 0 24 24" width="170" height="170">
            <path
              d={ICON_PATHS[icon]}
              fill={b.palette.accent}
              stroke={b.palette.accent}
              strokeWidth={icon === "cpu" ? 1.5 : 0}
            />
          </svg>
        </div>
        <div
          style={{
            fontSize: 66,
            fontWeight: 700,
            textAlign: "center",
            lineHeight: 1.15,
          }}
        >
          {line}
        </div>
      </div>
    </Stage>
  );
}

export const iconCallout = defineScene({
  key: "icon-callout",
  version: 1,
  minMs: 1500,
  maxMs: 4000,
  retired: true,
  description: `One icon (${ICONS.join(", ")}) with a short statement.`,
  propsSchema: props,
  component: IconCallout,
  defaultProps: { icon: "git", text: "Commit small, commit often" },
});
