import { AbsoluteFill } from "remotion";
import { z } from "zod";
import { blockFor, sized, useRoom, withClearText } from "../clear.js";
import { fade, useBrand } from "../brand.js";
import { Ground, Shot } from "../finish.js";
import { useLook } from "../look.js";
import { defineScene } from "../scene.js";
import {
  back,
  clamp,
  ease,
  lerp,
  useCue,
  useDuration,
  useSpoken,
  useT,
} from "../time.js";
import { Backdrop, withClearBackdrop } from "./picture.js";
import {
  Caret,
  Glyph,
  Heavy,
  Sheet,
  Typing,
  visual,
  wrapSize,
} from "./parts.js";
import { text } from "./text.js";
import { AREA, cue, SERIF, SourceNote, useTypeShadow } from "./type.js";

const props = z
  .strictObject({
    style: z
      .enum(["question", "thought", "keyword"])
      .describe(
        "question: asks the viewer, over an empty comment box; thought: the last line, quiet; keyword: only when the script asks for a word in the comments to send something",
      ),
    text: text(90).describe(
      "the question or the last line, as it is spoken; for a keyword, what the viewer gets",
    ),
    keyword: text(16).nullable().describe("keyword: the word to comment"),
    on: cue.describe("keyword: the word on which it is typed"),
    backdrop: visual.nullable().describe("an image behind it"),
  })
  .refine((p) => (p.style === "keyword") === (p.keyword !== null), {
    message: "a keyword ending names its keyword, and only that one does",
    path: ["keyword"],
  });
type Values = z.infer<typeof props>;

/** The camera's push over the words. */
const ZOOM = 1.05;

/** The box under every video where the answer goes. */
function CommentBox({
  top,
  from,
  children,
  sent = 0,
}: {
  top: number;
  from: number;
  children: React.ReactNode;
  /** 0 → 1 as the comment is sent. */
  sent?: number;
}) {
  const t = useT();
  const look = useLook();
  const p = look.sober ? ease(t, from, 0.5) : back(t, from, 0.4);
  return (
    <Sheet
      style={{
        position: "absolute",
        left: 64,
        width: 952,
        top,
        height: 170,
        borderRadius: 85,
        display: "flex",
        alignItems: "center",
        gap: 30,
        padding: "0 34px",
        transform: `translateY(${(1 - p) * 300}px)`,
        opacity: Math.min(1, p * 2),
      }}
    >
      <div
        style={{
          width: 104,
          height: 104,
          flexShrink: 0,
          borderRadius: "50%",
          display: "grid",
          placeItems: "center",
          background: fade(look.onCard, 12),
        }}
      >
        <Glyph name="person" size={58} colour={fade(look.onCard, 62)} />
      </div>
      <div style={{ flex: 1, display: "flex", alignItems: "center" }}>
        {children}
      </div>
      <div
        style={{
          width: 104,
          height: 104,
          flexShrink: 0,
          borderRadius: "50%",
          display: "grid",
          placeItems: "center",
          background: look.accent,
          transform: `scale(${1 + 0.22 * Math.sin(Math.PI * sent)})`,
        }}
      >
        <Glyph name="plane" size={56} colour={look.onAccent} />
      </div>
    </Sheet>
  );
}

function Question({ text: line, backdrop }: Values) {
  const t = useT();
  const b = useBrand();
  const look = useLook();
  const shadow = useTypeShadow();
  const duration = useDuration();
  const words = line.split(/\s+/);
  const at = useSpoken(line, 0.05, 0.13);
  const box = Math.min((at.at(-1) ?? 0) + 0.2, Math.max(0.6, duration - 1.1));
  const room = useRoom(ZOOM);
  const block = blockFor(room, line, {
    ...{ top: AREA.top, bottom: AREA.top + 720, left: 70, right: 1010 },
    ...{ max: 168, leading: 1.02, tracking: -0.05 },
  });
  const size = room.clear
    ? block.size
    : wrapSize(line, 940, 660, 168, { em: 0.6, leading: 1.02 });
  return (
    <>
      {!backdrop && (
        <div
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: 250,
            textAlign: "center",
            fontFamily: SERIF,
            fontStyle: "italic",
            fontSize: 1250,
            lineHeight: 1,
            color: fade(look.accent, 17),
            transform: `rotate(${look.sober ? 0 : Math.sin(t * 0.8) * 4}deg)`,
          }}
        >
          ?
        </div>
      )}
      <AbsoluteFill
        style={{
          top: AREA.top,
          height: room.clear ? block.bottom - block.top : 720,
          left: block.left,
          width: block.width,
          justifyContent: "center",
        }}
      >
        <div
          style={{
            textAlign: "center",
            fontFamily: b.font,
            fontWeight: 900,
            fontSize: size,
            letterSpacing: "-0.05em",
            lineHeight: 1.02,
            color: look.ink,
            textShadow: shadow,
          }}
        >
          {words.map((w, i) => {
            const p = look.sober ? ease(t, at[i]!, 0.4) : back(t, at[i]!, 0.24);
            const late = i >= words.length - 2 && words.length > 3;
            return (
              <span key={i}>
                <span
                  style={{
                    display: "inline-block",
                    opacity: Math.min(1, p * 2),
                    transform: `translateY(${(1 - p) * 50}px)`,
                    color: late ? look.accent : look.ink,
                  }}
                >
                  {w}
                </span>{" "}
              </span>
            );
          })}
        </div>
      </AbsoluteFill>
      <CommentBox top={1150} from={box}>
        <Typing size={24} colour={fade(look.onCard, 60)} />
      </CommentBox>
    </>
  );
}

