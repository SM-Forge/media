import type { CSSProperties, ReactNode } from "react";
import { AbsoluteFill, random, useCurrentFrame } from "remotion";
import { fade } from "./brand.js";
import { useLook, type Look } from "./look.js";
import { lerp, useDuration, useSeed, useT } from "./time.js";

// V12-25: what makes a shot look finished (the owner's bar is the approved
// Voyager video): light, texture, depth, and a camera that never stands still.

const tile = (svg: string) =>
  `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;

const GRAIN = tile(
  `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="320"><filter id="n"><feTurbulence type="fractalNoise" baseFrequency=".82" numOctaves="2" stitchTiles="stitch"/><feColorMatrix values="0 0 0 0 .5  0 0 0 0 .5  0 0 0 0 .5  0 0 0 1.5 -.45"/></filter><rect width="320" height="320" filter="url(#n)"/></svg>`,
);
/** Long, soft fibres. */
const FIBRE = tile(
  `<svg xmlns="http://www.w3.org/2000/svg" width="700" height="700"><filter id="n"><feTurbulence type="fractalNoise" baseFrequency=".012 .19" numOctaves="3" seed="4" stitchTiles="stitch"/><feColorMatrix values="0 0 0 0 .35  0 0 0 0 .27  0 0 0 0 .16  0 0 0 1.1 -.42"/></filter><rect width="700" height="700" filter="url(#n)"/></svg>`,
);

/** Film grain over the whole frame: a still tile that jumps on every other frame. */
export function Grain({ amount = 0.2 }: { amount?: number }) {
  const step = Math.floor(useCurrentFrame() / 2);
  return (
    <AbsoluteFill
      style={{
        backgroundImage: GRAIN,
        backgroundPosition: `${Math.round(random(`gx${step}`) * 320)}px ${Math.round(random(`gy${step}`) * 320)}px`,
        opacity: amount,
        mixBlendMode: "overlay",
        pointerEvents: "none",
      }}
    />
  );
}

export function Vignette({ amount = 34 }: { amount?: number }) {
  const { side, ground, ink } = useLook();
  const shade = side === "dark" ? ground : ink;
  return (
    <AbsoluteFill
      style={{
        background: `radial-gradient(120% 82% at 50% 44%, transparent 55%, ${fade(shade, side === "dark" ? amount * 2 : amount * 0.55)})`,
        pointerEvents: "none",
      }}
    />
  );
}

/** Specks that drift at their own depth: stars at night, dust in the light elsewhere. */
export function Specks({
  n = 90,
  front = false,
}: {
  n?: number;
  /** In front of the picture: few, large and out of focus. */
  front?: boolean;
}) {
  const t = useT();
  const seed = useSeed();
  const { name, ink, glow, side, sober } = useLook();
  const speed = (front ? 26 : 12) * (sober ? 0.5 : 1);
  return (
    <AbsoluteFill style={{ pointerEvents: "none" }}>
      {Array.from({ length: n }, (_, i) => {
        const at = (k: string) => random(`${seed}${k}${i}`);
        const depth = at("z");
        const size = front ? 7 + depth * 20 : 1.5 + depth * 3.5;
        const y = (at("y") * 1960 - t * speed * (0.3 + depth * 2)) % 1960;
        return (
          <div
            key={i}
            style={{
              position: "absolute",
              left: at("x") * 1080 + Math.sin(t * 0.7 + i) * 8,
              top: y < 0 ? y + 1960 : y,
              width: size,
              height: size,
              borderRadius: "50%",
              background: side === "dark" ? ink : name === "paper" ? glow : ink,
              filter: front ? "blur(5px)" : undefined,
              opacity: front
                ? 0.05 + 0.1 * depth
                : (0.2 + 0.55 * depth * (0.6 + 0.4 * Math.sin(t * 3 + i))) *
                  (side === "dark" ? 1 : 0.28),
            }}
          />
        );
      })}
    </AbsoluteFill>
  );
}

function NightGround({ look, t }: { look: Look; t: number }) {
  return (
    <>
      <AbsoluteFill
        style={{
          background: `radial-gradient(880px 760px at ${lerp(38, 62, Math.sin(t * 0.25) / 2 + 0.5)}% 36%, ${look.glow}, transparent), radial-gradient(700px 500px at 80% 96%, ${fade(look.glow, 55)}, transparent)`,
        }}
      />
      <svg width={1080} height={1920} style={{ position: "absolute" }}>
        {[520, 800, 1110].map((r, i) => {
          const a = t * (0.16 - i * 0.03) + i * 1.9 - 2.4;
          return (
            <g key={r}>
              <circle
                cx={700}
                cy={1620}
                r={r}
                fill={
                  i === 0
                    ? fade(look.glow, look.side === "dark" ? 26 : 70)
                    : "none"
                }
                stroke={fade(look.ink, 11)}
                strokeWidth={2.5}
              />
              <circle
                cx={700 + Math.cos(a) * r}
                cy={1620 + Math.sin(a) * r}
                r={11 - i * 2}
                fill={fade(look.accent, 80)}
              />
            </g>
          );
        })}
      </svg>
      <Specks />
    </>
  );
}

/** Paper on a desk, with the light of a window crossing it. */
function PaperGround({ look, t }: { look: Look; t: number }) {
  return (
    <>
      <AbsoluteFill
        style={{
          background: `radial-gradient(1000px 900px at 30% 22%, ${look.glow}, transparent)`,
        }}
      />
      <AbsoluteFill
        style={{
          backgroundImage: FIBRE,
          opacity: look.side === "dark" ? 0.5 : 0.42,
          mixBlendMode: look.side === "dark" ? "screen" : "multiply",
        }}
      />
      <AbsoluteFill
        style={{
          background: `repeating-linear-gradient(104deg, transparent 0 150px, ${fade(look.glow, look.side === "dark" ? 34 : 70)} 210px 330px, transparent 390px 470px)`,
          backgroundSize: "200% 100%",
          transform: `translateX(${-60 + t * 9}px) scale(1.2)`,
          filter: "blur(26px)",
          maskImage: "radial-gradient(80% 60% at 62% 30%, black, transparent)",
          WebkitMaskImage:
            "radial-gradient(80% 60% at 62% 30%, black, transparent)",
        }}
      />
      <Specks n={36} />
    </>
  );
}

/** Flat, loud colour with one big shape that turns: rays, rings or stripes. */
function BoldGround({ look, t }: { look: Look; t: number }) {
  const shape = Math.floor(random(`${useSeed()}shape`) * 3);
  const soft = fade(look.glow, 48);
  const pattern = [
    `repeating-conic-gradient(from ${t * 5}deg at 50% 47%, ${soft} 0 9deg, transparent 9deg 24deg)`,
    `repeating-radial-gradient(circle at 50% 47%, ${soft} ${-t * 24}px ${90 - t * 24}px, transparent ${90 - t * 24}px ${230 - t * 24}px)`,
    `repeating-linear-gradient(118deg, ${soft} ${t * 20}px ${110 + t * 20}px, transparent ${110 + t * 20}px ${280 + t * 20}px)`,
  ][shape];
  return (
    <>
      <AbsoluteFill style={{ background: pattern }} />
      <AbsoluteFill
        style={{
          background: `radial-gradient(760px 760px at 50% 44%, ${fade(look.ground, 88)}, transparent)`,
        }}
      />
    </>
  );
}

/** Newsprint: ink dots that swell into the corners, and the rules of its columns. */
function PrintGround({ look, t }: { look: Look; t: number }) {
  const dots = (at: string) => ({
    backgroundImage: `radial-gradient(circle, ${fade(look.ink, look.side === "dark" ? 26 : 34)} 34%, transparent 38%)`,
    backgroundSize: "17px 17px",
    maskImage: at,
    WebkitMaskImage: at,
  });
  const drift = 6 + t * 1.2;
  return (
    <>
      <AbsoluteFill
        style={{
          background: `radial-gradient(1000px 900px at 50% 36%, ${look.glow}, transparent)`,
        }}
      />
      <AbsoluteFill
        style={dots(
          `radial-gradient(90% 46% at ${104 - drift}% 0%, black, transparent)`,
        )}
      />
      <AbsoluteFill
        style={dots(
          `radial-gradient(100% 44% at ${-4 + drift}% 100%, black, transparent)`,
        )}
      />
      <AbsoluteFill
        style={{
          backgroundImage: `linear-gradient(90deg, ${fade(look.ink, 13)} 2px, transparent 2px)`,
          backgroundSize: "300px 100%",
          backgroundPosition: "90px 0",
        }}
      />
    </>
  );
}

const GROUNDS = {
  night: NightGround,
  paper: PaperGround,
  bold: BoldGround,
  print: PrintGround,
};

/** The ground of a look, alive on its own. */
export function Ground() {
  const look = useLook();
  const t = useT();
  const Look = GROUNDS[look.name];
  return (
    <AbsoluteFill style={{ background: look.ground, overflow: "hidden" }}>
      <Look look={look} t={t} />
    </AbsoluteFill>
  );
}

/** The slow push of a camera on what a scene holds, with a hand behind it. */
export function Camera({
  children,
  from = 1,
  to = 1.05,
  style,
}: {
  children: ReactNode;
  from?: number;
  to?: number;
  style?: CSSProperties;
}) {
  const t = useT();
  const duration = useDuration();
  const { sober } = useLook();
  const hand = sober ? 1.5 : 4;
  return (
    <AbsoluteFill
      style={{
        transform: `translate(${Math.sin(t * 0.9) * hand}px, ${Math.cos(t * 1.2) * hand}px) scale(${lerp(from, to, Math.min(1.2, t / Math.max(duration, 0.1)))})`,
        transformOrigin: "50% 45%",
        ...style,
      }}
    >
      {children}
    </AbsoluteFill>
  );
}

/** A whole shot: its ground, what it holds, then vignette and grain on top. */
export function Shot({
  ground = <Ground />,
  children,
  over,
  zoom = 1.05,
}: {
  ground?: ReactNode;
  children?: ReactNode;
  /** In front of the camera's push: labels, stamps, the source. */
  over?: ReactNode;
  zoom?: number;
}) {
  const look = useLook();
  return (
    <AbsoluteFill
      data-shot={look.name}
      style={{
        background: look.ground,
        color: look.ink,
        overflow: "hidden",
      }}
    >
      {ground}
      <Camera to={zoom}>{children}</Camera>
      <Vignette />
      <Grain amount={look.name === "print" ? 0.3 : 0.2} />
      {over}
    </AbsoluteFill>
  );
}
