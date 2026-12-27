import type { PictureBox } from "@media/schema";
import {
  createContext,
  useContext,
  type CSSProperties,
  type ReactNode,
} from "react";
import { AbsoluteFill, Img, random } from "remotion";
import type { z } from "zod";
import { fade, useBrand } from "../brand.js";
import { sized, useRoom } from "../clear.js";
import { useLook } from "../look.js";
import { defineScene, type SceneDefinition } from "../scene.js";
import {
  clamp,
  ease,
  inOut,
  lerp,
  useDuration,
  useSeed,
  useT,
} from "../time.js";
import { useVisual, type SceneVisual } from "../visuals.js";

/** A picture blown up more than this looks soft: it goes in a frame instead. */
export const MAX_ENLARGED = 1.9;

/** How much a picture is enlarged to cover `width` × `height`. */
export const coverScale = (
  v: { width: number; height: number },
  width: number,
  height: number,
): number => Math.max(width / v.width, height / v.height);

/** Stands in for a picture where there is none to show: the Library and the tests. */
export function Placeholder({ style }: { style?: CSSProperties }) {
  const { accent, dim, line, glow, ground } = useLook();
  return (
    <svg
      viewBox="0 0 900 1200"
      preserveAspectRatio="xMidYMid slice"
      style={{ width: "100%", height: "100%", display: "block", ...style }}
    >
      <defs>
        <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={glow} />
          <stop offset="1" stopColor={line} />
        </linearGradient>
      </defs>
      <rect width="900" height="1200" fill="url(#sky)" />
      <circle cx="640" cy="360" r="120" fill={accent} />
      <path
        d="M0 820 L210 560 L390 780 L590 500 L900 860 V1200 H0 Z"
        fill={dim}
      />
      <path
        d="M0 960 L260 800 L520 980 L760 840 L900 940 V1200 H0 Z"
        fill={ground}
      />
    </svg>
  );
}

export interface Focus {
  box: PictureBox;
  /** Seconds into the scene. */
  at: number;
  how: "light" | "circle" | "zoom";
}

/** A circle drawn by hand: it starts beside the top and overshoots its own start. */
const byHand = (width: number, height: number): string =>
  [
    ["M", 70, 8],
    ["C", 150, -10, 206, 50, 196, 112],
    ["C", 186, 184, 96, 212, 40, 180],
    ["C", -14, 148, -6, 52, 58, 16],
    ["C", 82, 3, 120, 0, 146, 14],
  ]
    .map(([command, ...points]) =>
      [
        command,
        ...(points as number[]).map((p, i) =>
          ((p / 200) * (i % 2 ? height : width)).toFixed(1),
        ),
      ].join(" "),
    )
    .join(" ");

/**
 * A picture that fills its box and moves in it: across when it is wider than
 * the box, closer when it is not, then onto what matters, on its word.
 */
