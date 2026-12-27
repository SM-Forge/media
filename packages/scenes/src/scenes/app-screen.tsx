import type { ReactNode } from "react";
import { AbsoluteFill, Img } from "remotion";
import { z } from "zod";
import { sized, useRoom, withClearText, wrapped } from "../clear.js";
import { fade, useBrand } from "../brand.js";
import { Shot } from "../finish.js";
import { useLook } from "../look.js";
import { defineScene } from "../scene.js";
import {
  back,
  clamp,
  ease,
  inOut,
  lerp,
  useCue,
  useDuration,
  useT,
} from "../time.js";
import { useVisual } from "../visuals.js";
import { Placeholder } from "./picture.js";
import {
  Caret,
  Glyph,
  glyph,
  Heavy,
  Sheet,
  visual,
  wrapSize,
} from "./parts.js";
import { text } from "./text.js";
import { AREA, cue, Label, label, SourceNote } from "./type.js";

const props = z.strictObject({
  style: z
    .enum(["button", "search", "notification", "screen"])
    .describe(
      "button: a big button is pressed on the word; search: the text is typed, then the results come; notification: it drops on a locked phone; screen: a real picture of an app, tapped on the word",
    ),
  text: text(40).describe(
    "what the button says, what is searched, or the notification's title; for a screen, what the app is",
  ),
  details: z
    .array(text(44))
    .max(3)
    .describe(
      "button: what happens then (one); search: the results; notification: its message (one)",
    ),
  icon: glyph.nullable().describe("the app's icon"),
  visual: visual.nullable().describe("screen: the picture of the app"),
  tap: z
    .strictObject({
      x: z.number().min(0).max(1),
      y: z.number().min(0).max(1),
    })
    .nullable()
    .describe("screen: where the finger taps, from 0 to 1 of the picture"),
  on: cue,
  label,
});
type Values = z.infer<typeof props> & { at: number };

/** The pointer: it arrives, presses, and rests. */
function Pointer({ x, y, at }: { x: number; y: number; at: number }) {
  const t = useT();
  const look = useLook();
  const p = inOut(t, Math.max(0, at - 0.6), Math.min(0.55, at));
  const press = ease(t, at, 0.08) - ease(t, at + 0.12, 0.2);
  return (
    <>
      <div
        style={{
          position: "absolute",
          left: x,
          top: y,
          width: lerp(40, 380, ease(t, at, 0.5)),
          aspectRatio: 1,
          transform: "translate(-50%, -50%)",
          borderRadius: "50%",
          border: `9px solid ${look.accent}`,
          opacity: t < at ? 0 : 1 - ease(t, at, 0.5),
        }}
      />
      <svg
        viewBox="0 0 24 24"
        width={150}
        height={150}
        style={{
          position: "absolute",
          left: x + (1 - p) * 330 - 24,
          top: y + (1 - p) * 380 - 14,
          transform: `scale(${1 - press * 0.16})`,
          transformOrigin: "20% 10%",
          filter: `drop-shadow(0 12px 16px ${fade("black", 50)})`,
        }}
      >
        <path
          d="M4 2l15.5 9.2-6.7 1.5 3.9 7.3-3.2 1.7-3.9-7.4L4.9 19z"
          fill={look.card}
          stroke={look.onCard}
          strokeWidth={1.3}
          strokeLinejoin="round"
        />
      </svg>
    </>
  );
}