function Thought({ text: line }: Values) {
  const t = useT();
  const look = useLook();
  const shadow = useTypeShadow();
  const words = line.split(/\s+/);
  const at = useSpoken(line, 0.15, 0.16);
  const room = useRoom(ZOOM);
  const block = blockFor(room, line, {
    ...{ top: AREA.top, bottom: AREA.bottom - 60, left: 90, right: 990 },
    ...{ max: 170, leading: 1.08, tracking: 0, serif: true },
  });
  const size = room.clear
    ? block.size
    : wrapSize(line, 900, 860, 170, { em: 0.44, leading: 1.08 });
  const under = (at.at(-1) ?? 0) + 0.3;
  return (
    <AbsoluteFill
      style={{
        top: AREA.top,
        height: room.clear
          ? block.bottom - AREA.top + 60
          : AREA.bottom - AREA.top,
        justifyContent: "center",
        alignItems: "center",
      }}
    >
      <div
        style={{
          width: block.width,
          textAlign: "center",
          fontFamily: SERIF,
          fontStyle: "italic",
          fontSize: size,
          lineHeight: 1.08,
          color: look.ink,
          textShadow: shadow,
        }}
      >
        {words.map((w, i) => {
          const p = ease(t, at[i]!, 0.6);
          return (
            <span key={i}>
              <span
                style={{
                  display: "inline-block",
                  opacity: 0.12 + 0.88 * p,
                  filter: p < 1 ? `blur(${(1 - p) * 5}px)` : undefined,
                }}
              >
                {w}
              </span>{" "}
            </span>
          );
        })}
      </div>
      <div
        style={{
          marginTop: 50,
          width: 260 * ease(t, under, 0.8),
          height: 8,
          borderRadius: 4,
          background: look.accent,
        }}
      />
    </AbsoluteFill>
  );
}

function Keyword({ text: line, keyword, on }: Values) {
  const t = useT();
  const b = useBrand();
  const look = useLook();
  const shadow = useTypeShadow();
  const at = useCue(on, 0.5);
  const word = (keyword ?? "").toUpperCase();
  const room = useRoom(ZOOM);
  // It grows by a twentieth as it is typed.
  const wide = room.width(940, 400, 700) / (room.clear ? 1.05 : 1);
  // The box holds 616 px between its two circles; the caret needs some.
  const typing = Math.min(
    room.sides(810, 980, 232, 1016).right - 232 - 20,
    604,
  );
  const block = blockFor(room, line, {
    ...{ top: 1070, bottom: 1370, left: 90, right: 990 },
    ...{ max: 96, leading: 1.06, tracking: -0.035 },
  });
  const typed = Math.round(word.length * clamp((t - at) / 0.4, 0, 1));
  const sent = ease(t, at + 0.65, 0.4);
  const got = look.sober ? ease(t, at + 0.75, 0.5) : back(t, at + 0.75, 0.38);
  return (
    <>
      <AbsoluteFill
        style={{ top: AREA.top + 30, height: 420, alignItems: "center" }}
      >
        <Heavy width={900} max={92} colour={look.dim}>
          Comment
        </Heavy>
        <div
          style={{
            marginTop: 14,
            textShadow: shadow,
            transform: `scale(${1 + 0.05 * Math.sin(Math.PI * ease(t, at + 0.4, 0.4))})`,
          }}
        >
          <Heavy width={wide} max={300} colour={look.accent}>
            {word}
          </Heavy>
        </div>
      </AbsoluteFill>
      <CommentBox top={810} from={0.05} sent={sent}>
        <span
          style={{
            fontFamily: b.font,
            fontWeight: 800,
            fontSize: room.clear
              ? sized([word], typing, 76, { tracking: -0.03 })
              : 76,
            letterSpacing: "-0.03em",
            ...(room.clear && { whiteSpace: "nowrap" }),
          }}
        >
          {word.slice(0, typed)}
          <Caret height={76} colour={look.onCard} />
        </span>
      </CommentBox>
      <div
        style={{
          position: "absolute",
          left: block.left,
          width: block.width,
          top: 1070,
          textAlign: "center",
          fontFamily: b.font,
          fontWeight: 800,
          fontSize: room.clear ? block.size : wrapSize(line, 900, 280, 96),
          letterSpacing: "-0.035em",
          lineHeight: 1.06,
          color: look.ink,
          textShadow: shadow,
          opacity: Math.min(1, got * 1.5),
          transform: `translateY(${lerp(60, 0, got)}px)`,
        }}
      >
        {line}
      </div>
    </>
  );
}

/** How a video leaves its viewer: with a question, a last thought, or something to ask for. */
function Ending(values: Values) {
  const Style = { question: Question, thought: Thought, keyword: Keyword }[
    values.style
  ];
  return (
    <Shot
      ground={
        values.backdrop ? <Backdrop visual={values.backdrop} /> : <Ground />
      }
      zoom={ZOOM}
      over={<SourceNote visuals={[values.backdrop]} />}
    >
      <Style {...values} />
    </Shot>
  );
}

export const ending = defineScene({
  key: "ending",
  version: 1,
  minMs: 1500,
  maxMs: 8000,
  moves: true,
  description:
    "The last shot: a question to the viewer over an empty comment box, a last thought on its own, or a word to comment to receive something. Follow the script's own ending: a keyword only when it asks for one.",
  propsSchema: props,
  component: Ending,
  shows: (p) => [p.text, p.keyword ?? ""],
  defaultProps: {
    style: "question",
    text: "Would you have said something?",
    keyword: null,
    on: null,
    backdrop: null,
  },
});

/** V12-36: the picture behind it can be recognised. */
export const ending2 = withClearBackdrop(ending);

/** V12-98: its words stay clear of what the platforms cut off or cover. */
export const ending3 = withClearText(ending2);
