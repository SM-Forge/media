import { PictureBox } from "@media/schema";
import { Img } from "remotion";
import { z } from "zod";
import { withClearText } from "../clear.js";
import { fade, useBrand } from "../brand.js";
import { Shot } from "../finish.js";
import { useLook } from "../look.js";
import { defineScene } from "../scene.js";
import { back, clamp, ease, inOut, lerp, useCue, useT } from "../time.js";
import { useVisual } from "../visuals.js";
import { widthInEm } from "./type.js";
import { AREA, cue, Label, label, SourceNote, Stamp, stamp } from "./type.js";

const props = z.strictObject({
  visual: z
    .string()
    .min(1)
    .describe("a page, or of a photo of a newspaper or document"),
  marks: z
    .array(PictureBox)
    .min(1)
    .max(4)
    .nullable()
    .describe(
      "what to highlight, line by line, from 0 to 1 of the picture's sides; left out: the words the page was captured for",
    ),
  on: cue,
  label,
  stamp,
});

const WIDTH = 972;
const BAR = 70;
/** As close as a page can come before the ends of its lines leave the window: into its margins only. */
const MARGINS = 1.05;
/** Seconds to go over the whole quote with the highlighter. */
const MARKING = 0.9;

function Page({
  visual: id,
  marks,
  on,
  label: tag,
  stamp: mark,
  whole = false,
}: z.infer<typeof props> & {
  /** A web page keeps its lines whole, and its other words step back (V12-36). */
  whole?: boolean;
}) {
  const t = useT();
  const b = useBrand();
  const look = useLook();
  const visual = useVisual(id);
  const at = useCue(on, 0.9);
  const web = !visual || visual.kind === "page";
  const lines = marks ?? visual?.highlights ?? [];
  const bar = web ? BAR : 0;
  const viewH = AREA.bottom - AREA.top - bar;
  const natural = visual ? (WIDTH * visual.height) / visual.width : viewH;
  const first = lines[0];
  // The box around everything to highlight.
  const box = first && {
    left: Math.min(...lines.map((l) => l.x)),
    right: Math.max(...lines.map((l) => l.x + l.width)),
    top: Math.min(...lines.map((l) => l.y)),
    bottom: Math.max(...lines.map((l) => l.y + l.height)),
  };
  const near = box
    ? clamp(
        0.9 / (box.right - box.left),
        1,
        web ? (whole ? MARGINS : 1.4) : 2.1,
      )
    : 1.06;
  const p = inOut(t, Math.max(0.15, at - 0.75), 0.75);
  const zoom = lerp(1, near, p) * (1 + 0.008 * t);
  const aside = whole && web && box ? ease(t, at - 0.1, 0.5) : 0;
  const w = WIDTH * zoom;
  const h = natural * zoom;
  const place = (centre: number, size: number, view: number, rest: number) =>
    clamp(view * rest - centre * size, Math.min(0, view - size), 0);
  const x = place(box ? (box.left + box.right) / 2 : 0.5, w, WIDTH, 0.5);
  const target = box ? (box.top + box.bottom) / 2 : 0.3;
  // It scrolls the last stretch only: a page that flies by says nothing.
  const start = web ? Math.max(0.12, target - (viewH * 0.95) / natural) : 0.2;
  const y = lerp(
    place(start, h, viewH, 0.42),
    place(target, h, viewH, 0.42),
    p,
  );
  // The label never lies on the words it is about.
  const wordsEnd = box
    ? place(target, natural * near, viewH, 0.42) + box.bottom * natural * near
    : 0;
  const labelY =
    whole && wordsEnd > viewH - 150 ? AREA.top + bar + 70 : AREA.bottom - 60;
  const enter = look.sober ? ease(t, 0, 0.6) : back(t, 0, 0.4);
  const total = lines.reduce((n, l) => n + l.width, 0);
  const each = lines.map((l, i) => {
    const before = lines.slice(0, i).reduce((n, o) => n + o.width, 0);
    return {
      l,
      from: at + (MARKING * before) / Math.max(total, 0.01),
      for: Math.max(0.12, (MARKING * l.width) / Math.max(total, 0.01)),
    };
  });
  const address = visual
    ? visual.source.replace(/^https:\/\/(www\.)?/, "").replace(/\/$/, "")
    : "example.org/the-page";
  const shown =
    widthInEm(address, 0) > 28 ? `${address.slice(0, 42)}…` : address;
  return (
    <Shot
      zoom={1.02}
      over={
        <>
          <Label value={tag} x={540} y={labelY} rotate={-2.5} />
          <Stamp value={mark} y={1120} />
          <SourceNote visuals={[id]} />
        </>
      }
    >
      <div
        style={{
          position: "absolute",
          left: (1080 - WIDTH) / 2,
          top: AREA.top,
          width: WIDTH,
          height: viewH + bar,
          borderRadius: web ? 30 : 6,
          overflow: "hidden",
          background: look.card,
          boxShadow: `0 60px 110px ${fade("black", 46)}, 0 10px 24px ${fade("black", 24)}, 0 0 0 2px ${fade(look.ink, 14)}`,
          opacity: Math.min(1, enter * 2.5),
          transform: look.sober
            ? `translateY(${(1 - enter) * 60}px)`
            : `perspective(2200px) translateY(${(1 - enter) * 1100}px) rotateX(${lerp(3.2, 0.4, p)}deg) rotateY(${lerp(-3.4, 1.6, p) + Math.sin(t * 0.8) * 0.5}deg) rotateZ(${web ? 0.6 : -1.1}deg)`,
        }}
      >
        {web && (
          <div
            style={{
              height: BAR,
              background: `color-mix(in srgb, ${look.onCard} 9%, ${look.card})`,
              display: "flex",
              alignItems: "center",
              gap: 12,
              padding: "0 26px",
              fontFamily: b.mono,
              fontSize: 25,
              color: look.onCard,
            }}
          >
            {[0, 1, 2].map((k) => (
              <i
                key={k}
                style={{
                  width: 17,
                  height: 17,
                  borderRadius: 9,
                  background: fade(look.onCard, 24),
                }}
              />
            ))}
            <span
              data-fine-print=""
              style={{
                marginLeft: 12,
                flex: 1,
                background: look.card,
                borderRadius: 14,
                padding: "8px 20px",
                whiteSpace: "nowrap",
                overflow: "hidden",
              }}
            >
              {shown}
            </span>
          </div>
        )}
        <div
          style={{ position: "relative", height: viewH, overflow: "hidden" }}
        >
          <div
            style={{
              position: "absolute",
              left: x,
              top: y,
              width: w,
              height: h,
            }}
          >
            {visual ? (
              <Img
                src={visual.url}
                style={{ width: "100%", height: "100%", display: "block" }}
              />
            ) : (
              <ExampleText />
            )}
            {aside > 0 &&
              // Above and below the words it is about.
              [
                { top: 0, bottom: 1 - box!.top + 0.006, to: "top" },
                { top: box!.bottom + 0.006, bottom: 0, to: "bottom" },
              ].map(({ top, bottom, to }) => (
                <div
                  key={to}
                  data-aside=""
                  style={{
                    position: "absolute",
                    left: 0,
                    right: 0,
                    top: `${top * 100}%`,
                    bottom: `${bottom * 100}%`,
                    background: `linear-gradient(to ${to}, transparent, ${fade("black", 34)} 60px)`,
                    opacity: aside,
                  }}
                />
              ))}
            {each.map(({ l, from, for: d }, i) => {
              const drawn = ease(t, from, d);
              const pad = l.height * 0.14;
              return (
                <div
                  key={i}
                  data-mark=""
                  style={{
                    position: "absolute",
                    left: `${l.x * 100 - 0.6}%`,
                    top: `${(l.y - pad) * 100}%`,
                    width: `${(l.width * 100 + 1.2) * drawn}%`,
                    height: `${(l.height + pad * 2) * 100}%`,
                    opacity: drawn === 0 ? 0 : 1,
                  }}
                >
                  {/* Ink on a white page, light on a dark one: the words stay sharp on both. */}
                  {(["multiply", "screen"] as const).map((blend) => (
                    <div
                      key={blend}
                      style={{
                        position: "absolute",
                        inset: 0,
                        borderRadius: "6px 9px 7px 5px",
                        background:
                          blend === "multiply"
                            ? look.marker
                            : fade(look.marker, 24),
                        mixBlendMode: blend,
                      }}
                    />
                  ))}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </Shot>
  );
}

/** Lines of a page, where there is no page to show. */
function ExampleText() {
  const { onCard } = useLook();
  return (
    <div style={{ padding: 60 }}>
      {[62, 96, 90, 94, 40, 92, 97, 88, 95, 52].map((w, i) => (
        <div
          key={i}
          style={{
            width: `${w}%`,
            height: i === 0 ? 54 : 26,
            marginBottom: i === 0 ? 60 : 34,
            borderRadius: 8,
            background: fade(onCard, i === 0 ? 72 : 26),
          }}
        />
      ))}
    </div>
  );
}

export const page = defineScene({
  key: "page",
  version: 1,
  minMs: 2000,
  maxMs: 9000,
  real: true,
  description:
    "The proof: the real web page, newspaper or document, that scrolls to the words and highlights them line by line as the voice says what they mean.",
  propsSchema: props,
  component: Page,
  defaultProps: {
    visual: "example",
    marks: [
      { x: 0.06, y: 0.302, width: 0.84, height: 0.026 },
      { x: 0.06, y: 0.361, width: 0.36, height: 0.026 },
    ],
    on: null,
    label: null,
    stamp: null,
  },
});

/** V12-36: the lines of a web page stay whole, and what is around the words steps back. */
export const page2 = defineScene({
  ...page,
  version: 2,
  component: (p) => <Page {...p} whole />,
});

/** V12-98: its words stay clear of what the platforms cut off or cover. */
export const page3 = withClearText(page2);
