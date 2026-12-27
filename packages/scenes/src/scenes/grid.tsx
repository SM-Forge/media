import { useMemo } from "react";
import { Easing, random } from "remotion";
import { z } from "zod";
import { inLines, largest, useRoom, withClearText } from "../clear.js";
import { fade } from "../brand.js";
import { Shot } from "../finish.js";
import { GLYPHS } from "../glyphs.js";
import { useLook } from "../look.js";
import { defineScene } from "../scene.js";
import {
  back,
  ease,
  lerp,
  shake,
  useCue,
  useCues,
  useSeed,
  useT,
  useDuration,
} from "../time.js";
import { glyph } from "./parts.js";
import { text } from "./text.js";
import {
  AREA,
  cue,
  fitSize,
  Slam,
  source,
  SourceNote,
  Stamp,
  stamp,
  useTypeShadow,
} from "./type.js";

const change = z.strictObject({
  parts: z.number().int().min(1).max(200),
  how: z
    .enum(["light", "break", "fade", "leave"])
    .describe(
      "light: they light up; break: they crack and fall; fade: they go dark; leave: they fly off",
    ),
  title: text(22).nullable().describe("what the title becomes"),
  on: cue,
});
const props = z.strictObject({
  columns: z.number().int().min(1).max(14),
  rows: z.number().int().min(1).max(14),
  part: glyph.describe("the shape of one part; square for a plain block"),
  title: z.strictObject({ text: text(22), on: cue }).nullable(),
  changes: z
    .array(change)
    .min(1)
    .max(3)
    .describe(
      "what happens to some of the parts, one after the other; each part once, so the second change takes parts the first one left",
    ),
  source,
  stamp,
});

/** Seconds: long after any scene is over. */
const NEVER = 1e6;

