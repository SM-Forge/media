import {
  AVATAR_MOTION,
  fullLook,
  generateLook,
  type AvatarLook,
  type MouthCue,
  type MouthShape,
  type PresenterBeat,
} from "@media/schema";
import { createContext, useContext, useId, type ReactNode } from "react";
import { useCurrentFrame, useVideoConfig } from "remotion";
import { useBrand } from "../brand.js";
import { mouthAt } from "./mouth.js";
import {
  FACES,
  presenterAt,
  SHOULDERS,
  type ArmPose,
  type Face,
  type HandShape,
  type Point,
} from "./pose.js";

// The channel's avatar (PRD FR-AV-1, V11-02a): a 2D vector character in SVG.
// Every colour comes from its look (data, `@media/schema`); the mouth follows
// the take's cues, the eyes blink and the head sways a little when idle.

export interface AvatarState {
  look: AvatarLook;
  /** Mouth cues over the whole take, sorted. */
  cues: readonly MouthCue[];
  /**
   * V11-02f: the presenter's poses and expressions over the take, sorted.
   * Without them the avatar has no arms and a neutral face, as before.
   */
  beats?: readonly PresenterBeat[];
}

const AvatarContext = createContext<AvatarState | null>(null);
/** Where the current scene starts in the take (ms): the cues are on the take's clock. */
const SceneStartContext = createContext(0);

export function AvatarProvider({
  look,
  cues,
  beats,
  children,
}: AvatarState & { children: ReactNode }) {
  return (
    <AvatarContext.Provider value={{ look, cues, ...(beats ? { beats } : {}) }}>
      {children}
    </AvatarContext.Provider>
  );
}

export function SceneStart({
  ms,
  children,
}: {
  ms: number;
  children: ReactNode;
}) {
  return (
    <SceneStartContext.Provider value={ms}>
      {children}
    </SceneStartContext.Provider>
  );
}

/** The channel's avatar; without one (previews, tests), a look drawn from the brand. */
export function useAvatar(): AvatarState {
  const brand = useBrand();
  return (
    useContext(AvatarContext) ?? {
      look: generateLook("avatar", {
        accent: brand.palette.accent,
        fg: brand.palette.fg,
      }),
      cues: [],
    }
  );
}

/** Time on the take's clock, in ms. */
function useTakeMs(): number {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return useContext(SceneStartContext) + (frame / fps) * 1000;
}

/** How long the eyes take to shut and open again. */
const BLINK_MS = 160;

/**
 * 1 open, 0 shut: two blinks in a cycle of twice `every`, the second one a
 * little late, so they do not feel mechanical (at 0 s and 3.7 s of 6.6 s for
 * a look without its own pace).
 */
export function eyeOpenness(
  ms: number,
  every: number = AVATAR_MOTION.blinkMs.as,
): number {
  const phase = ms % (2 * every);
  for (const at of [0, Math.round((every * 37) / 33)]) {
    const t = phase - at;
    if (t >= 0 && t < BLINK_MS)
      return Math.abs(t - BLINK_MS / 2) / (BLINK_MS / 2);
  }
  return 1;
}

const mix = (a: string, b: string, aPercent: number) =>
  `color-mix(in srgb, ${a} ${aPercent}%, ${b})`;

