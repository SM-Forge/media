import { AbsoluteFill } from "remotion";
import { z } from "zod";
import { stacked, useRoom, withClearText } from "../clear.js";
import { fade, useBrand } from "../brand.js";
import { Ground, Shot } from "../finish.js";
import { useLook } from "../look.js";
import { defineScene } from "../scene.js";
import {
  back,
  clamp,
  ease,
  inOut,
  useCues,
  useDuration,
  useT,
} from "../time.js";
import { Backdrop, withClearBackdrop } from "./picture.js";
import { text } from "./text.js";
import {
  AREA,
  cue,
  fitSize,
  Label,
  label,
  SERIF,
  Slam,
  SourceNote,
  Stamp,
  stamp,
  useTypeShadow,
} from "./type.js";

const line = z.strictObject({
  text: text(22),
  on: cue,
  accent: z.boolean().describe("the line that matters most: one, or none"),
});
const props = z.strictObject({
  lines: z.array(line).min(1).max(4),
  style: z
    .enum(["slam", "serif", "typed"])
    .describe(
      "slam: heavy type that hits, for a fact; serif: large italics that rise, for a thought; typed: letter by letter, for a message or a document",
    ),
  backdrop: z.string().min(1).nullable().describe("an image behind it"),
  label,
  stamp,
});

/** The loudest word again, huge and hollow behind the lines, drifting. */
function Echo({ word }: { word: string }) {
  const t = useT();
  const b = useBrand();
  const { ink, sober } = useLook();
  return (
    <AbsoluteFill style={{ overflow: "hidden" }}>
      {[-1, 1].map((way, i) => (
        <div
          key={way}
          style={{
            position: "absolute",
            top: i === 0 ? 60 : 1470,
            left: (i === 0 ? -160 : -420) + way * t * (sober ? 9 : 34),
            whiteSpace: "nowrap",
            fontFamily: b.font,
            fontWeight: 900,
            fontSize: 380,
            lineHeight: 1,
            letterSpacing: "-0.05em",
            color: "transparent",
            WebkitTextStroke: `3px ${fade(ink, 15)}`,
          }}
        >
          {`${word} ${word} ${word}`}
        </div>
      ))}
    </AbsoluteFill>
  );
}

/** The camera's push over the words. */
const ZOOM = 1.07;

/** The sheet a message is typed on. */
function Sheet({ lines }: { lines: number }) {
  const t = useT();
  const { card, onCard, sober } = useLook();
  const p = sober ? ease(t, 0, 0.6) : back(t, 0, 0.4);
  const height = 330 + lines * 150;
  return (
    <div
      style={{
        position: "absolute",
        left: 66,
        top: 850 - height / 2,
        width: 948,
        height,
        borderRadius: 18,
        background: `linear-gradient(${fade(onCard, 9)} 0 74px, transparent 74px), repeating-linear-gradient(transparent 0 73px, ${fade(onCard, 7)} 73px 75px), ${card}`,
        boxShadow: `0 60px 110px ${fade("black", 46)}, 0 10px 24px ${fade("black", 24)}`,
        opacity: Math.min(1, p * 2.5),
        transform: sober
          ? `translateY(${(1 - p) * 60}px)`
          : `translateY(${(1 - p) * 1000}px) rotate(${-1.3 + Math.sin(t) * 0.4}deg)`,
      }}
    />
  );
}

