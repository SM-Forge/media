import {
  nodesOf,
  readSvg,
  type CaptionWord,
  type DrawnNode,
  type Drawing,
} from "@media/schema";
import {
  createElement,
  useMemo,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  AbsoluteFill,
  Easing,
  interpolate,
  random,
  useCurrentFrame,
} from "remotion";
import { fade, useBrand, type Brand } from "./brand.js";
import { DRAWING_LIGHT } from "./drawing-grounds.js";
import { Specks } from "./finish.js";
import { useLook } from "./look.js";
import { clamp, cueTime, lerp, useCues, useSeed, useT } from "./time.js";

// V12-27 (ADR-M14): plays a drawing. It draws only the nodes `readSvg` lets
// through, moves them as the drawing says, and keeps every number in bounds.

const W = 1080;
const H = 1920;
const EASE = {
  out: Easing.out(Easing.cubic),
  in: Easing.in(Easing.cubic),
  inout: Easing.inOut(Easing.cubic),
  bounce: Easing.out(Easing.back(1.6)),
  linear: Easing.linear,
};

type Move = Drawing["moves"][number];
type Prop = Move["prop"];
/** How far each property may go. */
const BOUNDS: Record<Prop, readonly [number, number]> = {
  x: [-2500, 2500],
  y: [-2500, 2500],
  scale: [0, 8],
  scaleX: [0, 8],
  scaleY: [0, 8],
  rotate: [-1440, 1440],
  opacity: [0, 1],
  draw: [0, 1],
};
interface Beat {
  on: string | null;
  delayMs: number;
  forMs: number;
}
type Timed<T> = T & { at: number; end: number };

/** Beats with no word to land on follow each other. */
const SPREAD = 0.8;

/**
 * Each beat with its start and its end, in seconds of the scene. A long glide
 * that lands on a word may start before the scene does: it is then under way
 * as the scene opens, and still lands on time.
 */
export function timed<T extends Beat>(
  beats: readonly T[],
  starts: readonly number[],
): Timed<T>[] {
  return beats
    .map((b, i) => {
      const at = starts[i]! + clamp(b.delayMs, -15_000, 15_000) / 1000;
      return { ...b, at, end: at + clamp(b.forMs, 30, 15_000) / 1000 };
    })
    .sort((a, b) => a.at - b.at);
}

export function useTimed<T extends Beat>(beats: readonly T[]): Timed<T>[] {
  const words = [...new Set(beats.map((b) => b.on))];
  const starts = useCues(
    beats.map((b) => b.on),
    (i) => {
      const on = beats[i]!.on;
      return on === null ? 0 : words.indexOf(on) * SPREAD;
    },
  );
  return timed(beats, starts);
}

/** Where a property is at `t`: at its first `from` until its first move, then where the last one left it. */
export function valueAt(
  moves: readonly Timed<Move>[],
  t: number,
): number | undefined {
  const first = moves[0];
  if (!first) return undefined;
  let value = first.from;
  for (const m of moves)
    if (t >= m.at)
      value = interpolate(t, [m.at, m.end], [m.from, m.to], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
        easing: EASE[m.ease],
      });
  const [low, high] = BOUNDS[first.prop];
  return clamp(value, low, high);
}

/** Where the camera is at `t`: the first stop is the opening frame, and it never stands still. */
export function cameraAt(
  stops: readonly Timed<Drawing["camera"][number]>[],
  t: number,
) {
  let x = W / 2;
  let y = H / 2;
  let zoom = 1;
  stops.forEach((s, i) => {
    const p =
      i === 0 ? 1 : EASE.inout(clamp((t - s.at) / (s.end - s.at), 0, 1));
    x = lerp(x, clamp(s.x, 0, W), p);
    y = lerp(y, clamp(s.y, 0, H), p);
    zoom = lerp(zoom, clamp(s.zoom, 1, 2.4), p);
  });
  const hit = stops.findLast((s) => s.shake > 0 && t >= s.at && t < s.at + 0.5);
  return {
    x,
    y,
    zoom: zoom * (1.02 + Math.min(t, 15) * 0.006),
    shake: hit ? Math.min(40, hit.shake) * (1 - (t - hit.at) / 0.5) : 0,
  };
}

