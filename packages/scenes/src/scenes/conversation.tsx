import { AbsoluteFill } from "remotion";
import { z } from "zod";
import { broken, useRoom, withClearText } from "../clear.js";
import { fade, useBrand } from "../brand.js";
import { Shot } from "../finish.js";
import { useLook } from "../look.js";
import { defineScene } from "../scene.js";
import { back, ease, inOut, lerp, useCues, useT } from "../time.js";
import { Disc, glyph, Heavy, Typing, visual } from "./parts.js";
import { text } from "./text.js";
import { AREA, cue, SourceNote } from "./type.js";

const props = z.strictObject({
  name: text(22).describe("who the viewer is talking to, at the top"),
  icon: glyph.nullable(),
  visual: visual.nullable().describe("an image or a logo"),
  messages: z
    .array(
      z.strictObject({
        from: z.enum(["them", "me"]),
        text: text(80),
        on: cue,
      }),
    )
    .min(1)
    .max(5)
    .describe(
      "made up to explain something; never put as the real words of a real person",
    ),
});

const SIZE = 60;
const LEADING = 1.18;
const WIDEST = 760;
const PAD = { x: 40, y: 28 };
const GAP = 26;
const HEAD = 176;

/** How a message breaks, so the bubbles can be stacked before they are drawn. */
function linesOf(message: string, widest: number, clear: boolean): number {
  if (clear)
    return broken(message, widest - PAD.x * 2, SIZE, { tracking: -0.025 })
      .length;
  const most = (WIDEST - PAD.x * 2) / (SIZE * 0.53);
  let lines = 1;
  let used = 0;
  for (const w of message.split(/\s+/)) {
    if (used > 0 && used + 1 + w.length > most) {
      lines += 1;
      used = w.length;
    } else used += (used > 0 ? 1 : 0) + w.length;
  }
  return lines;
}