/** The mouth, centred on (200, 262); at rest (X) it follows the face's smile. */
function Mouth({
  shape,
  look,
  smile = 0,
}: {
  shape: MouthShape;
  look: AvatarLook;
  smile?: number;
}) {
  const lip = mix(look.skin, look.ink, 55);
  const tongue = mix(look.skin, look.ink, 62);
  const line = {
    stroke: lip,
    strokeWidth: 6,
    strokeLinecap: "round" as const,
    fill: "none",
  };
  /** An open mouth `w` wide and about `h` deep; the tongue, if any, inside it. */
  const open = (w: number, h: number, tongueAt?: number) => (
    <g>
      <path
        d={`M${200 - w / 2} 258 Q200 ${258 - h * 0.25} ${200 + w / 2} 258 Q200 ${258 + h * 1.7} ${200 - w / 2} 258 Z`}
        fill={look.ink}
        stroke={lip}
        strokeWidth={5}
      />
      <rect
        x={200 - w * 0.32}
        y={255}
        width={w * 0.64}
        height={Math.min(10, h * 0.3)}
        rx={3}
        fill={look.light}
      />
      {tongueAt !== undefined && (
        <ellipse
          cx={200}
          cy={258 + h * tongueAt}
          rx={w * 0.22}
          ry={h * 0.16}
          fill={tongue}
        />
      )}
    </g>
  );
  switch (shape) {
    case "A":
      return <path d="M172 262 Q200 266 228 262" {...line} strokeWidth={8} />;
    case "B":
      return open(56, 16);
    case "C":
      return open(62, 28);
    case "D":
      return open(70, 46, 0.62);
    case "E":
      return (
        <ellipse
          cx={200}
          cy={266}
          rx={20}
          ry={24}
          fill={look.ink}
          stroke={lip}
          strokeWidth={5}
        />
      );
    case "F":
      return (
        <ellipse
          cx={200}
          cy={264}
          rx={12}
          ry={14}
          fill={look.ink}
          stroke={lip}
          strokeWidth={6}
        />
      );
    case "G":
      return (
        <g>
          <path d="M174 262 Q200 270 226 262" {...line} />
          <rect
            x={182}
            y={252}
            width={36}
            height={10}
            rx={3}
            fill={look.light}
          />
        </g>
      );
    case "H":
      return open(60, 32, 0.32);
    case "X":
      if (smile < -0.5)
        return (
          <ellipse
            cx={200}
            cy={266}
            rx={10}
            ry={12 * -smile}
            fill={look.ink}
            stroke={lip}
            strokeWidth={5}
          />
        );
      if (smile > 0) {
        const k = Math.min(1, smile);
        return (
          <path
            d={`M${174 - 6 * k} ${260 - 5 * k} Q200 ${272 + 14 * k} ${226 + 6 * k} ${260 - 5 * k}`}
            {...line}
          />
        );
      }
      return <path d="M174 260 Q200 272 226 260" {...line} />;
  }
}

function Hair({ look, back }: { look: AvatarLook; back: boolean }) {
  const fill = look.hair;
  if (look.hairStyle === "bald")
    return back ? null : (
      <g fill={fill}>
        <path d="M98 190 Q96 150 112 132 L118 196 Z" />
        <path d="M302 190 Q304 150 288 132 L282 196 Z" />
      </g>
    );
  if (back)
    return look.hairStyle === "long" ? (
      <path
        d="M92 170 Q88 60 200 52 Q312 60 308 170 L322 360 Q200 392 78 360 Z"
        fill={fill}
      />
    ) : null;
  const cap = (
    <path
      d="M94 196 Q86 70 200 60 Q314 70 306 196 Q300 132 252 116 Q200 140 148 116 Q100 132 94 196 Z"
      fill={fill}
    />
  );
  switch (look.hairStyle) {
    case "short":
    case "long":
      return cap;
    case "curly":
      return (
        <g fill={fill}>
          {cap}
          {[110, 140, 170, 200, 230, 260, 290].map((x, i) => (
            <circle key={x} cx={x} cy={i % 2 ? 78 : 92} r={30} />
          ))}
        </g>
      );
    case "bun":
      return (
        <g fill={fill}>
          <circle cx={200} cy={44} r={40} />
          {cap}
        </g>
      );
  }
}

/** The rich style's ink line, in px against a head 212 wide (V11-02f). */
const INK = 5;

/**
 * The rich style's outline: `children` drawn once with a wide ink stroke,
 * then again on top, so only the silhouette's edge stays inked.
 */
function Inked({
  on,
  ink,
  children,
}: {
  on: boolean;
  ink: string;
  children: ReactNode;
}) {
  if (!on) return <>{children}</>;
  return (
    <>
      <g
        data-ink=""
        stroke={ink}
        strokeWidth={INK * 2}
        strokeLinejoin="round"
        strokeLinecap="round"
      >
        {children}
      </g>
      {children}
    </>
  );
}

/** A hand at (0, 0), fingers up; the forearm comes in from below. */
function Hand({ shape, look }: { shape: HandShape; look: AvatarLook }) {
  const shade = mix(look.skin, look.ink, 82);
  const finger = (x: number, top: number, w = 12) => (
    <rect x={x - w / 2} y={top} width={w} height={-top + 6} rx={w / 2} />
  );
  return (
    <g fill={look.skin}>
      {shape === "open" && (
        <g>
          {finger(-18, -52, 11)}
          {finger(-6, -60, 11)}
          {finger(6, -58, 11)}
          {finger(18, -48, 11)}
          <rect
            x={18}
            y={-20}
            width={12}
            height={34}
            rx={6}
            transform="rotate(42 24 0)"
          />
        </g>
      )}
      {shape === "point" && finger(-8, -66, 13)}
      {shape === "thumb" && finger(-16, -60, 14)}
      <rect
        x={-25}
        y={-26}
        width={50}
        height={shape === "open" ? 46 : 52}
        rx={20}
      />
      {shape !== "open" && (
        <path
          d="M-14 -10 H14 M-14 2 H14"
          stroke={shade}
          strokeWidth={4}
          strokeLinecap="round"
        />
      )}
    </g>
  );
}

