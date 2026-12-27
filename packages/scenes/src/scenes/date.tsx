import { AbsoluteFill } from "remotion";
import { z } from "zod";
import { sized, useRoom, withClearText, wrapped } from "../clear.js";
import { fade, useBrand } from "../brand.js";
import { Ground, Shot } from "../finish.js";
import { useLook } from "../look.js";
import { defineScene } from "../scene.js";
import {
  back,
  clamp,
  ease,
  inOut,
  lerp,
  shake,
  useCue,
  useT,
} from "../time.js";
import { Backdrop, withClearBackdrop } from "./picture.js";
import { text } from "./text.js";
import {
  cue,
  fitSize,
  Label,
  label,
  SourceNote,
  Stamp,
  stamp,
  useTypeShadow,
} from "./type.js";

const year = z.number().int().min(-9999).max(9999);
const props = z.strictObject({
  style: z
    .enum(["calendar", "years"])
    .describe(
      "calendar: a page to tear off, for a day or a month; years: the years roll until the right one",
    ),
  month: text(12).nullable().describe("written as the script does: January"),
  day: z.number().int().min(1).max(31).nullable(),
  year,
  from: year
    .nullable()
    .describe("years: the year they start rolling from, today's to go back"),
  note: text(28)
    .nullable()
    .describe(
      "a few words under it: Around lunchtime; there is no room for a label then",
    ),
  on: cue,
  backdrop: z.string().min(1).nullable().describe("an image behind it"),
  label,
  stamp,
});

/** The camera's push over the date. */
const ZOOM = 1.05;

/** Pages that fly off before the right day is there. */
const TORN = 4;

function Calendar({
  month,
  day,
  year: y,
  at,
}: {
  month: string | null;
  day: number | null;
  year: number;
  at: number;
}) {
  const t = useT();
  const b = useBrand();
  const look = useLook();
  const enter = look.sober ? ease(t, 0, 0.6) : back(t, 0, 0.4);
  const top = month ?? String(y);
  const main = day === null ? String(y) : String(day);
  const face = (value: string, foot: string) => (
    <>
      <div
        style={{
          height: 190,
          background: look.alert,
          color: look.onAlert,
          display: "grid",
          placeItems: "center",
          fontFamily: b.font,
          fontWeight: 850,
          fontSize: fitSize([top], 600, 108),
          letterSpacing: "-0.03em",
        }}
      >
        {top}
      </div>
      <div
        style={{
          height: 480,
          display: "grid",
          placeItems: "center",
          fontFamily: b.font,
          fontWeight: 900,
          fontSize: fitSize([value], 620, 440),
          letterSpacing: "-0.06em",
          lineHeight: 1,
          color: look.onCard,
        }}
      >
        {value}
      </div>
      <div
        style={{
          height: 120,
          textAlign: "center",
          fontFamily: b.font,
          fontWeight: 800,
          fontSize: 84,
          lineHeight: 1,
          letterSpacing: "-0.03em",
          color: fade(look.onCard, 62),
        }}
      >
        {foot}
      </div>
    </>
  );
  const sheet = {
    position: "absolute",
    inset: 0,
    background: look.card,
    borderRadius: 34,
    overflow: "hidden",
  } as const;
  const foot = day === null || month === null ? "" : String(y);
  return (
    <div
      style={{
        position: "absolute",
        left: 180,
        top: 420,
        width: 720,
        height: 800,
        perspective: 1800,
        transform: `translateY(${(1 - enter) * (look.sober ? 60 : -1300)}px) rotate(${look.sober ? 0 : -2 + Math.sin(t) * 0.5}deg) ${look.sober ? "" : shake(t, at, 12)}`,
        opacity: Math.min(1, enter * 2),
      }}
    >
      <div
        style={{
          ...sheet,
          top: 26,
          left: 18,
          right: -18,
          bottom: -26,
          background: `color-mix(in srgb, ${look.card} 78%, ${look.onCard})`,
          boxShadow: `0 60px 100px ${fade("black", 50)}`,
        }}
      />
      <div style={sheet}>{face(main, foot)}</div>
      {day !== null &&
        Array.from({ length: TORN }, (_, i) => {
          // The last sheet leaves as the word lands.
          const off = at - 0.06 - (TORN - 1 - i) * Math.min(0.17, at / 6);
          const p = ease(t, off, 0.34);
          if (p >= 1) return null;
          const before = ((day - (TORN - i) + 30) % 31) + 1;
          return (
            <div
              key={i}
              style={{
                ...sheet,
                zIndex: TORN - i,
                transformOrigin: "50% 0%",
                transform: `translate(${p * (i % 2 ? 260 : -220)}px, ${-p * 420}px) rotateX(${p * 96}deg) rotate(${p * (i % 2 ? 14 : -12)}deg)`,
                opacity: 1 - Math.max(0, p - 0.6) * 2.5,
                boxShadow: `0 ${p * 60}px 60px ${fade("black", 30 * p)}`,
              }}
            >
              {face(String(before), foot)}
            </div>
          );
        })}
      {[190, 490].map((x) => (
        <div
          key={x}
          style={{
            position: "absolute",
            zIndex: 9,
            left: x,
            top: -38,
            width: 40,
            height: 92,
            borderRadius: 20,
            background: `linear-gradient(90deg, ${look.dim}, ${look.glow}, ${look.dim})`,
            boxShadow: `0 8px 14px ${fade("black", 40)}`,
          }}
        />
      ))}
    </div>
  );
}