function Button({ text: line, details, icon, at }: Values) {
  const t = useT();
  const b = useBrand();
  const look = useLook();
  const press = ease(t, at, 0.07) - ease(t, at + 0.12, 0.22);
  const enter = look.sober ? ease(t, 0, 0.5) : back(t, 0, 0.36);
  const height = 260;
  const after = details[0];
  const room = useRoom(1.05);
  // Its words end above the buttons, so they keep their size.
  const top = room.clear ? Math.min(700, room.buttons - height + 10) : 700;
  const wide = room.width(900, top, top + height * 0.7);
  const said = after
    ? wrapped(after, room.width(820, 1000, 1200) - 106, 170, 68, {
        ...{ leading: 1.08, tracking: -0.03 },
      })
    : 0;
  const done = look.sober ? ease(t, at + 0.25, 0.4) : back(t, at + 0.25, 0.36);
  return (
    <>
      <div
        style={{
          position: "absolute",
          left: 90,
          width: 900,
          top,
          height,
          transform: `translateY(${press * 22}px) scale(${lerp(0.8, 1, enter)})`,
          borderRadius: height / 2,
          background: `linear-gradient(${`color-mix(in srgb, ${look.accent} 76%, ${look.glow})`}, ${look.accent} 60%)`,
          boxShadow: `0 ${28 * (1 - press)}px 0 color-mix(in srgb, ${look.accent} 62%, black), 0 ${70 - press * 40}px 90px ${fade("black", 42)}, inset 0 5px 0 ${fade("white", 45)}`,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          gap: 34,
        }}
      >
        {icon && <Glyph name={icon} size={120} colour={look.onAccent} />}
        <Heavy
          width={
            room.clear
              ? Math.min(icon ? 600 : 760, wide - (icon ? 154 : 0))
              : icon
                ? 600
                : 760
          }
          max={136}
          colour={look.onAccent}
        >
          {line}
        </Heavy>
      </div>
      {after && t > at + 0.25 && (
        <Sheet
          style={{
            position: "absolute",
            left: 130,
            width: 820,
            top: 1090 - (700 - top),
            minHeight: 170,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 28,
            padding: "30px 40px",
            transform: `translateY(${(1 - done) * 120}px)`,
            opacity: Math.min(1, done * 2),
          }}
        >
          <Glyph name="check" size={78} colour={look.onCard} />
          <span
            style={{
              fontFamily: b.font,
              fontWeight: 800,
              letterSpacing: "-0.03em",
              lineHeight: 1.08,
              ...(room.clear && {
                maxWidth: room.width(820, 1000, 1200) - 106,
              }),
              fontSize: room.clear ? said : wrapSize(after, 600, 140, 68),
            }}
          >
            {after}
          </span>
        </Sheet>
      )}
      <Pointer x={690} y={top + height * 0.62} at={at} />
    </>
  );
}

function Search({ text: line, details, at }: Values) {
  const t = useT();
  const b = useBrand();
  const look = useLook();
  const typing = clamp(at - 0.15, 0.3, 1.8);
  const from = Math.max(0.1, at - 0.15 - typing);
  const n = Math.round(line.length * clamp((t - from) / typing, 0, 1));
  const lift = inOut(t, at, 0.4) * (details.length > 0 ? 1 : 0);
  const top = lerp(720, 420, lift);
  const room = useRoom(1.05);
  const type = { tracking: -0.03 };
  const size = room.clear
    ? sized([line], room.sides(720, 896, 224, 914).right - 230, 76, type)
    : wrapSize(line, 690, 90, 76, { em: 0.55 });
  return (
    <>
      <Sheet
        style={{
          position: "absolute",
          left: 60,
          width: 960,
          top,
          height: 176,
          borderRadius: 88,
          display: "flex",
          alignItems: "center",
          gap: 30,
          padding: "0 50px",
          boxShadow: `0 40px 80px ${fade("black", 40)}, 0 0 0 7px ${fade(look.accent, 70)}`,
        }}
      >
        <svg viewBox="0 0 24 24" width={84} height={84}>
          <circle
            cx={10}
            cy={10}
            r={6.6}
            fill="none"
            stroke={look.onCard}
            strokeWidth={2.6}
          />
          <path
            d="M15.2 15.2 21 21"
            stroke={look.onCard}
            strokeWidth={3}
            strokeLinecap="round"
          />
        </svg>
        <div
          style={{
            fontFamily: b.font,
            fontWeight: 700,
            fontSize: size,
            letterSpacing: "-0.03em",
            whiteSpace: "pre",
          }}
        >
          {line.slice(0, n)}
          <Caret height={size} colour={look.onCard} />
        </div>
      </Sheet>
      {details.map((d, i) => {
        const start = at + 0.25 + i * 0.16;
        if (t < start) return null;
        const p = look.sober ? ease(t, start, 0.35) : back(t, start, 0.32);
        const row = 670 + i * 230;
        const words = room.sides(row, row + 150, 126, 946);
        return (
          <Sheet
            key={i}
            style={{
              position: "absolute",
              left: 80,
              width: 920,
              top: row,
              height: 200,
              padding: `0 46px 0 ${words.left - 80}px`,
              display: "flex",
              flexDirection: "column",
              justifyContent: "center",
              gap: 16,
              transform: `translateY(${(1 - p) * 140}px)`,
              opacity: Math.min(1, p * 2),
            }}
          >
            <div
              style={{
                fontFamily: b.font,
                fontWeight: 800,
                letterSpacing: "-0.03em",
                fontSize: room.clear
                  ? sized([d], words.right - words.left, 62, type)
                  : wrapSize(d, 820, 76, 62),
                whiteSpace: "nowrap",
              }}
            >
              {d}
            </div>
            <div
              style={{
                width: `${[72, 56, 64][i]}%`,
                height: 18,
                borderRadius: 9,
                background: fade(look.onCard, 18),
              }}
            />
          </Sheet>
        );
      })}
    </>
  );
}

