import { AbsoluteFill } from "remotion";
import { z } from "zod";
import { blockFor, sized, useRoom, withClearText } from "../clear.js";
import { fade, useBrand } from "../brand.js";
import { Ground, Shot } from "../finish.js";
import { useLook } from "../look.js";
import { defineScene } from "../scene.js";
import { back, ease, inOut, useCue, useSpoken, useT } from "../time.js";
import { useVisual } from "../visuals.js";
import {
  Backdrop,
  MovingPicture,
  Print,
  withClearBackdrop,
} from "./picture.js";
import { Heavy, visual, wrapSize } from "./parts.js";
import { text } from "./text.js";
import { AREA, cue, SERIF, SourceNote, useTypeShadow } from "./type.js";

const props = z.strictObject({
  text: text(150).describe("the real words, exactly as they were said"),
  name: text(32).describe("who said them"),
  role: text(44).nullable().describe("who that is, or when it was said"),
  mark: z
    .strictObject({ text: text(40), on: cue })
    .nullable()
    .describe("the few words of the quote to highlight"),
  visual: visual.nullable().describe("a photo of the person"),
  backdrop: visual.nullable().describe("an image behind the words"),
  source: text(60).nullable().describe("where the quote is from"),
});

const clean = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}'’-]/gu, "");

/** The camera's push over the words. */
const ZOOM = 1.045;

/** Real words, with the name under them, written as the voice reads them. */
function Quote({
  text: line,
  name,
  role,
  mark,
  visual: id,
  backdrop,
  source,
}: z.infer<typeof props>) {
  const t = useT();
  const b = useBrand();
  const look = useLook();
  const shadow = useTypeShadow();
  const found = useVisual(id);
  const words = line.split(/\s+/);
  const at = useSpoken(line, 0.25, 0.14);
  const markAt = useCue(mark?.on, (at.at(-1) ?? 0) + 0.25);
  const wanted = mark ? mark.text.split(/\s+/).map(clean) : [];
  const first =
    wanted.length === 0
      ? -1
      : words.findIndex((_, i) =>
          wanted.every((w, k) => clean(words[i + k] ?? "") === w),
        );
  const top = found ? 800 : 530;
  const height = AREA.bottom - 190 - top;
  const room = useRoom(ZOOM);
  const block = blockFor(room, line, {
    ...{ top, bottom: top + height, left: 90, right: 990, centred: false },
    ...{ max: 150, leading: 1.1, tracking: 0, serif: true },
  });
  const size = room.clear
    ? block.size
    : wrapSize(line, 900, height, 150, { em: 0.44, leading: 1.1 });
  // What stands beside the words moves in with them.
  const inwards = room.clear ? block.left - 90 : 0;
  const names = room.sides(AREA.bottom - 150, AREA.bottom, 214, 974);
  const nameWidth = room.clear ? names.right - 214 - inwards : 760;
  const enter = look.sober ? ease(t, 0, 0.6) : back(t, 0, 0.4);
  return (
    <Shot
      ground={backdrop ? <Backdrop visual={backdrop} /> : <Ground />}
      zoom={ZOOM}
      over={<SourceNote visuals={[id, backdrop]} note={source} />}
    >
      {found && (
        <Print
          x={330}
          y={AREA.top + 10}
          width={420}
          height={420}
          rotate={-2.5}
          enter={enter}
        >
          <MovingPicture visual={found} width={388} height={388} still={0.5} />
        </Print>
      )}
      <div
        style={{
          position: "absolute",
          left: (found ? 96 : 76) + inwards,
          top: found ? top - 170 : AREA.top - 30,
          fontFamily: SERIF,
          fontStyle: "italic",
          fontSize: found ? 300 : 440,
          lineHeight: 0.9,
          color: look.accent,
          transform: `scale(${enter})`,
          transformOrigin: "0 40%",
          textShadow: `0 24px 50px ${fade("black", 26)}`,
        }}
      >
        “
      </div>
      <AbsoluteFill
        style={{
          left: block.left,
          width: block.width,
          top,
          height,
          justifyContent: "center",
        }}
      >
        <div
          style={{
            fontFamily: SERIF,
            fontStyle: "italic",
            fontSize: size,
            lineHeight: 1.1,
            letterSpacing: "-0.012em",
            color: look.ink,
            textShadow: shadow,
          }}
        >
          {words.map((w, i) => {
            const p = ease(t, at[i]!, 0.3);
            const marked =
              first >= 0 && i >= first && i < first + wanted.length;
            const swipe = marked
              ? ease(t, markAt + (i - first) * 0.09, 0.2)
              : 0;
            return (
              <span key={i}>
                <span
                  style={{
                    display: "inline-block",
                    // The words to come are there, waiting for the voice.
                    opacity: 0.16 + 0.84 * p,
                    transform: `translateY(${look.sober ? 0 : (1 - p) * 10}px)`,
                    ...(marked
                      ? {
                          padding: "0 0.1em",
                          margin: "0 -0.1em",
                          borderRadius: "0.12em",
                          backgroundImage: `linear-gradient(${look.accent}, ${look.accent})`,
                          backgroundRepeat: "no-repeat",
                          backgroundSize: `${swipe * 100}% 100%`,
                          color: swipe > 0.5 ? look.onAccent : look.ink,
                          textShadow: swipe > 0.5 ? "none" : shadow,
                        }
                      : {}),
                  }}
                >
                  {w}
                </span>{" "}
              </span>
            );
          })}
        </div>
      </AbsoluteFill>
      <div
        style={{
          position: "absolute",
          left: 96 + inwards,
          right: 90,
          top: AREA.bottom - 150,
          display: "flex",
          alignItems: "center",
          gap: 28,
          textShadow: shadow,
        }}
      >
        <div
          style={{
            width: 90 * inOut(t, 0.1, 0.4),
            height: 10,
            borderRadius: 5,
            background: look.accent,
          }}
        />
        <div style={{ opacity: ease(t, 0.15, 0.3) }}>
          <Heavy width={nameWidth} max={70}>
            {name}
          </Heavy>
          {role && (
            <div
              style={{
                marginTop: 8,
                fontFamily: b.font,
                fontWeight: 600,
                fontSize: room.clear
                  ? sized([role], nameWidth, 42, { tracking: 0 })
                  : Math.min(42, 760 / (role.length * 0.54)),
                color: look.dim,
              }}
            >
              {role}
            </div>
          )}
        </div>
      </div>
    </Shot>
  );
}

export const quote = defineScene({
  key: "quote",
  version: 1,
  minMs: 1800,
  maxMs: 10_000,
  moves: true,
  description:
    "Somebody's real words, in large, with their name, written as the voice reads them; the words that matter can be highlighted, and a photo of the person can go with them. Only words found in the research, exactly as they were said.",
  insets: true,
  propsSchema: props,
  component: Quote,
  shows: (p) => [p.text, p.name],
  defaultProps: {
    text: "I would rather have questions that can't be answered than answers that can't be questioned.",
    name: "Example Name",
    role: "Physicist",
    mark: { text: "can't be questioned.", on: null },
    visual: null,
    backdrop: null,
    source: "example interview",
  },
});

/** V12-36: the picture behind it can be recognised. */
export const quote2 = withClearBackdrop(quote);

/** V12-98: its words stay clear of what the platforms cut off or cover. */
export const quote3 = withClearText(quote2);
