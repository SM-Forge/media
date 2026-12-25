import { AbsoluteFill } from "remotion";
import { z } from "zod";
import { fade, useBrand } from "../brand.js";
import { Shot } from "../finish.js";
import { useLook } from "../look.js";
import { defineScene } from "../scene.js";
import { back, ease, lerp, useCues, useDuration, useT } from "../time.js";
import { Glyph, Heavy, wrapSize } from "./parts.js";
import { text } from "./text.js";
import { AREA, cue, Slam, useTypeShadow } from "./type.js";

const props = z.strictObject({
  style: z
    .enum(["list", "countdown"])
    .describe(
      "list: they stack up, for a how-to; countdown: one at a time, 3, 2, 1, the best last",
    ),
  title: text(26).nullable(),
  steps: z
    .array(z.strictObject({ text: text(44), on: cue }))
    .min(2)
    .max(5),
});
type Values = z.infer<typeof props>;

function List({ steps, title, at }: Values & { at: number[] }) {
  const t = useT();
  const b = useBrand();
  const look = useLook();
  const top = AREA.top + (title ? 150 : 10);
  const room = (AREA.bottom - top) / steps.length;
  const height = Math.min(230, room - 26);
  const now = at.findLastIndex((s) => t >= s);
  return (
    <>
      {title && (
        <div
          style={{ position: "absolute", left: 64, right: 64, top: AREA.top }}
        >
          <Heavy width={950} max={104}>
            {title}
          </Heavy>
        </div>
      )}
      {steps.map((s, i) => {
        const told = i <= now;
        const current = i === now;
        const p = look.sober ? ease(t, at[i]!, 0.5) : back(t, at[i]!, 0.34);
        const lit = current ? p : 0;
        return (
          <div
            key={i}
            style={{
              position: "absolute",
              left: 64,
              width: 952,
              top: top + room * i + (room - height) / 2,
              height,
              boxSizing: "border-box",
              borderRadius: 34,
              display: "flex",
              alignItems: "center",
              gap: 34,
              padding: "0 40px 0 30px",
              background: current
                ? `linear-gradient(150deg, color-mix(in srgb, ${look.accent} 84%, ${look.glow}), ${look.accent} 60%)`
                : told
                  ? look.card
                  : "transparent",
              border: told ? "none" : `5px dashed ${fade(look.ink, 26)}`,
              boxShadow: told
                ? `0 ${20 + lit * 20}px ${44 + lit * 30}px ${fade("black", 34)}`
                : "none",
              transform: `translateX(${told && !look.sober ? (1 - p) * -260 : 0}px) scale(${1 + 0.035 * lit})`,
              opacity: told && !current ? 0.9 : 1,
            }}
          >
            <div
              style={{
                width: 130,
                flexShrink: 0,
                display: "grid",
                placeItems: "center",
                fontFamily: b.font,
                fontWeight: 900,
                fontSize: Math.min(150, height * 0.82),
                letterSpacing: "-0.06em",
                lineHeight: 1,
                color: current
                  ? look.onAccent
                  : told
                    ? look.onCard
                    : fade(look.ink, 34),
              }}
            >
              {told && !current ? (
                <Glyph name="check" size={82} colour={look.onCard} />
              ) : (
                i + 1
              )}
            </div>
            {told && (
              <div
                style={{
                  fontFamily: b.font,
                  fontWeight: 800,
                  fontSize: wrapSize(s.text, 690, height - 30, 78),
                  lineHeight: 1.06,
                  letterSpacing: "-0.035em",
                  color: current ? look.onAccent : look.onCard,
                }}
              >
                {s.text}
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}

function Countdown({ steps, title, at }: Values & { at: number[] }) {
  const t = useT();
  const b = useBrand();
  const look = useLook();
  const shadow = useTypeShadow();
  const duration = useDuration();
  const now = Math.max(
    0,
    at.findLastIndex((s) => t >= s),
  );
  const start = at[now]!;
  const left = steps.length - now;
  const until = at[now + 1] ?? duration;
  const full = Math.min(1, (t - start) / Math.max(0.3, until - start));
  const last = left === 1;
  const R = 330;
  return (
    <>
      {title && (
        <div
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: AREA.top,
            display: "grid",
            placeItems: "center",
          }}
        >
          <Heavy width={900} max={76} colour={look.dim}>
            {title}
          </Heavy>
        </div>
      )}
      <svg width={1080} height={1920} style={{ position: "absolute" }}>
        <circle
          cx={540}
          cy={790}
          r={R}
          fill={fade(look.glow, 30)}
          stroke={fade(look.ink, 16)}
          strokeWidth={22}
        />
        <circle
          cx={540}
          cy={790}
          r={R}
          fill="none"
          stroke={look.accent}
          strokeWidth={22}
          strokeLinecap="round"
          pathLength={1}
          strokeDasharray={`${1 - full} 2`}
          opacity={full < 0.995 ? 1 : 0}
          transform="rotate(-90 540 790)"
        />
      </svg>
      <div style={{ position: "absolute", left: 0, right: 0, top: 545 }}>
        <Slam
          key={now}
          at={start}
          size={520}
          style={{
            color: last ? look.accent : look.ink,
            textShadow: shadow,
          }}
        >
          {left}
        </Slam>
      </div>
      <AbsoluteFill
        style={{
          top: 1150,
          height: AREA.bottom - 1150,
          justifyContent: "center",
          alignItems: "center",
        }}
      >
        <div
          key={now}
          style={{
            width: 940,
            textAlign: "center",
            fontFamily: b.font,
            fontWeight: 850,
            fontSize: wrapSize(steps[now]!.text, 940, 220, 118),
            letterSpacing: "-0.045em",
            lineHeight: 1.02,
            color: look.ink,
            textShadow: shadow,
            opacity: ease(t, start + 0.1, 0.2),
            transform: `translateY(${lerp(60, 0, ease(t, start + 0.1, 0.3))}px)`,
          }}
        >
          {steps[now]!.text}
        </div>
      </AbsoluteFill>
    </>
  );
}

function Steps(values: Values) {
  const at = useCues(
    values.steps.map((s) => s.on),
    (i) => i * 0.9,
  );
  at[0] = 0;
  return (
    <Shot>
      {values.style === "list" ? (
        <List {...values} at={at} />
      ) : (
        <Countdown {...values} at={at} />
      )}
    </Shot>
  );
}

export const steps = defineScene({
  key: "steps",
  version: 1,
  minMs: 1800,
  maxMs: 10_000,
  draft: true,
  description:
    "Two to five steps on their words: a list that stacks up, the one being said lit and the ones before ticked; or a countdown, one at a time, with the best last.",
  propsSchema: props,
  component: Steps,
  shows: (p) => [...(p.title ? [p.title] : []), ...p.steps.map((s) => s.text)],
  defaultProps: {
    style: "list",
    title: "Before you click",
    steps: [
      { text: "Read the address", on: null },
      { text: "Close the page", on: null },
      { text: "Type it yourself", on: null },
    ],
  },
});
