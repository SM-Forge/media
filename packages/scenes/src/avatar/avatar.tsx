import {
  generateLook,
  type AvatarLook,
  type MouthCue,
  type MouthShape,
} from "@media/schema";
import { createContext, useContext, type ReactNode } from "react";
import { useCurrentFrame, useVideoConfig } from "remotion";
import { useBrand } from "../brand.js";
import { mouthAt } from "./mouth.js";

// The channel's avatar (PRD FR-AV-1, V11-02a): a 2D vector character in SVG.
// Every colour comes from its look (data, `@media/schema`); the mouth follows
// the take's cues, the eyes blink and the head sways a little when idle.

export interface AvatarState {
  look: AvatarLook;
  /** Mouth cues over the whole take, sorted. */
  cues: readonly MouthCue[];
}

const AvatarContext = createContext<AvatarState | null>(null);
/** Where the current scene starts in the take (ms): the cues are on the take's clock. */
const SceneStartContext = createContext(0);

export function AvatarProvider({
  look,
  cues,
  children,
}: AvatarState & { children: ReactNode }) {
  return (
    <AvatarContext.Provider value={{ look, cues }}>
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

/** Blinks within a 6.6 s cycle: at 0 s and 3.7 s, so they do not feel mechanical. */
const BLINK_CYCLE_MS = 6600;
const BLINKS_AT_MS = [0, 3700];
const BLINK_MS = 160;

/** 1 open, 0 shut: a short blink twice in each cycle. */
export function eyeOpenness(ms: number): number {
  const phase = ms % BLINK_CYCLE_MS;
  for (const at of BLINKS_AT_MS) {
    const t = phase - at;
    if (t >= 0 && t < BLINK_MS)
      return Math.abs(t - BLINK_MS / 2) / (BLINK_MS / 2);
  }
  return 1;
}

const mix = (a: string, b: string, aPercent: number) =>
  `color-mix(in srgb, ${a} ${aPercent}%, ${b})`;

/** The mouth, centred on (200, 262). */
function Mouth({ shape, look }: { shape: MouthShape; look: AvatarLook }) {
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

/**
 * The avatar at the current frame. `height` is its height in px; the look
 * decides the framing (head only, or head and shoulders).
 */
export function Avatar({ height }: { height: number }) {
  const { look, cues } = useAvatar();
  const ms = useTakeMs();
  const shape = mouthAt(cues, ms);
  const eyes = eyeOpenness(ms);
  const s = ms / 1000;
  const tilt = Math.sin(s * 1.3) * 2;
  const bob = Math.sin(s * 2.1) * 4;
  const shade = mix(look.skin, look.ink, 82);
  const brow = shape === "D" || shape === "C" ? -4 : 0;
  const bust = look.framing === "bust";
  return (
    <svg
      viewBox={bust ? "0 0 400 520" : "60 20 280 330"}
      height={height}
      role="img"
      aria-label="avatar"
      data-mouth={shape}
      style={{ overflow: "visible" }}
    >
      {bust && (
        <g transform={`translate(0 ${bob * 0.4})`}>
          <path
            d="M30 520 Q36 392 140 360 L260 360 Q364 392 370 520 Z"
            fill={look.shirt}
          />
          <path d="M166 360 L200 404 L234 360 Z" fill={shade} />
        </g>
      )}
      <g transform={`translate(0 ${bob}) rotate(${tilt} 200 330)`}>
        <rect x={166} y={296} width={68} height={72} rx={24} fill={shade} />
        <Hair look={look} back />
        <ellipse cx={96} cy={206} rx={18} ry={26} fill={shade} />
        <ellipse cx={304} cy={206} rx={18} ry={26} fill={shade} />
        <ellipse cx={200} cy={196} rx={106} ry={128} fill={look.skin} />
        {look.beard && (
          <path
            d="M104 214 Q110 318 200 330 Q290 318 296 214 Q280 288 200 292 Q120 288 104 214 Z"
            fill={look.hair}
          />
        )}
        <Hair look={look} back={false} />
        <g fill={look.hair} transform={`translate(0 ${brow})`}>
          <rect x={136} y={150} width={46} height={10} rx={5} />
          <rect x={218} y={150} width={46} height={10} rx={5} />
        </g>
        <g fill={look.ink}>
          <ellipse cx={160} cy={190} rx={11} ry={Math.max(1.5, 13 * eyes)} />
          <ellipse cx={240} cy={190} rx={11} ry={Math.max(1.5, 13 * eyes)} />
        </g>
        {eyes > 0.6 && (
          <g fill={look.light}>
            <circle cx={164} cy={185} r={3.5} />
            <circle cx={244} cy={185} r={3.5} />
          </g>
        )}
        {look.glasses && (
          <g fill="none" stroke={look.ink} strokeWidth={6}>
            <rect x={124} y={160} width={72} height={58} rx={18} />
            <rect x={204} y={160} width={72} height={58} rx={18} />
            <path d="M196 184 Q200 178 204 184" />
          </g>
        )}
        <path
          d="M200 206 Q192 230 200 236 Q206 238 210 234"
          fill="none"
          stroke={shade}
          strokeWidth={5}
          strokeLinecap="round"
        />
        <Mouth shape={shape} look={look} />
      </g>
    </svg>
  );
}