const REST_S = 1.5;
/**
 * The moments longer than 1.5 s in which nothing changes: no movement starts
 * or runs, the camera stays, no word lands. Loops and particles do not count.
 */
export function drawingRests(
  drawing: Drawing,
  words: readonly CaptionWord[],
  durationS: number,
): { from: number; to: number }[] {
  const at = (b: Beat) =>
    b.on === null ? 0 : (cueTime(words, b.on, 0, durationS * 1000) ?? 0);
  const runs = [
    ...drawing.moves.filter((m) => Math.abs(m.to - m.from) > 0.01),
    ...drawing.words,
    ...drawing.camera,
  ];
  const beats = timed(runs as Beat[], runs.map(at));
  const rests = [];
  let busy = 0;
  for (const b of [...beats, { at: durationS, end: durationS }]) {
    if (b.at - busy > REST_S)
      rests.push({ from: busy, to: Math.min(b.at, durationS) });
    // A long glide is a change at its start; after that the eye has seen it.
    busy = Math.max(busy, Math.min(b.end, b.at + 2));
  }
  return rests;
}

const camel = (name: string) =>
  name.startsWith("data-")
    ? name
    : name.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());

interface Playing {
  t: number;
  /** Ids are the drawing's own: two drawings can be on screen during a cut. */
  own: (id: string) => string;
  moves: ReadonlyMap<string, Timed<Move>[]>;
  drawing: Drawing;
  brand: Brand;
  plane: (depth: number) => string;
  shadow: string;
}

const keyOf = (id: string, prop: string) => `${id} ${prop}`;

function attributes(node: DrawnNode, play: Playing): Record<string, unknown> {
  const props: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(node.attrs)) {
    const target = /^url\(#(.+)\)$/.exec(value)?.[1];
    props[camel(name)] =
      name === "id"
        ? play.own(value)
        : name === "font-family"
          ? value === "mono"
            ? play.brand.mono
            : play.brand.font
          : target === undefined
            ? value
            : `url(#${play.own(target)})`;
  }
  return props;
}

