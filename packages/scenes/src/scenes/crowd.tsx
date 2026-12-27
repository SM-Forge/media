import { useMemo } from "react";
import { random } from "remotion";
import { z } from "zod";
import { inLines, largest, sized, useRoom, withClearText } from "../clear.js";
import { fade, useBrand } from "../brand.js";
import { GLYPHS } from "../glyphs.js";
import { Shot } from "../finish.js";
import { useLook } from "../look.js";
import { defineScene } from "../scene.js";
import {
  back,
  ease,
  inOut,
  lerp,
  useCue,
  useDuration,
  useSeed,
  useT,
} from "../time.js";
import { glyph } from "./parts.js";
import { text } from "./text.js";
import {
  AREA,
  cue,
  fitSize,
  Label,
  label,
  Slam,
  source,
  SourceNote,
  Stamp,
  stamp,
  useTypeShadow,
} from "./type.js";

const props = z.strictObject({
  marks: z
    .number()
    .int()
    .min(5)
    .max(1000)
    .describe("how many marks: one for each, or one for so many (see `each`)"),
  mark: glyph,
  title: text(20).describe('the amount in words: "21 people"'),
  on: cue.describe("the word on which the crowd is complete"),
  each: text(40)
    .nullable()
    .describe(
      'what one mark stands for when it is more than one: "1 dot = 100 million phones"; left out: one for each',
    ),
  lit: z
    .strictObject({
      marks: z.number().int().min(1).max(1000),
      title: text(20),
      on: cue,
    })
    .nullable()
    .describe("some of them light up and the others fade, on a word"),
  source,
  label,
  stamp,
});

/** The empty places at the end of the last row. */
const spare = (n: number, cols: number) => (cols - (n % cols)) % cols;

/** Where the marks stand: a full grid, and the order they come in, from the middle out. */
function places(n: number, width: number, height: number, seed: string) {
  // Of the few widths that fill the frame, the one whose last row is fullest.
  const ideal = Math.max(1, Math.round(Math.sqrt((n * width) / height)));
  const cols = [0, 1, -1, 2, -2]
    .map((d) => ideal + d)
    .filter((c) => c > 0 && c <= n && Math.abs(c - ideal) <= ideal * 0.25)
    .reduce((best, c) => (spare(n, c) < spare(n, best) ? c : best), ideal);
  const rows = Math.ceil(n / cols);
  const cell = Math.min(width / cols, height / rows);
  const last = n - (rows - 1) * cols;
  return {
    cell,
    list: Array.from({ length: n }, (_, i) => {
      const row = Math.floor(i / cols);
      const inRow = row === rows - 1 ? last : cols;
      const x = ((i % cols) - (inRow - 1) / 2) * cell;
      const y = (row - (rows - 1) / 2) * cell;
      return {
        x,
        y,
        far: Math.hypot(x, y) + random(`${seed}${i}`) * cell * 1.6,
        lean: random(`${seed}lean${i}`) - 0.5,
      };
    }).sort((a, b) => a.far - b.far),
  };
}

/** How many are there as the scene opens. */
const OPENING = 12;