export function MovingPicture({
  visual,
  width,
  height,
  focus,
  centre = 0.45,
  still = 0,
}: {
  visual: SceneVisual;
  width: number;
  height: number;
  focus?: Focus | null | undefined;
  /** Where the focus comes to rest, down the box. */
  centre?: number;
  /** How far the slow push goes less: 0 all the way, 1 not at all. */
  still?: number;
}) {
  const t = useT();
  const duration = useDuration();
  const seed = useSeed();
  const { ground, accent, sober } = useLook();
  const s = coverScale(visual, width, height);
  const W = visual.width * s;
  const H = visual.height * s;
  const along = Math.min(1.1, t / Math.max(duration, 0.1));
  const way = random(`${seed}way`) < 0.5 ? -1 : 1;
  // How much of the picture is outside the box, on each side.
  const roomX = (W - width) / W;
  const roomY = (H - height) / H;
  const pan = (room: number) => clamp(room * 0.42, 0, 0.17) * (1 - still);
  let x = 0.5 + way * lerp(-1, 1, along) * pan(roomX);
  let y = 0.5 + lerp(-1, 1, along) * pan(roomY) * (roomY > roomX ? 1 : 0.3);
  let zoom = lerp(1.03, roomX > 0.2 ? 1.09 : 1.15, along * (1 - still));
  const p = focus ? inOut(t, focus.at - 0.35, sober ? 1.1 : 0.7) : 0;
  if (focus) {
    const { box } = focus;
    // Never enlarge past what the file can give.
    const most = Math.max(1.2, 2.5 / s);
    const close = clamp(
      Math.min(
        (width * (focus.how === "zoom" ? 0.92 : 0.6)) / (box.width * W),
        (height * 0.5) / (box.height * H),
      ),
      1.12,
      most,
    );
    x = lerp(x, box.x + box.width / 2, p);
    y = lerp(y, box.y + box.height / 2, p);
    zoom = lerp(zoom, close * (1 + 0.02 * Math.max(0, t - focus.at)), p);
  }
  // It comes in close and settles, so a cut to a photo has a beat of its own.
  if (!sober) zoom *= 1 + 0.1 * (1 - ease(t, 0, 0.7)) * (1 - still);
  const w = W * zoom;
  const h = H * zoom;
  const left = clamp(width / 2 - x * w, width - w, 0);
  const top = clamp(height * lerp(0.5, centre, p) - y * h, height - h, 0);
  const ring = focus && {
    left: left + focus.box.x * w - 26,
    top: top + focus.box.y * h - 26,
    width: focus.box.width * w + 52,
    height: focus.box.height * h + 52,
  };
  return (
    <div style={{ position: "absolute", inset: 0, overflow: "hidden" }}>
      <Img
        src={visual.url}
        style={{ position: "absolute", left, top, width: w, height: h }}
      />
      {ring && focus.how === "light" && (
        <div
          style={{
            position: "absolute",
            ...ring,
            borderRadius: "46%",
            boxShadow: `0 0 0 4000px ${fade(ground, 66)}, inset 0 0 60px 30px ${fade(ground, 40)}`,
            filter: "blur(16px)",
            opacity: ease(t, focus.at - 0.1, 0.45),
          }}
        />
      )}
      {ring && focus.how === "circle" && (
        <svg
          width={ring.width}
          height={ring.height}
          style={{
            position: "absolute",
            left: ring.left,
            top: ring.top,
            overflow: "visible",
            filter: `drop-shadow(0 4px 10px ${fade("black", 60)})`,
          }}
        >
          <path
            d={byHand(ring.width, ring.height)}
            pathLength={1}
            fill="none"
            stroke={accent}
            strokeWidth={12}
            strokeLinecap="round"
            strokeDasharray="1 2"
            strokeDashoffset={1 - inOut(t, focus.at, 0.5)}
            opacity={t < focus.at + 0.02 ? 0 : 1}
          />
        </svg>
      )}
    </div>
  );
}

/** Darkens (or lightens) the top and the bottom, for the source line and the captions. */
export function Scrim({ bottom = 88 }: { bottom?: number }) {
  const { ground } = useLook();
  return (
    <AbsoluteFill
      style={{
        background: `linear-gradient(${fade(ground, 62)}, ${fade(ground, 18)} 20%, transparent 34%, transparent 52%, ${fade(ground, bottom * 0.72)} 72%, ${fade(ground, bottom)})`,
      }}
    />
  );
}

const ClearContext = createContext(false);

/**
 * V12-36: a scene whose picture behind the words can be recognised: sharp and
 * in its own colours, with the ground's tint under the words only.
 */
export function withClearBackdrop<S extends z.ZodType>(
  scene: SceneDefinition<S>,
): SceneDefinition<S> {
  const Scene = scene.component;
  return defineScene({
    ...scene,
    version: scene.version + 1,
    component: (props: z.infer<S>) => (
      <ClearContext.Provider value>
        <Scene {...(props as z.infer<S> & object)} />
      </ClearContext.Provider>
    ),
  });
}