function draw(
  node: DrawnNode,
  key: number,
  play: Playing,
  top: boolean,
): ReactNode {
  const { t, drawing } = play;
  const props = attributes(node, play);
  const id = node.attrs.id;
  const value = (prop: Prop) =>
    id === undefined
      ? undefined
      : valueAt(play.moves.get(keyOf(id, prop)) ?? [], t);
  const drawn = value("draw");
  if (drawn !== undefined)
    Object.assign(props, {
      pathLength: 1,
      strokeDasharray: "1 1.2",
      strokeDashoffset: 1 - drawn,
      ...(drawn <= 0.001 ? { strokeOpacity: 0 } : {}),
    });
  if (value("opacity") !== undefined) delete props.opacity;
  if (node.name === "svg")
    Object.assign(props, {
      viewBox: `0 0 ${W} ${H}`,
      width: W,
      height: H,
      x: undefined,
      y: undefined,
      style: { position: "absolute", inset: 0 },
    });
  let out: ReactNode = createElement(
    node.name,
    { ...props, key },
    ...node.children.map((c, i) =>
      typeof c === "string" ? c : draw(c, i, play, node.name === "svg"),
    ),
  );
  if (id !== undefined) {
    const loops = drawing.loops.filter((l) => l.id === id);
    const finish = drawing.finish.filter((f) => f.id === id);
    const moved = [...play.moves.keys()].some(
      (k) => k.startsWith(`${id} `) && k !== keyOf(id, "draw"),
    );
    if (loops.length + finish.length > 0 || moved) {
      const sway = (prop: string) =>
        loops
          .filter((l) => l.prop === prop)
          .reduce(
            (sum, l) =>
              sum +
              l.amount *
                Math.sin(
                  ((t * 1000) / Math.max(200, l.everyMs)) * Math.PI * 2 +
                    random(l.id) * 6,
                ),
            0,
          );
      const v = (prop: Prop, rest: number) => value(prop) ?? rest;
      const scale = v("scale", 1) * (1 + clamp(sway("scale"), -0.5, 0.5));
      const filter = finish
        .map(({ kind, amount: a }) =>
          kind === "shadow"
            ? `drop-shadow(0 ${clamp(a, 0, 40)}px ${clamp(a * 1.2, 0, 60)}px ${play.shadow})`
            : kind === "glow"
              ? `drop-shadow(0 0 ${clamp(a, 0, 60)}px ${drawing.light})`
              : `blur(${clamp(a, 0, 16)}px)`,
        )
        .join(" ");
      const style: CSSProperties = {
        transformBox: "fill-box",
        transformOrigin: `${value("scaleX") !== undefined ? "0%" : "50%"} ${value("scaleY") !== undefined ? "100%" : "50%"}`,
        transform: `translate(${v("x", 0) + sway("x")}px, ${v("y", 0) + sway("y")}px) rotate(${v("rotate", 0) + sway("rotate")}deg) scale(${scale * v("scaleX", 1)}, ${scale * v("scaleY", 1)})`,
        opacity: clamp(v("opacity", 1) + sway("opacity"), 0, 1),
        ...(filter ? { filter } : {}),
      };
      out = (
        <g key={key} style={style}>
          {out}
        </g>
      );
    }
  }
  if (top && node.name !== "defs")
    out = (
      <g
        key={key}
        transform={play.plane(
          clamp(Number(node.attrs["data-depth"] ?? 0.6), 0, 1),
        )}
      >
        {out}
      </g>
    );
  return out;
}

function Particles({
  value: q,
  seed,
}: {
  value: Timed<Drawing["particles"][number]>;
  seed: string;
}) {
  const t = useT();
  if (t < q.at || t > q.end + 1) return null;
  return Array.from({ length: Math.floor(clamp(q.count, 0, 90)) }, (_, i) => {
    const r = (k: string) => random(`${seed}${k}${i}`);
    const life =
      q.kind === "sparks" ? 0.7 : q.kind === "drips" ? 1.1 : 2.6 + r("l") * 2;
    const age =
      q.kind === "sparks" ? t - q.at : (t - q.at + r("o") * life) % life;
    const u = age / life;
    if (u > 1) return null;
    const x = q.x + r("x") * q.width;
    const y = q.y + r("y") * q.height;
    if (q.kind === "bubbles")
      return (
        <circle
          key={i}
          cx={x + Math.sin(t * 2 + i) * 14}
          cy={q.y + q.height * (1 - u)}
          r={7 + r("s") * 20}
          fill="none"
          stroke={q.colour}
          strokeWidth={3}
          opacity={0.65 * (1 - u)}
        />
      );
    const angle = r("a") * Math.PI * 2;
    const far = u * (120 + r("v") * 320);
    const speck = {
      drips: {
        cx: x,
        cy: q.y + u * u * q.height,
        size: 2.5 + r("s") * 3,
        opacity: u < 0.08 ? 0 : 0.9 * (1 - u ** 4),
      },
      sparks: {
        cx: q.x + q.width / 2 + Math.cos(angle) * far,
        cy: q.y + q.height / 2 + Math.sin(angle) * far + u * u * 160,
        size: 2 + r("s") * 5,
        opacity: 1 - u,
      },
      smoke: {
        cx: x + u * 70,
        cy: y - u * 260,
        size: 50 + u * 140,
        opacity: 0.2 * Math.sin(u * Math.PI),
      },
      dust: {
        cx: x + Math.sin(t + i) * 24,
        cy: y - u * 70,
        size: 3 + r("s") * 6,
        opacity: 0.55 * Math.sin(u * Math.PI),
      },
    }[q.kind];
    return (
      <ellipse
        key={i}
        cx={speck.cx}
        cy={speck.cy}
        rx={speck.size}
        ry={speck.size * (q.kind === "drips" ? 2 + u * 4 : 1)}
        fill={q.colour}
        opacity={speck.opacity}
        style={q.kind === "smoke" ? { filter: "blur(22px)" } : undefined}
      />
    );
  });
}