/** One small mark for each, until they fill the screen. */
function Crowd({
  marks,
  mark: shape,
  title,
  on,
  each,
  lit,
  source: from,
  label: tag,
  stamp: hit,
  kept = false,
}: z.infer<typeof props> & {
  /** V12-44: no mark goes over the captions, also while the first ones are close. */
  kept?: boolean;
}) {
  const t = useT();
  const look = useLook();
  const seed = useSeed();
  const shadow = useTypeShadow();
  const duration = useDuration();
  const at = Math.max(0.5, useCue(on, Math.min(1.5, duration * 0.5)));
  const litAt = useCue(lit?.on, at + 1);
  const isLit = lit !== null && t >= litAt;
  const top = AREA.top + 210;
  const width = 1080 - 2 * AREA.side;
  const height = AREA.bottom - top - (each ? 74 : 0) - (tag ? 96 : 0);
  const { cell, list } = useMemo(
    () => places(marks, width, height, seed),
    [marks, width, height, seed],
  );
  // It starts close on a few, and pulls back as the others come.
  const p = inOut(t, 0, at);
  const close = Math.max(1, 0.86 * Math.sqrt(marks / OPENING));
  const zoom = lerp(close, 1, p);
  const count =
    marks ** lerp(Math.min(1, Math.log(OPENING) / Math.log(marks)), 1, p);
  // They come out of a soft edge above the captions, that ends where the last row stands.
  const edge = `linear-gradient(black ${(AREA.bottom - 90 * Math.min(1, zoom - 1)).toFixed(1)}px, transparent ${AREA.bottom + 12}px)`;
  const room = useRoom(1.02);
  const head = isLit ? lit.title : title;
  const broken = room.clear
    ? largest(
        head,
        room.width(950, AREA.top, top) / (1 + 0.01 * duration),
        190,
        176,
        { tracking: -0.05 },
      )
    : { lines: [head], size: fitSize([head], 950, 176) };
  const glow = isLit ? ease(t, litAt, 0.4) : 0;
  return (
    <Shot
      zoom={1.02}
      over={
        <>
          <Label value={tag} x={540} y={AREA.bottom - (each ? 122 : 40)} />
          <Stamp value={hit} y={940} />
          <SourceNote visuals={[]} note={from} />
        </>
      }
    >
      <svg
        width={1080}
        height={1920}
        style={{
          position: "absolute",
          overflow: "visible",
          ...(kept && { maskImage: edge, WebkitMaskImage: edge }),
        }}
      >
        <g
          transform={`translate(540 ${top + height / 2}) scale(${zoom.toFixed(4)})`}
        >
          {list.map((m, i) => {
            if (i >= count) return null;
            const mine = lit !== null && i < lit.marks;
            // How long this one has been there, from how far the count has gone.
            const born =
              look.sober || p >= 1
                ? 1
                : Math.min(1, (count - i) / Math.max(1, marks * 0.03));
            const s = (cell * (mine ? 0.8 + 0.1 * glow : 0.8) * born) / 24;
            const sway = look.sober ? 0 : Math.sin(t * 2.2 + m.lean * 40) * 3;
            return (
              <path
                key={i}
                d={GLYPHS[shape]}
                fillRule="evenodd"
                fill={mine && isLit ? look.accent : look.ink}
                opacity={lit && !mine ? 1 - 0.8 * glow : 1}
                transform={`translate(${m.x.toFixed(1)} ${m.y.toFixed(1)}) rotate(${(sway + m.lean * 5).toFixed(1)}) scale(${s.toFixed(3)}) translate(-12 -12)`}
              />
            );
          })}
        </g>
      </svg>
      {/* The words stay readable while the marks run under them. */}
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: 0,
          height: top - 10,
          background: `linear-gradient(${look.ground} 72%, ${fade(look.ground, 0)})`,
          opacity: 0.94 * p,
        }}
      />
      <div
        style={{ position: "absolute", top: AREA.top - 10, left: 0, right: 0 }}
      >
        <Slam
          key={isLit ? "lit" : "all"}
          at={isLit ? litAt : Math.max(0, at - 0.1)}
          size={broken.size}
          style={{
            color: isLit || !lit ? look.accent : look.ink,
            textShadow: shadow,
          }}
        >
          {inLines(broken.lines)}
        </Slam>
      </div>
      {each && (
        <div
          style={{
            position: "absolute",
            top: AREA.bottom - 52,
            left: 0,
            right: 0,
            textAlign: "center",
            fontSize: room.clear
              ? sized([each], room.width(900, 1340, AREA.bottom), 42, {
                  tracking: -0.02,
                })
              : 42,
            fontWeight: 750,
            letterSpacing: "-0.02em",
            opacity: look.sober ? ease(t, at, 0.5) : back(t, at, 0.3),
          }}
        >
          <Each value={each} />
        </div>
      )}
    </Shot>
  );
}

function Each({ value }: { value: string }) {
  const b = useBrand();
  const look = useLook();
  return (
    <span
      style={{
        background: fade(look.ground, 84),
        color: look.ink,
        padding: "8px 24px",
        borderRadius: 18,
        fontFamily: b.font,
      }}
    >
      {value}
    </span>
  );
}

export const crowd = defineScene({
  key: "crowd",
  version: 1,
  minMs: 1500,
  maxMs: 7000,
  moves: true,
  description:
    "One small mark for each: people, phones, coins, that multiply until they fill the screen, then some of them can light up. For an amount that must be felt, not read. The number of marks is true: one for each, or one for so many, said on screen.",
  propsSchema: props,
  component: Crowd,
  shows: (p) => [
    p.title,
    ...(p.lit ? [{ text: p.lit.title, on: p.lit.on }] : []),
  ],
  defaultProps: {
    marks: 100,
    mark: "person",
    title: "100 people",
    on: null,
    each: null,
    lit: { marks: 21, title: "21 of them", on: null },
    source: null,
    label: null,
    stamp: null,
  },
});

/** V12-44: the marks that come in never cover the captions. */
export const crowd2 = defineScene({
  ...crowd,
  version: 2,
  component: (values: z.infer<typeof props>) => <Crowd {...values} kept />,
});

/** V12-98: its words stay clear of what the platforms cut off or cover. */
export const crowd3 = withClearText(crowd2);