/** A whole made of parts: on a word some of them light up, break, go dark or leave. */
function Grid({
  columns,
  rows,
  part,
  title,
  changes,
  source: from,
  stamp: mark,
}: z.infer<typeof props>) {
  const t = useT();
  const look = useLook();
  const seed = useSeed();
  const shadow = useTypeShadow();
  const titleAt = useCue(title?.on, 0);
  const at = useCues(
    changes.map((c) => c.on),
    (i) => 0.9 + i * 1.1,
  );
  const n = columns * rows;
  const titled = title !== null || changes.some((c) => c.title);
  const top = AREA.top + (titled ? 210 : 10);
  const width = 1080 - 2 * AREA.side;
  const height = AREA.bottom - top;
  const cell = Math.min(width / columns, height / rows, 330);
  // Which change takes which part: `light` and `fade` go row by row, so a
  // share can be read; the others strike anywhere.
  const taken = useMemo(() => {
    const free = Array.from({ length: n }, (_, i) => i);
    const by = new Map<number, { change: number; turn: number }>();
    changes.forEach((c, k) => {
      const some =
        c.how === "light" || c.how === "fade"
          ? free.slice(0, c.parts)
          : [...free]
              .sort(
                (a, b) => random(`${seed}${k}${a}`) - random(`${seed}${k}${b}`),
              )
              .slice(0, c.parts);
      some.forEach((i, turn) => {
        by.set(i, { change: k, turn: turn / some.length });
        free.splice(free.indexOf(i), 1);
      });
    });
    return by;
  }, [changes, n, seed]);
  const latest = changes.findLastIndex((c, i) => c.title && t >= at[i]!);
  const line =
    latest >= 0
      ? { text: changes[latest]!.title!, at: at[latest]! }
      : title && { text: title.text, at: titleAt };
  const room = useRoom(1.03);
  const duration = useDuration();
  const head = !line
    ? null
    : room.clear
      ? largest(
          line.text,
          room.width(950, AREA.top, top) / (1 + 0.01 * duration),
          196,
          168,
          { tracking: -0.05 },
        )
      : { lines: [line.text], size: fitSize([line.text], 950, 168) };
  const struck = changes.findLastIndex(
    (c, i) => c.how === "break" && t >= at[i]!,
  );
  const lit = changes.findIndex((c) => c.how === "light");
  const lighting = lit < 0 ? 0 : ease(t, at[lit]! + 0.2, 0.5);
  const block = part === "square";
  return (
    <Shot
      zoom={1.03}
      over={
        <>
          <Stamp value={mark} y={940} />
          <SourceNote visuals={[]} note={from} />
        </>
      }
    >
      {line && head && (
        <div style={{ position: "absolute", top: AREA.top, left: 0, right: 0 }}>
          <Slam
            key={latest}
            at={line.at}
            size={head.size}
            style={{
              color: latest >= 0 ? look.accent : look.ink,
              textShadow: shadow,
            }}
          >
            {inLines(head.lines)}
          </Slam>
        </div>
      )}
      <svg
        width={1080}
        height={1920}
        style={{
          position: "absolute",
          overflow: "visible",
          transform:
            struck >= 0 && !look.sober ? shake(t, at[struck]!, 15) : undefined,
        }}
      >
        {Array.from({ length: n }, (_, i) => {
          const x = 540 + ((i % columns) - (columns - 1) / 2) * cell;
          const y =
            top +
            height / 2 +
            (Math.floor(i / columns) - (rows - 1) / 2) * cell;
          const mine = taken.get(i);
          const how = mine && changes[mine.change]!.how;
          const start = mine ? at[mine.change]! + mine.turn * 0.45 : NEVER;
          const p =
            how === "break"
              ? ease(t, start, look.sober ? 1.6 : 0.95, Easing.in(Easing.quad))
              : ease(t, start, 0.35);
          const r = (k: string) => random(`${seed}${k}${i}`) - 0.5;
          const enter = look.sober
            ? ease(t, 0, 0.5)
            : back(t, -0.1 + (i / n) * 0.3, 0.3);
          let [dx, dy, turn, opacity, size] = [0, 0, 0, 1, enter];
          let colour = look.ink;
          // Where the accent is the ink itself (bold), a share still shows.
          if (how !== "light" && t < start) opacity = lerp(1, 0.3, lighting);
          if (how === "light") {
            colour = p > 0 ? look.accent : look.ink;
            size *= 1 + 0.16 * Math.sin(Math.PI * p);
          } else if (how === "fade") opacity = lerp(1, 0.16, p);
          else if (how === "break") {
            dy = p * 1500;
            dx = p * r("x") * 380;
            turn = p * r("turn") * 260;
            colour = p > 0 ? look.alert : look.ink;
          } else if (how === "leave") {
            const go = ease(t, start, 0.9, Easing.in(Easing.cubic));
            dx = go * 1300;
            dy = go * r("y") * 700;
            turn = go * 40;
          }
          const s = (cell * 0.84 * size) / (block ? 19 : 24);
          return (
            <g
              key={i}
              transform={`translate(${(x + dx).toFixed(1)} ${(y + dy).toFixed(1)}) rotate(${turn.toFixed(1)}) scale(${s.toFixed(3)}) translate(-12 -12)`}
              opacity={opacity}
            >
              {/* Its thickness: the part stands off the ground. */}
              <path
                d={GLYPHS[part]}
                fillRule="evenodd"
                fill={`color-mix(in srgb, ${colour} 46%, ${look.side === "dark" ? look.ground : "black"})`}
                transform="translate(0.7 1)"
              />
              <path d={GLYPHS[part]} fillRule="evenodd" fill={colour} />
              {block && (
                <path
                  d="M5 2.5h14A2.5 2.5 0 0 1 21.5 5v2.4H2.5V5A2.5 2.5 0 0 1 5 2.5z"
                  fill={fade("white", 22)}
                />
              )}
            </g>
          );
        })}
      </svg>
    </Shot>
  );
}

export const grid = defineScene({
  key: "grid",
  version: 1,
  minMs: 1800,
  maxMs: 8000,
  description:
    "A whole made of parts: on their words some of them light up, break and fall, go dark or leave. For a share (2 in 3), a loss, a part that fails. Count the parts so that the picture is true.",
  propsSchema: props,
  component: Grid,
  untrue: ({ columns, rows, changes }) => {
    const all = columns * rows;
    const changed = changes.reduce((n, c) => n + c.parts, 0);
    return changed > all
      ? `its changes take ${changed} parts and it has ${all}: each part changes once, so the last ones would not happen`
      : undefined;
  },
  shows: (p) => [
    ...(p.title ? [p.title.text] : []),
    ...p.changes.flatMap((c) => (c.title ? [{ text: c.title, on: c.on }] : [])),
  ],
  defaultProps: {
    columns: 6,
    rows: 6,
    part: "square",
    title: { text: "36 cells", on: null },
    changes: [
      { parts: 24, how: "light", title: "2 in 3", on: null },
      { parts: 5, how: "break", title: null, on: null },
    ],
    source: null,
    stamp: null,
  },
});

/** V12-98: its words stay clear of what the platforms cut off or cover. */
export const grid2 = withClearText(grid);