/** The sleeve's width and the hand's size, against a head 212 wide. */
const SLEEVE = 66;
const HAND_SCALE = 1.35;

/** One arm: a sleeve from the shoulder through the elbow, a cuff, then the hand. */
function Arm({
  arm,
  shoulder,
  look,
  seconds,
}: {
  arm: ArmPose;
  shoulder: Point;
  look: AvatarLook;
  seconds: number;
}) {
  const { elbow, hand } = arm;
  const cuffAt = {
    x: hand.x + (elbow.x - hand.x) * 0.2,
    y: hand.y + (elbow.y - hand.y) * 0.2,
  };
  const swing = arm.wave ? Math.sin(seconds * 9) * arm.wave : 0;
  const rich = look.style === "rich";
  return (
    <g data-arm="">
      {rich && (
        <path
          d={`M${shoulder.x} ${shoulder.y} L${elbow.x} ${elbow.y} L${cuffAt.x} ${cuffAt.y}`}
          fill="none"
          stroke={look.ink}
          strokeWidth={SLEEVE + INK * 2}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
      {rich && (
        <path
          d={`M${cuffAt.x} ${cuffAt.y} L${hand.x} ${hand.y}`}
          stroke={look.ink}
          strokeWidth={34 + INK * 2}
          strokeLinecap="round"
        />
      )}
      <path
        d={`M${shoulder.x} ${shoulder.y} L${elbow.x} ${elbow.y} L${cuffAt.x} ${cuffAt.y}`}
        fill="none"
        stroke={look.shirt}
        strokeWidth={SLEEVE}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d={`M${cuffAt.x} ${cuffAt.y} L${hand.x} ${hand.y}`}
        stroke={mix(look.skin, look.ink, 82)}
        strokeWidth={34}
        strokeLinecap="round"
      />
      <path
        d={`M${cuffAt.x} ${cuffAt.y} L${cuffAt.x + (elbow.x - hand.x) * 0.08} ${cuffAt.y + (elbow.y - hand.y) * 0.08}`}
        stroke={mix(look.shirt, look.ink, 84)}
        strokeWidth={SLEEVE + 4}
        strokeLinecap="butt"
      />
      <g
        transform={`translate(${hand.x} ${hand.y}) rotate(${arm.turn + swing}) scale(${HAND_SCALE})`}
      >
        <Inked on={rich} ink={look.ink}>
          <Hand shape={arm.shape} look={look} />
        </Inked>
      </g>
    </g>
  );
}

/** A sweat drop by the temple, `opacity` 0–1. */
function Sweat({ look, opacity }: { look: AvatarLook; opacity: number }) {
  return (
    <path
      data-sweat=""
      d="M300 118 Q314 142 314 152 A14 14 0 0 1 286 152 Q286 142 300 118 Z"
      fill={mix(look.light, look.ink, 86)}
      stroke={mix(look.light, look.ink, 50)}
      strokeWidth={3}
      opacity={opacity}
    />
  );
}

/** The halftone of the rich looks stored before V12-16: ink dots on a 10 px grid, under `id`. */
function Halftone({ id, look }: { id: string; look: AvatarLook }) {
  return (
    <defs>
      <pattern id={id} width={10} height={10} patternUnits="userSpaceOnUse">
        <circle cx={5} cy={5} r={2.2} fill={look.ink} />
      </pattern>
    </defs>
  );
}

/** The rich style's shirt collar, around the neck at (200, 360), and two buttons. */
function Collar({ look }: { look: AvatarLook }) {
  const collar = mix(look.shirt, look.light, 72);
  return (
    <g data-collar="">
      <Inked on ink={look.ink}>
        <path d="M200 404 L150 352 L132 384 L176 430 Z" fill={collar} />
        <path d="M200 404 L250 352 L268 384 L224 430 Z" fill={collar} />
      </Inked>
      <circle cx={200} cy={446} r={6} fill={look.ink} />
      <circle cx={200} cy={490} r={6} fill={look.ink} />
    </g>
  );
}

/** What the presenter wears over the shoulders (V12-09), around the neck at (200, 360). */
function Outfit({ look, shade }: { look: AvatarLook; shade: string }) {
  const rich = look.style === "rich";
  const neckline = (to: number) => (
    <path d={`M166 360 L200 ${to} L234 360 Z`} fill={shade} />
  );
  switch (look.outfit) {
    case "hoodie":
      return (
        <g data-outfit="hoodie">
          <Inked on={rich} ink={look.ink}>
            <path
              d="M118 372 Q120 336 166 338 L234 338 Q280 336 282 372 Q262 432 200 440 Q138 432 118 372 Z"
              fill={mix(look.shirt, look.ink, 80)}
            />
          </Inked>
          <path
            d="M156 356 Q162 412 200 418 Q238 412 244 356 Z"
            fill={mix(look.shirt, look.ink, 58)}
          />
          {neckline(398)}
          <g
            stroke={look.light}
            strokeWidth={6}
            strokeLinecap="round"
            fill="none"
          >
            <path d="M172 430 Q170 456 174 482" />
            <path d="M228 430 Q230 452 226 470" />
          </g>
          <circle cx={174} cy={486} r={5} fill={look.light} />
          <circle cx={226} cy={474} r={5} fill={look.light} />
        </g>
      );
    case "blazer": {
      const lapel = mix(look.shirt, look.light, 72);
      return (
        <g data-outfit="blazer">
          <path d="M150 360 L200 520 L250 360 Z" fill={look.light} />
          {neckline(402)}
          <Inked on={rich} ink={look.ink}>
            <path
              d="M150 352 L118 382 L136 420 L124 432 L196 520 L200 498 L166 420 Z"
              fill={lapel}
            />
            <path
              d="M250 352 L282 382 L264 420 L276 432 L204 520 L200 498 L234 420 Z"
              fill={lapel}
            />
          </Inked>
          <path d="M286 452 L322 444 L326 456 L288 464 Z" fill={look.light} />
        </g>
      );
    }
    default:
      return (
        <>
          {neckline(404)}
          {rich && <Collar look={look} />}
        </>
      );
  }
}

/** The rich style's glints: two white strokes across each lens. */
function Glints({ look }: { look: AvatarLook }) {
  return (
    <g
      data-glint=""
      stroke={look.light}
      strokeWidth={5}
      strokeLinecap="round"
      opacity={0.85}
    >
      <path d="M140 204 L162 172 M152 210 L168 188" />
      <path d="M220 204 L242 172 M232 210 L248 188" />
    </g>
  );
}

/**
 * The avatar at the current frame. `height` is its height in px; the look
 * decides the framing (head only, or head and shoulders).
 */
export function Avatar({ height }: { height: number }) {
  const { look, cues, beats } = useAvatar();
  const ms = useTakeMs();
  const shape = mouthAt(cues, ms);
  const now = beats ? presenterAt(beats, ms) : undefined;
  const face: Face = now?.face ?? FACES.neutral;
  const { blinkMs, halo, movement } = fullLook(look);
  const eyes = eyeOpenness(ms, blinkMs) * face.eye;
  const s = ms / 1000;
  const sway = movement / 100;
  const tilt = Math.sin(s * 1.3) * 2 * sway;
  const bob = Math.sin(s * 2.1) * 4 * sway;
  const shade = mix(look.skin, look.ink, 82);
  const brow = shape === "D" || shape === "C" ? -4 : 0;
  const bust = look.framing === "bust";
  const rich = look.style === "rich";
  // url(#…) needs a plain id: React's has colons.
  const dots = `halftone-${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const dotted = `url(#${dots})`;
  // Arms only for head and shoulders, and only with beats (V11-02f).
  const arms = bust && now ? now.pose : undefined;
  const arm = (side: "left" | "right") =>
    arms && (
      <Arm
        arm={arms[side]}
        shoulder={SHOULDERS[side]}
        look={look}
        seconds={s}
      />
    );
  const behind = (side: "left" | "right") =>
    arms && !arms[side].front ? arm(side) : null;
  const inFront = (side: "left" | "right") =>
    arms?.[side].front ? arm(side) : null;
  return (
    <svg
      viewBox={bust ? "0 0 400 520" : "60 20 280 330"}
      height={height}
      role="img"
      aria-label="avatar"
      data-mouth={shape}
      {...(arms ? { "data-pose": "" } : {})}
      style={{ overflow: "visible" }}
      {...(rich ? { "data-style": "rich" } : {})}
    >
      {halo && <Halftone id={dots} look={look} />}
      {halo && (
        // Dots behind the presenter: only in looks stored before V12-16.
        <ellipse
          data-halo=""
          cx={bust ? 176 : 186}
          cy={bust ? 250 : 176}
          rx={bust ? 190 : 140}
          ry={bust ? 230 : 160}
          fill={dotted}
          opacity={0.3}
        />
      )}
      {bust && (
        <g transform={`translate(0 ${bob * 0.4})`}>
          <Inked on={rich} ink={look.ink}>
            <path
              d="M30 520 Q36 392 140 360 L260 360 Q364 392 370 520 Z"
              fill={look.shirt}
            />
          </Inked>
          {halo && (
            <path
              d="M262 362 Q362 394 368 518 L300 518 Q300 430 262 362 Z"
              fill={dotted}
              opacity={0.3}
            />
          )}
          <Outfit look={look} shade={shade} />
          {behind("left")}
          {behind("right")}
        </g>
      )}
      <g transform={`translate(0 ${bob}) rotate(${tilt} 200 330)`}>
        <Inked on={rich} ink={look.ink}>
          <rect x={166} y={296} width={68} height={72} rx={24} fill={shade} />
          <Hair look={look} back />
          <ellipse cx={96} cy={206} rx={18} ry={26} fill={shade} />
          <ellipse cx={304} cy={206} rx={18} ry={26} fill={shade} />
          <ellipse cx={200} cy={196} rx={106} ry={128} fill={look.skin} />
        </Inked>
        {halo && (
          // The shade under the chin, in halftone.
          <ellipse
            cx={200}
            cy={326}
            rx={40}
            ry={18}
            fill={dotted}
            opacity={0.35}
          />
        )}
        <Inked on={rich} ink={look.ink}>
          {look.beard && (
            <path
              d="M104 214 Q110 318 200 330 Q290 318 296 214 Q280 288 200 292 Q120 288 104 214 Z"
              fill={look.hair}
            />
          )}
          <Hair look={look} back={false} />
        </Inked>
        <g fill={look.hair}>
          <g transform={`translate(0 ${brow - face.browLeft})`}>
            <rect
              x={136}
              y={150}
              width={46}
              height={10}
              rx={5}
              {...(face.browTilt
                ? { transform: `rotate(${-face.browTilt} 136 155)` }
                : {})}
            />
          </g>
          <g transform={`translate(0 ${brow - face.browRight})`}>
            <rect
              x={218}
              y={150}
              width={46}
              height={10}
              rx={5}
              {...(face.browTilt
                ? { transform: `rotate(${face.browTilt} 264 155)` }
                : {})}
            />
          </g>
        </g>
        <g fill={look.ink}>
          <ellipse
            cx={160 + face.look.x}
            cy={190 + face.look.y}
            rx={11}
            ry={Math.max(1.5, 13 * eyes)}
          />
          <ellipse
            cx={240 + face.look.x}
            cy={190 + face.look.y}
            rx={11}
            ry={Math.max(1.5, 13 * eyes)}
          />
        </g>
        {eyes > 0.6 && (
          <g fill={look.light}>
            <circle cx={164 + face.look.x} cy={185 + face.look.y} r={3.5} />
            <circle cx={244 + face.look.x} cy={185 + face.look.y} r={3.5} />
          </g>
        )}
        {face.sweat > 0 && <Sweat look={look} opacity={face.sweat} />}
        {look.glasses && (
          <g fill="none" stroke={look.ink} strokeWidth={6}>
            <rect x={124} y={160} width={72} height={58} rx={18} />
            <rect x={204} y={160} width={72} height={58} rx={18} />
            <path d="M196 184 Q200 178 204 184" />
          </g>
        )}
        {look.glasses && rich && <Glints look={look} />}
        <path
          d="M200 206 Q192 230 200 236 Q206 238 210 234"
          fill="none"
          stroke={shade}
          strokeWidth={5}
          strokeLinecap="round"
        />
        <Mouth shape={shape} look={look} smile={face.smile} />
      </g>
      {bust && arms && (
        <g transform={`translate(0 ${bob * 0.4})`}>
          {inFront("left")}
          {inFront("right")}
        </g>
      )}
    </svg>
  );
}
