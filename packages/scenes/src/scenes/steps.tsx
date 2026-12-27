import { AbsoluteFill } from "remotion";
import { z } from "zod";
import { blockFor, useRoom, withClearText, wrapped } from "../clear.js";
import { fade, useBrand } from "../brand.js";
import { Shot } from "../finish.js";
import { useLook } from "../look.js";
import { defineScene } from "../scene.js";
import { back, ease, lerp, useCues, useDuration, useT } from "../time.js";
import { Glyph, Heavy, Inset, visual, wrapSize } from "./parts.js";
import { inTurn, text } from "./text.js";
import { AREA, cue, Slam, SourceNote, useTypeShadow } from "./type.js";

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
/** V12-36: a step can show its real thing. */
const props2 = props.extend({
  steps: z
    .array(
      z.strictObject({
        text: text(44),
        visual: visual.nullable().describe("an image or a logo"),
        on: cue,
      }),
    )
    .min(2)
    .max(5),
});
type Values = Omit<z.infer<typeof props>, "steps"> & {
  steps: { text: string; on: string | null; visual?: string | null }[];
};

function List({ steps, title, at }: Values & { at: number[] }) {
  const t = useT();
  const b = useBrand();
  const look = useLook();
  const pictured = steps.some((s) => s.visual);
  // Under the credits of its pictures.
  const head = AREA.top + (pictured ? 40 : 0);
  const top = head + (title ? 150 : 10);
  const room = (AREA.bottom - top) / steps.length;
  const height = Math.min(pictured ? 290 : 230, room - 26);
  const beside = height * 1.15;
  const free = useRoom(1.05);
  // The number starts at the clear edge; the card goes on under the buttons.
  const heading = free.sides(head, head + 110, 64, 1014);
  const edge = free.clear ? Math.max(64, heading.left - 24) : 64;
  const now = at.findLastIndex((s) => t >= s);
  return (
    <>
      {title && (
        <div
          style={{
            position: "absolute",
            left: heading.left,
            right: 64,
            top: head,
          }}
        >
          <Heavy width={heading.right - heading.left} max={104}>
            {title}
          </Heavy>
        </div>
      )}
      {steps.map((s, i) => {
        const told = i <= now;
        const y = top + room * i + (room - height) / 2;
        // After its number, up to its picture or the buttons; the card being
        // said is a little larger.
        const words = free.clear
          ? Math.min(
              690 - (s.visual ? beside + edge - 64 : 0),
              (free.sides(y, y + height, 0, 948).right - edge - 194) / 1.035 -
                12,
            )
          : s.visual
            ? 690 - beside
            : 690;
        const current = i === now;
        const p = look.sober ? ease(t, at[i]!, 0.5) : back(t, at[i]!, 0.34);
        const lit = current ? p : 0;
        return (
          <div
            key={i}
            style={{
              position: "absolute",
              left: edge,
              width: 1016 - edge,
              top: y,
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
              overflow: "hidden",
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
                  flex: 1,
                  ...(free.clear && { maxWidth: words }),
                  fontSize: free.clear
                    ? wrapped(s.text, words, height - 30, 78, {
                        ...{ leading: 1.06, tracking: -0.035 },
                      })
                    : wrapSize(s.text, words, height - 30, 78),
                  lineHeight: 1.06,
                  letterSpacing: "-0.035em",
                  color: current ? look.onAccent : look.onCard,
                }}
              >
                {s.text}
              </div>
            )}
            {told && s.visual && (
              <Inset
                visual={s.visual}
                style={{
                  width: beside,
                  height: "100%",
                  flexShrink: 0,
                  marginRight: -40,
                }}
              />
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
  const shown = steps[now]!.visual;
  const R = 330;
  const room = useRoom(1.05);
  const block = blockFor(room, steps[now]!.text, {
    ...{ top: 1150, bottom: AREA.bottom, left: 70, right: 1010 },
    ...{ max: 118, leading: 1.02, tracking: -0.045 },
  });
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
          <Heavy
            width={room.width(900, AREA.top, AREA.top + 80)}
            max={76}
            colour={look.dim}
          >
            {title}
          </Heavy>
        </div>
      )}
      {shown && (
        <Inset
          key={now}
          visual={shown}
          style={{
            position: "absolute",
            left: 540 - R,
            top: 790 - R,
            width: 2 * R,
            height: 2 * R,
            borderRadius: "50%",
          }}
        />
      )}
      <svg width={1080} height={1920} style={{ position: "absolute" }}>
        <circle
          cx={540}
          cy={790}
          r={R}
          fill={shown ? fade(look.ground, 46) : fade(look.glow, 30)}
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
            width: block.width,
            textAlign: "center",
            fontFamily: b.font,
            fontWeight: 850,
            fontSize: room.clear
              ? block.size
              : wrapSize(steps[now]!.text, 940, 220, 118),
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
    <Shot
      over={<SourceNote visuals={values.steps.map((s) => s.visual)} solid />}
    >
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
  description:
    "Two to five steps on their words: a list that stacks up, the one being said lit and the ones before ticked; or a countdown, one at a time, with the best last.",
  propsSchema: props,
  component: Steps,
  shows: (p) => [...(p.title ? [p.title] : []), ...inTurn(p.steps)],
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

export const steps2 = defineScene({
  ...steps,
  version: 2,
  insets: true,
  description:
    "Two to five steps on their words, each with the real picture of its thing when there is one: a list that stacks up, the one being said lit and the ones before ticked; or a countdown, one at a time, with the best last.",
  propsSchema: props2,
  defaultProps: {
    ...steps.defaultProps,
    steps: steps.defaultProps.steps.map((s, i) => ({
      ...s,
      visual: i === 1 ? "example" : null,
    })),
  },
});

/** V12-98: its words stay clear of what the platforms cut off or cover. */
export const steps3 = withClearText(steps2);