function BigWords({
  lines,
  style,
  backdrop,
  label: tag,
  stamp: mark,
}: z.infer<typeof props>) {
  const t = useT();
  const b = useBrand();
  const look = useLook();
  const shadow = useTypeShadow();
  const duration = useDuration();
  const at = useCues(
    lines.map((l) => l.on),
    (i) => 0.12 + i * 0.4,
  );
  const most = Math.floor(820 / lines.length);
  const room = useRoom(ZOOM);
  // The size each line has, and how far up they stand together.
  const { sizes, shift } = room.clear
    ? stacked(
        room,
        lines.map((l) =>
          style === "serif"
            ? {
                ...{ text: l.text, max: Math.min(most, 250), width: 940 },
                ...{ leading: 1.24, tracking: -0.02, serif: true },
              }
            : {
                ...{ text: l.text.toUpperCase(), max: Math.min(most, 330) },
                ...{ width: 980, leading: 0.94, tracking: -0.05 },
              },
        ),
        { top: AREA.top, bottom: 1355, gap: style === "slam" ? 12 : 26 },
        // Heavy type grows slowly all the time.
        style === "slam" ? 1 + 0.01 * duration : 1,
      )
    : { sizes: [], shift: 0 };
  const typed = room.sides(850, 1300, 128, 948);
  const sheetEdge = room.clear ? typed.left : 128;
  const loud = (lines.find((l) => l.accent) ?? lines.at(-1)!).text;
  return (
    <Shot
      ground={
        backdrop ? (
          <Backdrop visual={backdrop} />
        ) : (
          <>
            <Ground />
            {style === "slam" && <Echo word={loud.toUpperCase()} />}
          </>
        )
      }
      zoom={ZOOM}
      over={
        <>
          <Label value={tag} x={540} y={1300} />
          <Stamp value={mark} y={1180} />
          <SourceNote visuals={[backdrop]} />
        </>
      }
    >
      {style === "typed" && <Sheet lines={lines.length} />}
      <AbsoluteFill
        style={{
          top: 330 + (style === "typed" ? 0 : shift),
          height: 1040,
          justifyContent: "center",
          alignItems: style === "typed" ? "flex-start" : "center",
          padding: style === "typed" ? `0 ${sheetEdge}px` : 0,
          gap: style === "slam" ? 12 : 26,
        }}
      >
        {lines.map((l, i) => {
          const from = at[i]!;
          const colour = l.accent
            ? look.accent
            : style === "typed"
              ? look.onCard
              : look.ink;
          if (style === "slam") {
            const words = l.text.toUpperCase();
            return (
              <Slam
                key={i}
                at={from}
                size={sizes[i] ?? fitSize([words], 980, Math.min(most, 330))}
                style={{ color: colour, textShadow: shadow }}
              >
                {words}
              </Slam>
            );
          }
          if (style === "serif") {
            // Italics of this serif run narrow: about 0.43 em a letter.
            const size =
              sizes[i] ??
              Math.floor(
                Math.min(most, 250, 940 / Math.max(2, l.text.length * 0.43)),
              );
            const p = ease(t, from, look.sober ? 0.9 : 0.55);
            return (
              <div
                key={i}
                style={{
                  overflow: "hidden",
                  padding: "0.08em 0.12em 0.16em",
                  fontSize: size,
                }}
              >
                <div
                  style={{
                    fontFamily: SERIF,
                    fontStyle: "italic",
                    lineHeight: 1,
                    whiteSpace: "nowrap",
                    letterSpacing: "-0.02em",
                    color: colour,
                    textShadow: backdrop ? shadow : undefined,
                    transform: `translateY(${(1 - p) * 118}%) rotate(${(1 - p) * 5}deg)`,
                    opacity: p === 0 ? 0 : 1,
                  }}
                >
                  {l.text}
                </div>
              </div>
            );
          }
          const until = at[i + 1] ?? Infinity;
          const written = clamp(Math.floor((t - from) * 26), 0, l.text.length);
          const writing = t >= from && t < until;
          return (
            <div
              key={i}
              style={{
                fontFamily: b.mono,
                fontWeight: 800,
                fontSize: Math.min(
                  120,
                  (room.clear ? typed.right - typed.left : 820) /
                    (Math.max(...lines.map((o) => o.text.length), 6) * 0.61 +
                      0.6),
                ),
                lineHeight: 1.25,
                whiteSpace: "pre",
                // Accents are chosen for the ground, not for the sheet.
                color: l.accent ? look.alert : colour,
              }}
            >
              {l.text.slice(0, written) || "\u200b"}
              {writing && (
                <span
                  style={{
                    display: "inline-block",
                    width: "0.5em",
                    height: "0.92em",
                    marginLeft: "0.08em",
                    verticalAlign: "-0.1em",
                    background: look.alert,
                    opacity:
                      written < l.text.length || Math.floor(t * 2.5) % 2 === 0
                        ? 1
                        : 0,
                  }}
                />
              )}
            </div>
          );
        })}
      </AbsoluteFill>
      {style === "serif" && (
        <div
          style={{
            position: "absolute",
            left: 540 - 130,
            top: 1300 + shift,
            width: 260 * inOut(t, at.at(-1)! + 0.2, 0.7),
            height: 5,
            borderRadius: 3,
            background: fade(look.accent, 90),
          }}
        />
      )}
    </Shot>
  );
}

export const bigWords = defineScene({
  key: "big-words",
  version: 1,
  minMs: 1000,
  maxMs: 6000,
  bare: true,
  description:
    "The script's own words filling the frame, each line on its word: a hook, a turn, a punchline. A real photo can stand behind. Start the scene on the first of them, or close to it: until then the frame is empty. The captions leave while the same words are up here.",
  propsSchema: props,
  component: BigWords,
  shows: (p) => [p.lines.map((l) => l.text).join(" ")],
  defaultProps: {
    lines: [
      { text: "Nobody", on: null, accent: false },
      { text: "saw it", on: null, accent: false },
      { text: "coming", on: null, accent: true },
    ],
    style: "slam",
    backdrop: null,
    label: null,
    stamp: null,
  },
});

/** V12-36: the picture behind it can be recognised. */
export const bigWords2 = withClearBackdrop(bigWords);

/** V12-98: its words stay clear of what the platforms cut off or cover. */
export const bigWords3 = withClearText(bigWords2);
