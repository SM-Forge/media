import { MAC_TERMINAL } from "@media/schema";
import { useCurrentFrame } from "remotion";
import { z } from "zod";
import { RestOfWord, withClearText } from "../clear.js";
import { fade, useBrand } from "../brand.js";
import { defineScene } from "../scene.js";
import { Stage, useEnter, useStageRoom, useWindowPadding } from "./common.js";
import { text } from "./text.js";

const line = z.strictObject({
  kind: z.enum(["command", "output"]),
  text: z.string().max(80),
});

const props = z
  .strictObject({
    /** The folder shown in the prompt (`➜  my-app`). */
    folder: text(30),
    /** The git branch in the prompt, or none outside a repository. */
    branch: z.string().max(30).nullable(),
    lines: z.array(line).min(1).max(10),
    caption: text(60).nullable(),
  })
  .refine(
    (p) => p.lines[0]!.kind === "command",
    "the first line must be a command",
  )
  .refine(
    (p) => p.lines.reduce((n, l) => n + l.text.length, 0) <= 400,
    "the lines must hold at most 400 characters",
  );
type Props = z.infer<typeof props>;

/** Characters typed per frame, and the beat before a command's output. */
const TYPING_SPEED = 1.6;
const RUN_FRAMES = 8;
const BLINK_FRAMES = 16;

/**
 * The zsh prompt's ➜, drawn rather than typed: monospace fonts rarely have
 * the glyph, and the fallback font differs from one machine to the next.
 * One character wide, so the prompt keeps its columns.
 */
function PromptArrow({ colour }: { colour: string }) {
  return (
    <svg
      data-prompt-arrow=""
      aria-hidden="true"
      viewBox="0 0 10 10"
      style={{ width: "1ch", height: "1ch", verticalAlign: "-0.04em" }}
    >
      <path d="M0 3.5h5V0.6L10 5 5 9.4V6.5H0z" fill={colour} />
    </svg>
  );
}

/** When each line starts and is complete, in frames from the scene's start. */
export function terminalTimeline(lines: Props["lines"]) {
  let at = 10;
  return lines.map((l, i) => {
    // A beat after a command's output, before the next command is typed.
    if (l.kind === "command" && lines[i - 1]?.kind === "output")
      at += RUN_FRAMES;
    const start = at;
    at += l.kind === "command" ? Math.ceil(l.text.length / TYPING_SPEED) : 0;
    const done = at;
    // After a command, a beat while it runs; output lines appear together.
    if (l.kind === "command") at += RUN_FRAMES;
    return { start, done };
  });
}

function Terminal({ folder, branch, lines, caption }: Props) {
  const b = useBrand();
  const t = MAC_TERMINAL;
  const frame = useCurrentFrame();
  const e = useEnter();
  const beside = useWindowPadding(36);
  const room = useStageRoom();
  const timeline = terminalTimeline(lines);
  const typing = timeline.findIndex(
    (s, i) =>
      lines[i]!.kind === "command" && frame >= s.start && frame < s.done,
  );
  const cursorOn = Math.floor(frame / BLINK_FRAMES) % 2 === 0 || typing >= 0;
  const prompt = (
    <>
      <PromptArrow colour={t.arrow} />{" "}
      <span style={{ color: t.folder, fontWeight: 700 }}> {folder}</span>
      {branch && (
        <>
          <span style={{ color: t.gitLabel }}> git:(</span>
          <span style={{ color: t.branch }}>{branch}</span>
          <span style={{ color: t.gitLabel }}>)</span>
        </>
      )}{" "}
    </>
  );
  const cursor = (
    <span
      style={{
        display: "inline-block",
        width: "0.6em",
        height: "1.1em",
        verticalAlign: "text-bottom",
        background: cursorOn ? t.cursor : "transparent",
      }}
    />
  );
  const shown = lines.flatMap((l, i) => {
    const s = timeline[i]!;
    if (frame < s.start) return [];
    if (l.kind === "output")
      return [
        <div key={i} style={{ color: t.muted, whiteSpace: "pre-wrap" }}>
          {l.text || " "}
        </div>,
      ];
    const count = Math.floor((frame - s.start) * TYPING_SPEED);
    return [
      <div key={i} style={{ whiteSpace: "pre-wrap" }}>
        {prompt}
        <span style={{ color: t.text }}>{l.text.slice(0, count)}</span>
        {i === typing &&
          (room.clear ? (
            // Out of the line, so that it does not part the word.
            <span style={{ position: "absolute" }}>{cursor}</span>
          ) : (
            cursor
          ))}
        <RestOfWord text={l.text} typed={count} />
      </div>,
    ];
  });
  // Once every command has run, a fresh prompt waits with the cursor.
  const last = timeline.at(-1)!;
  const idle =
    frame >= last.done + (lines.at(-1)!.kind === "command" ? RUN_FRAMES : 0);
  return (
    <Stage>
      <div
        style={{
          width: "100%",
          background: t.window,
          border: `2px solid ${t.border}`,
          borderRadius: 22,
          overflow: "hidden",
          boxShadow: `0 30px 80px ${fade(b.palette.fg, 30)}`,
          transform: `translateY(${(1 - e) * 60}px)`,
          opacity: e,
        }}
      >
        <div
          style={{
            position: "relative",
            height: 64,
            background: t.titleBar,
            borderBottom: `2px solid ${t.border}`,
            display: "flex",
            alignItems: "center",
            padding: "0 26px",
            paddingLeft: beside.paddingLeft ?? 26,
            gap: 16,
          }}
        >
          {[t.close, t.minimise, t.zoom].map((c, i) => (
            <div
              key={i}
              style={{ width: 24, height: 24, borderRadius: 12, background: c }}
            />
          ))}
          <div
            data-fine-print=""
            style={{
              position: "absolute",
              inset: 0,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontFamily: b.font,
              fontSize: 26,
              fontWeight: 600,
              color: t.title,
            }}
          >
            {folder} — zsh
          </div>
        </div>
        <div
          style={{
            padding: "34px 36px 40px",
            ...beside,
            fontFamily: b.mono,
            // A command stays on its line.
            fontSize: room.clear ? 30 : 34,
            lineHeight: 1.5,
            color: t.text,
            minHeight: 360,
          }}
        >
          {shown}
          {idle && (
            <div style={{ whiteSpace: "pre-wrap" }}>
              {prompt}
              {cursor}
            </div>
          )}
        </div>
      </div>
      {caption && (
        <div
          style={{
            marginTop: 44,
            fontSize: 46,
            fontWeight: 600,
            textAlign: "center",
            ...(room.clear && {
              width: room.width(900, 1000, 1400),
              textWrap: "balance",
            }),
          }}
        >
          {caption}
        </div>
      )}
    </Stage>
  );
}

export const terminal = defineScene({
  key: "terminal",
  version: 1,
  minMs: 3000,
  maxMs: 8000,
  moves: true,
  description:
    "A real-looking terminal window (macOS, zsh prompt with folder and git branch): commands typed one by one, each followed by its output. Use it for shell commands and their results; use code-snippet for source code.",
  itself: true,
  propsSchema: props,
  component: Terminal,
  defaultProps: {
    folder: "my-app",
    branch: "main",
    lines: [
      { kind: "command", text: "git config --global alias.st status" },
      { kind: "command", text: "git st" },
      { kind: "output", text: "On branch main" },
      {
        kind: "output",
        text: "nothing to commit, working tree clean",
      },
    ],
    caption: "Two letters instead of six",
  },
});

/** V12-98: its words stay clear of what the platforms cut off or cover. */
export const terminal2 = withClearText(terminal);