/** Shafts of light from the surface. */
function Shafts() {
  const t = useT();
  return [0, 1, 2, 3].map((k) => (
    <div
      key={k}
      style={{
        position: "absolute",
        left: 260 + k * 210,
        top: -200,
        width: 120 + k * 30,
        height: 1700,
        background: `linear-gradient(${fade("white", 22)}, transparent)`,
        transform: `rotate(${14 + Math.sin(t * 0.5 + k) * 3}deg)`,
        filter: "blur(26px)",
      }}
    />
  ));
}

/** What is behind a drawing, when it is not the look's own ground. */
export function DrawingGroundView({
  ground,
}: {
  ground: keyof typeof DRAWING_LIGHT;
}) {
  return (
    <AbsoluteFill
      style={{ background: DRAWING_LIGHT[ground], overflow: "hidden" }}
    >
      {ground === "night" && <Specks n={110} />}
      {ground === "deep" && <Shafts />}
    </AbsoluteFill>
  );
}

/** The drawing itself, under its own camera. */
export function DrawingView({ drawing }: { drawing: Drawing }) {
  const t = useT();
  const frame = useCurrentFrame();
  const seed = useSeed();
  const brand = useBrand();
  const look = useLook();
  const root = useMemo(() => readSvg(drawing.svg).root, [drawing.svg]);
  const prefix = useMemo(
    () => `d${Math.floor(random(`${seed}ids`) * 1e9).toString(36)}-`,
    [seed],
  );
  const list = useTimed(drawing.moves);
  const stops = useTimed(drawing.camera);
  const specks = useTimed(drawing.particles);
  const known = new Set([...nodesOf(root)].map((n) => n.attrs.id));
  const moves = new Map<string, Timed<Move>[]>();
  for (const m of list)
    if (known.has(m.id)) {
      const key = keyOf(m.id, m.prop);
      moves.set(key, [...(moves.get(key) ?? []), m]);
    }
  const camera = cameraAt(stops, t);
  const jolt = look.sober ? 0 : camera.shake;
  const sx = (random(`${seed}sx${frame}`) - 0.5) * 2 * jolt;
  const sy = (random(`${seed}sy${frame}`) - 0.5) * 2 * jolt;
  const cx = clamp(camera.x, W / 2 / camera.zoom, W - W / 2 / camera.zoom);
  const cy = clamp(camera.y, H / 2 / camera.zoom, H - H / 2 / camera.zoom);
  /** Near planes move more than far ones. */
  const plane = (depth: number) => {
    const k = 0.55 + 0.6 * depth;
    const zoom = 1 + (camera.zoom - 1) * k;
    const pull = zoom > 1 ? k * (camera.zoom / zoom) : 0;
    return `translate(${W / 2 + sx * k} ${H / 2 + sy * k}) scale(${zoom}) translate(${-(W / 2 + (cx - W / 2) * pull)} ${-(H / 2 + (cy - H / 2) * pull)})`;
  };
  const play: Playing = {
    t,
    own: (id) => prefix + id,
    moves,
    drawing,
    brand,
    plane,
    shadow: fade("black", 50),
  };
  return (
    <AbsoluteFill data-drawing style={{ overflow: "hidden" }}>
      {draw(root, 0, play, false)}
      <svg width={W} height={H} style={{ position: "absolute", inset: 0 }}>
        <g transform={plane(0.7)}>
          {specks.map((q, i) => (
            <Particles key={i} value={q} seed={`${seed}p${i}`} />
          ))}
        </g>
      </svg>
    </AbsoluteFill>
  );
}
