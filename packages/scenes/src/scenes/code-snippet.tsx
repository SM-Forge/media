import { useCurrentFrame } from "remotion";
import { z } from "zod";
import { useBrand } from "../brand.js";
import { defineScene } from "../scene.js";
import { Card, Stage } from "./common.js";
import { text } from "./text.js";

const props = z
  .strictObject({
    language: z.enum(["bash", "js", "ts", "python", "json", "text"]),
    code: text(400),
    caption: text(60).nullable(),
  })
  .refine(
    (p) => p.code.split("\n").length <= 8,
    "code must be at most 8 lines",
  );

/** Characters typed per frame. */
const TYPING_SPEED = 2.2;

function CodeSnippet({ language, code, caption }: z.infer<typeof props>) {
  const b = useBrand();
  const frame = useCurrentFrame();
  const shown = code.slice(0, Math.floor(frame * TYPING_SPEED));
  return (
    <Stage>
      <Card style={{ background: b.palette.fg, color: b.palette.card }}>
        <div style={{ display: "flex", gap: 14, marginBottom: 28 }}>
          {[b.palette.warn, b.palette.accentSoft, b.palette.accent].map(
            (c, i) => (
              <div
                key={i}
                style={{
                  width: 22,
                  height: 22,
                  borderRadius: 11,
                  background: c,
                }}
              />
            ),
          )}
          <div
            style={{
              marginLeft: "auto",
              fontSize: 28,
              color: b.palette.muted,
            }}
          >
            {language}
          </div>
        </div>
        <pre
          style={{
            fontFamily: b.mono,
            fontSize: 40,
            lineHeight: 1.45,
            margin: 0,
            whiteSpace: "pre-wrap",
            minHeight: 300,
          }}
        >
          {shown}
        </pre>
      </Card>
      {caption && (
        <div style={{ marginTop: 40, fontSize: 46, fontWeight: 600 }}>
          {caption}
        </div>
      )}
    </Stage>
  );
}

export const codeSnippet = defineScene({
  key: "code-snippet",
  version: 1,
  minMs: 3000,
  maxMs: 6000,
  moves: true,
  description:
    "A short code or terminal snippet (≤ 8 lines) typed on screen, with an optional caption.",
  itself: true,
  propsSchema: props,
  component: CodeSnippet,
  defaultProps: {
    language: "bash",
    code: "git config --global alias.st status\ngit st",
    caption: "One alias, every day",
  },
});