/** A phone that rises into the frame, cut by its lower edge. */
function Phone({ children, top }: { children: ReactNode; top: number }) {
  const t = useT();
  const look = useLook();
  const p = look.sober ? ease(t, 0, 0.6) : back(t, -0.12, 0.42);
  return (
    <div
      style={{
        position: "absolute",
        left: 150,
        width: 780,
        top,
        height: 1700,
        boxSizing: "border-box",
        borderRadius: 108,
        padding: 22,
        background: `linear-gradient(120deg, color-mix(in srgb, ${look.onCard} 70%, ${look.card}), ${look.onCard} 22% 78%, color-mix(in srgb, ${look.onCard} 78%, ${look.card}))`,
        boxShadow: `0 70px 120px ${fade("black", 50)}, inset 0 0 0 3px ${fade("white", 22)}`,
        transform: look.sober
          ? `translateY(${(1 - p) * 60}px)`
          : `perspective(2400px) translateY(${(1 - p) * 500}px) rotateY(${Math.sin(t * 0.7) * 2.4}deg) rotateX(2deg)`,
      }}
    >
      <div
        style={{
          position: "relative",
          width: "100%",
          height: "100%",
          borderRadius: 88,
          overflow: "hidden",
          background: look.ground,
        }}
      >
        {children}
        <div
          style={{
            position: "absolute",
            top: 22,
            left: "50%",
            width: 210,
            height: 54,
            marginLeft: -105,
            borderRadius: 27,
            background: look.onCard,
          }}
        />
      </div>
    </div>
  );
}

function Notification({ text: line, details, icon, at }: Values) {
  const t = useT();
  const b = useBrand();
  const look = useLook();
  const p = look.sober ? ease(t, at, 0.5) : back(t, at, 0.4);
  const buzz =
    look.sober || t < at ? 0 : Math.sin(t * 90) * 7 * (1 - ease(t, at, 0.45));
  const message = details[0];
  const room = useRoom(1.05);
  const top = room.clear ? Math.min(700, room.buttons - 240) : 700;
  // Its words stand above the buttons, after the sign.
  const wide = room.sides(top, top + 220, 300, 960).right - 300 - 8;
  // On a bold side the accent is the ink itself: the ground gives the colour.
  const tint = look.accent === look.ink ? look.ground : look.accent;
  return (
    <div
      style={{
        position: "absolute",
        inset: 0,
        transform: `translateX(${buzz}px)`,
      }}
    >
      <Phone top={AREA.top}>
        <AbsoluteFill
          style={{
            background: `radial-gradient(640px 720px at 24% 12%, ${fade(tint, 88)}, transparent), radial-gradient(760px 760px at 96% 62%, ${fade(tint, 52)}, transparent), ${look.onCard}`,
          }}
        />
        <div
          style={{
            position: "absolute",
            top: 150,
            left: 0,
            right: 0,
            display: "grid",
            placeItems: "center",
            opacity: 0.9,
          }}
        >
          <Glyph name="lock" size={84} colour={look.card} />
        </div>
      </Phone>
      {t >= at && (
        <Sheet
          style={{
            position: "absolute",
            left: 60,
            width: 960,
            top,
            minHeight: 250,
            borderRadius: 56,
            display: "flex",
            alignItems: "center",
            gap: 36,
            padding: "40px 46px",
            transform: `translateY(${(1 - p) * -420}px) scale(${lerp(0.8, 1, p)})`,
            opacity: Math.min(1, p * 2),
          }}
        >
          <div
            style={{
              width: 158,
              height: 158,
              flexShrink: 0,
              borderRadius: 40,
              display: "grid",
              placeItems: "center",
              background: `linear-gradient(150deg, color-mix(in srgb, ${look.accent} 72%, ${look.glow}), ${look.accent} 60%)`,
            }}
          >
            <Glyph name={icon ?? "chat"} size={94} colour={look.onAccent} />
          </div>
          <div style={{ flex: 1 }}>
            <Heavy width={wide} max={70} colour={look.onCard}>
              {line}
            </Heavy>
            {message && (
              <div
                style={{
                  marginTop: 12,
                  fontFamily: b.font,
                  fontWeight: 600,
                  ...(room.clear && { maxWidth: wide }),
                  fontSize: room.clear
                    ? wrapped(message, wide, 130, 56, {
                        ...{ leading: 1.12, tracking: -0.02 },
                      })
                    : wrapSize(message, 660, 130, 56),
                  lineHeight: 1.12,
                  letterSpacing: "-0.02em",
                  opacity: 0.86,
                }}
              >
                {message}
              </div>
            )}
          </div>
        </Sheet>
      )}
    </div>
  );
}