function Years({
  to,
  from,
  at,
  above,
}: {
  to: number;
  from: number;
  at: number;
  above: string | null;
}) {
  const t = useT();
  const b = useBrand();
  const look = useLook();
  const shadow = useTypeShadow();
  const p = at < 0.2 ? 1 : inOut(t, 0, at);
  const now = Math.round(lerp(from, to, p));
  const there = t >= at;
  const speed = there ? 0 : Math.sin(p * Math.PI);
  // The year stands above the buttons, as large as the frame is wide there.
  const room = useRoom(ZOOM);
  const up = room.clear ? Math.min(0, room.buttons - 1030) : 0;
  const size = room.clear
    ? sized(["0000"], room.width(920, 400, 800) / 1.08, 400, {
        tracking: -0.06,
      })
    : fitSize([String(to)], 920, 400);
  const strip = [-1, 1];
  const ahead = to < from ? -1 : 1;
  return (
    <AbsoluteFill
      style={{ top: 330 + up, height: 1040, justifyContent: "center" }}
    >
      {strip.map((k) => (
        <div
          key={k}
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top:
              520 +
              k * size * 0.68 -
              60 -
              ((lerp(from, to, p) - now) * ahead * size) / 3,
            textAlign: "center",
            fontFamily: b.font,
            fontWeight: 800,
            fontSize: size * 0.3,
            letterSpacing: "-0.04em",
            color: look.ink,
            opacity: (there ? 0.1 : 0.26) / Math.abs(k),
            filter: `blur(${1 + speed * 7}px)`,
          }}
        >
          {now + k * ahead}
        </div>
      ))}
      <div
        style={{
          textAlign: "center",
          fontFamily: b.font,
          fontWeight: 900,
          fontSize: size,
          lineHeight: 0.95,
          letterSpacing: "-0.06em",
          fontVariantNumeric: "tabular-nums",
          color: there ? look.accent : look.ink,
          textShadow: shadow,
          filter: speed > 0.1 ? `blur(${speed * 4}px)` : undefined,
          transform: `${look.sober ? "" : shake(t, at, 14)} scale(${1 + (there && !look.sober ? 0.13 * (1 - ease(t, at, 0.4)) : 0) + Math.max(0, t - at) * 0.012})`,
        }}
      >
        {now}
      </div>
      {above && (
        <div
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: 520 - size * 0.5 - 130,
            textAlign: "center",
            fontFamily: b.font,
            fontWeight: 850,
            fontSize: room.clear
              ? sized([above], room.width(900, 350, 450), 96, {
                  tracking: -0.04,
                })
              : 96,
            letterSpacing: "-0.04em",
            color: look.ink,
            textShadow: shadow,
            opacity: ease(t, at, 0.25),
          }}
        >
          {above}
        </div>
      )}
    </AbsoluteFill>
  );
}

function DateScene({
  style,
  month,
  day,
  year: y,
  from,
  note,
  on,
  backdrop,
  label: tag,
  stamp: mark,
}: z.infer<typeof props>) {
  const t = useT();
  const b = useBrand();
  const look = useLook();
  const at = useCue(on, 0.9);
  const room = useRoom(ZOOM);
  const under =
    style === "calendar"
      ? 1310
      : 1240 + (room.clear ? Math.min(0, room.buttons - 1030) / 2 : 0);
  const noteWidth = room.width(900, under - 34, under + 100);
  return (
    <Shot
      ground={backdrop ? <Backdrop visual={backdrop} /> : <Ground />}
      zoom={ZOOM}
      over={
        <>
          <Label
            value={tag}
            x={540}
            y={note ? under + 80 : under}
            fallback={1.2}
          />
          <Stamp value={mark} y={1100} />
          <SourceNote visuals={[backdrop]} />
        </>
      }
    >
      {style === "calendar" ? (
        <Calendar month={month} day={day} year={y} at={at} />
      ) : (
        <Years
          to={y}
          from={from ?? y + 60}
          at={at}
          above={[month, day].filter((v) => v !== null).join(" ") || null}
        />
      )}
      {note && (
        <div
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: under - 34,
            textAlign: "center",
            fontFamily: b.font,
            fontWeight: 750,
            ...(room.clear && {
              ...{ left: 540 - noteWidth / 2, width: noteWidth },
              textWrap: "balance",
            }),
            fontSize: room.clear
              ? wrapped(note, noteWidth, 140, 62, {
                  ...{ tracking: -0.03, leading: 1.21 },
                })
              : fitSize([note], 900, 62),
            letterSpacing: "-0.03em",
            color: look.ink,
            opacity: clamp(ease(t, at + 0.3, 0.3), 0, 1),
          }}
        >
          {note}
        </div>
      )}
    </Shot>
  );
}

export const date = defineScene({
  key: "date",
  version: 1,
  minMs: 1500,
  maxMs: 6000,
  description:
    "When it happened: a calendar whose pages tear off until the day, or years that roll back (or on) to the right one, landing on the word that says it.",
  propsSchema: props,
  component: DateScene,
  shows: (p) => [[p.month, p.day, p.year].filter((v) => v !== null).join(" ")],
  defaultProps: {
    style: "calendar",
    month: "January",
    day: 15,
    year: 1919,
    from: null,
    note: "Around lunchtime",
    on: null,
    backdrop: null,
    label: null,
    stamp: null,
  },
});

/** V12-36: the picture behind it can be recognised. */
export const date2 = withClearBackdrop(date);

/** V12-98: its words stay clear of what the platforms cut off or cover. */
export const date3 = withClearText(date2);