/** A picture behind big type: pushed back, tinted with the ground, still moving. */
export function Backdrop({ visual }: { visual: string }) {
  const found = useVisual(visual);
  const { ground, side } = useLook();
  const clear = useContext(ClearContext);
  const dark = side === "dark";
  if (clear)
    return (
      <AbsoluteFill style={{ background: ground }}>
        <AbsoluteFill
          style={{
            filter: [
              dark && "brightness(.86)",
              // One that is enlarged a lot looks soft on purpose, not by mistake.
              found &&
                coverScale(found, 1080, 1920) > MAX_ENLARGED &&
                "blur(1.5px)",
            ]
              .filter(Boolean)
              .join(" "),
            transform: "scale(1.02)",
          }}
        >
          {found ? (
            <MovingPicture visual={found} width={1080} height={1920} />
          ) : (
            <Placeholder />
          )}
        </AbsoluteFill>
        <AbsoluteFill
          style={{
            background: `radial-gradient(760px 620px at 50% 42%, ${fade(ground, dark ? 58 : 84)}, ${fade(ground, dark ? 44 : 70)} 52%, ${fade(ground, dark ? 6 : 20)})`,
          }}
        />
        <Scrim bottom={dark ? 82 : 92} />
      </AbsoluteFill>
    );
  return (
    <AbsoluteFill style={{ background: ground }}>
      <AbsoluteFill
        style={{
          filter: `${side === "dark" ? "brightness(.62) saturate(.8)" : "saturate(.55)"} blur(2px)`,
          transform: "scale(1.02)",
        }}
      >
        {found ? (
          <MovingPicture visual={found} width={1080} height={1920} />
        ) : (
          <Placeholder />
        )}
      </AbsoluteFill>
      <AbsoluteFill
        style={{
          background: `radial-gradient(900px 760px at 50% 42%, ${fade(ground, side === "dark" ? 52 : 80)}, ${fade(ground, side === "dark" ? 30 : 58)})`,
        }}
      />
      <Scrim />
    </AbsoluteFill>
  );
}

/** A photo as a print: a white border, a shadow, a light across the paper. */
export function Print({
  x,
  y,
  width,
  height,
  rotate = 0,
  caption,
  enter,
  children,
}: {
  x: number;
  y: number;
  width: number;
  height: number;
  rotate?: number;
  caption?: string | null | undefined;
  /** 0 → 1 as it comes in. */
  enter: number;
  children: ReactNode;
}) {
  const t = useT();
  const b = useBrand();
  const { card, onCard, sober } = useLook();
  const edge = 16;
  const foot = caption ? 84 : edge;
  const turn = rotate + (sober ? 0 : Math.sin(t * 0.9 + x) * 0.35);
  // The caption stands where the print can be read, not always in its middle.
  const room = useRoom(1.05);
  const slant = 30;
  const free = room.sides(
    y + height - foot,
    y + height,
    x + 25 - slant,
    x + width - 25 + slant,
  );
  const words = room.clear
    ? { left: free.left + slant - x, right: free.right - slant - x }
    : { left: 25, right: width - 25 };
  return (
    <div
      style={{
        position: "absolute",
        left: x,
        top: y,
        width,
        height,
        boxSizing: "border-box",
        background: card,
        borderRadius: 14,
        padding: `${edge}px ${edge}px ${foot}px`,
        boxShadow: `0 50px 90px ${fade("black", 44)}, 0 8px 18px ${fade("black", 26)}`,
        opacity: Math.min(1, enter * 2.5),
        transform: sober
          ? `translateY(${(1 - enter) * 60}px)`
          : `translateY(${(1 - enter) * 900}px) rotate(${turn + (1 - enter) * 9}deg)`,
      }}
    >
      <div
        style={{
          position: "relative",
          width: "100%",
          height: "100%",
          overflow: "hidden",
          borderRadius: 4,
        }}
      >
        {children}
        <AbsoluteFill
          style={{
            background: `linear-gradient(118deg, ${fade("white", 20)}, transparent 34%, transparent 72%, ${fade("black", 14)})`,
          }}
        />
      </div>
      {caption && (
        <div
          style={{
            height: foot,
            ...(room.clear && {
              marginLeft: words.left - edge,
              width: words.right - words.left,
            }),
            display: "grid",
            placeItems: "center",
            fontFamily: b.font,
            fontWeight: 750,
            fontSize: room.clear
              ? sized([caption], words.right - words.left, 42, {
                  tracking: -0.02,
                })
              : Math.min(42, (width - 50) / (caption.length * 0.56)),
            letterSpacing: "-0.02em",
            color: onCard,
            whiteSpace: "nowrap",
          }}
        >
          {caption}
        </div>
      )}
    </div>
  );
}