function AppPicture({ visual: id, tap, at }: Values) {
  const t = useT();
  const duration = useDuration();
  const found = useVisual(id);
  const width = 736;
  const view = AREA.bottom - AREA.top + 60;
  const height = found ? (width * found.height) / found.width : 1656;
  const target = tap ? tap.y * height : height * 0.4;
  const last = Math.min(0, view - height);
  const y = lerp(
    0,
    clamp(view * 0.5 - target, last, 0),
    inOut(t, 0.3, Math.max(0.4, Math.min(at, duration) - 0.6)),
  );
  return (
    <>
      <Phone top={AREA.top}>
        <div style={{ position: "absolute", top: y, width, height }}>
          {found ? (
            <Img
              src={found.url}
              style={{ width, height: Math.max(height, 1), display: "block" }}
            />
          ) : (
            <Placeholder />
          )}
        </div>
      </Phone>
      {tap && (
        <Pointer
          x={172 + tap.x * width}
          y={AREA.top + 22 + y + target}
          at={at}
        />
      )}
    </>
  );
}

/** What people do on a screen: press, search, get a message, open an app. */
function AppScreen(values: z.infer<typeof props>) {
  const at = Math.max(0.35, useCue(values.on, 1));
  const Style = {
    button: Button,
    search: Search,
    notification: Notification,
    screen: AppPicture,
  }[values.style];
  const phone = values.style === "notification" || values.style === "screen";
  const look = useLook();
  return (
    <Shot
      over={
        <>
          {phone && (
            // The captions keep the ground, not the phone.
            <AbsoluteFill
              style={{
                background: `linear-gradient(transparent 68%, ${fade(look.ground, 94)} 74%, ${look.ground})`,
              }}
            />
          )}
          <Label value={values.label} x={540} y={AREA.bottom - 60} />
          <SourceNote visuals={[values.visual]} />
        </>
      }
    >
      <Style {...values} at={at} />
    </Shot>
  );
}

export const appScreen = defineScene({
  key: "app-screen",
  version: 1,
  minMs: 1500,
  maxMs: 7000,
  description:
    "What people do on a screen: a big button pressed, a search typed with its results, a notification that drops on a locked phone, or a real picture of an app in a phone, scrolled and tapped. Each on its word.",
  itself: true,
  propsSchema: props,
  component: AppScreen,
  shows: (p) => [p.text, ...p.details],
  defaultProps: {
    style: "search",
    text: "is this page real",
    details: ["Look at the address", "Check the lock"],
    icon: null,
    visual: null,
    tap: null,
    on: null,
    label: null,
  },
});

/** V12-98: its words stay clear of what the platforms cut off or cover. */
export const appScreen2 = withClearText(appScreen);