/** Messages that come in as the voice tells them, with the wait before an answer. */
function Conversation({
  name,
  icon,
  visual: id,
  messages,
}: z.infer<typeof props>) {
  const t = useT();
  const b = useBrand();
  const look = useLook();
  const at = useCues(
    messages.map((m) => m.on),
    (i) => 0.15 + i * 1,
  );
  // Both sides' words end clear, wherever the thread has scrolled to; a
  // bubble may stand a little further out than its words.
  const clear = useRoom(1.05);
  const free = clear.sides(AREA.top, AREA.bottom, 96, 984);
  const thread = { left: free.left - PAD.x, right: 1080 - free.right - PAD.x };
  // Each still leaves room at the other one's side.
  const widest = clear.clear
    ? Math.min(WIDEST, 1080 - thread.left - thread.right - 90)
    : WIDEST;
  const heights = messages.map(
    (m) => linesOf(m.text, widest, clear.clear) * SIZE * LEADING + PAD.y * 2,
  );
  const tops = heights.map((_, i) =>
    heights.slice(0, i).reduce((n, h) => n + h + GAP, 0),
  );
  const view = { top: AREA.top + HEAD, bottom: AREA.bottom };
  const room = view.bottom - view.top - 30;
  // The thread scrolls up when it runs out of room.
  const scroll = messages.reduce((y, _, i) => {
    const over = Math.max(0, tops[i]! + heights[i]! - room);
    return Math.max(y, over * inOut(t, at[i]! - 0.15, 0.35));
  }, 0);
  const next = at.findIndex((a) => t < a);
  const waiting =
    next >= 0 && (next === 0 || t > at[next - 1]! + 0.35)
      ? messages[next]
      : undefined;
  return (
    <Shot over={<SourceNote visuals={[id]} />}>
      <AbsoluteFill
        style={{
          top: view.top,
          height: view.bottom - view.top + 40,
          overflow: "hidden",
          maskImage: `linear-gradient(transparent, black ${scroll > 0 ? 60 : 1}px)`,
          WebkitMaskImage: `linear-gradient(transparent, black ${scroll > 0 ? 60 : 1}px)`,
        }}
      >
        <div
          style={{
            position: "absolute",
            ...thread,
            top: 30 - scroll,
          }}
        >
          {messages.map((m, i) => {
            if (t < at[i]!) return null;
            const mine = m.from === "me";
            const p = look.sober ? ease(t, at[i]!, 0.35) : back(t, at[i]!, 0.3);
            return (
              <div
                key={i}
                style={{
                  position: "absolute",
                  top: tops[i],
                  ...(mine ? { right: 0 } : { left: 0 }),
                  maxWidth: widest,
                  width: "max-content",
                  boxSizing: "border-box",
                  padding: `${PAD.y}px ${PAD.x}px`,
                  borderRadius: 44,
                  ...(mine
                    ? { borderBottomRightRadius: 10 }
                    : { borderBottomLeftRadius: 10 }),
                  background: mine
                    ? `linear-gradient(160deg, color-mix(in srgb, ${look.accent} 86%, ${look.glow}), ${look.accent})`
                    : look.card,
                  color: mine ? look.onAccent : look.onCard,
                  fontFamily: b.font,
                  fontWeight: 650,
                  fontSize: SIZE,
                  lineHeight: LEADING,
                  letterSpacing: "-0.025em",
                  boxShadow: `0 22px 48px ${fade("black", 30)}`,
                  transform: `scale(${lerp(0.5, 1, p)})`,
                  transformOrigin: mine ? "100% 100%" : "0 100%",
                  opacity: Math.min(1, p * 2),
                }}
              >
                {m.text}
              </div>
            );
          })}
          {waiting && (
            <div
              style={{
                position: "absolute",
                top: tops[next],
                ...(waiting.from === "me" ? { right: 0 } : { left: 0 }),
                padding: "36px 40px",
                borderRadius: 44,
                background: waiting.from === "me" ? look.accent : look.card,
                boxShadow: `0 16px 36px ${fade("black", 26)}`,
              }}
            >
              <Typing
                size={20}
                colour={waiting.from === "me" ? look.onAccent : look.onCard}
              />
            </div>
          )}
        </div>
      </AbsoluteFill>
      <div
        style={{
          position: "absolute",
          top: AREA.top - 10,
          ...thread,
          height: HEAD - 20,
          display: "flex",
          alignItems: "center",
          gap: 30,
          borderBottom: `4px solid ${fade(look.ink, 16)}`,
        }}
      >
        <Disc visual={id} icon={icon ?? "person"} size={124} lit={!id} />
        <div>
          <Heavy width={720} max={76}>
            {name}
          </Heavy>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 14,
              marginTop: 8,
              height: 16,
            }}
          >
            <i
              style={{
                width: 20,
                height: 20,
                borderRadius: "50%",
                background: look.accent,
              }}
            />
            <div
              style={{
                width: 150,
                height: 12,
                borderRadius: 6,
                background: fade(look.ink, 26),
              }}
            />
          </div>
        </div>
      </div>
    </Shot>
  );
}

export const conversation = defineScene({
  key: "conversation",
  version: 1,
  minMs: 1800,
  maxMs: 9000,
  moves: true,
  description:
    "A chat of one to five messages that arrive as the voice tells them, with somebody typing in between. For a bot, a scam, a question and its answer. Only for messages made up to explain; for real words, use the quote.",
  itself: true,
  insets: true,
  propsSchema: props,
  component: Conversation,
  shows: (p) => [p.name, ...p.messages],
  defaultProps: {
    name: "Exchange bot",
    icon: "coin",
    visual: null,
    messages: [
      { from: "me", text: "100 dollars in kronor?", on: null },
      { from: "them", text: "One moment, I need today's rate.", on: null },
      { from: "me", text: "From where?", on: null },
    ],
  },
});

/** V12-98: its words stay clear of what the platforms cut off or cover. */
export const conversation2 = withClearText(conversation);
