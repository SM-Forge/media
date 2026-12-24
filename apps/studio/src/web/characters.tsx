import type { AgentId } from "@media/schema";
import type { CSSProperties, ReactNode } from "react";

// The two characters of the loading scenes (V12-14), drawn for this Studio:
// no maker's logo or mascot. Each stands on 120 × 130, its feet at y = 130.

export type Mood = "awake" | "asleep" | "puzzled";

/** What an arm does: where it is, and how it moves. */
export interface Arm {
  pose: "rest" | "up" | "desk" | "head";
  move?: "pin" | "write" | "put" | "scratch";
}
const REST: Arm = { pose: "rest" };

const CLASS: Record<AgentId, string> = {
  "claude-cli": "claude",
  "codex-cli": "codex",
};
/** The class that carries a character's colours. */
export const agentClass = (agent: AgentId) => CLASS[agent];

export const delay = (seconds: number) =>
  ({ "--d": `${seconds}s` }) as CSSProperties;

/** Its path from the shoulder, and where the hand ends; the left side mirrors it. */
const ARMS: Record<Arm["pose"], [path: string, x: number, y: number]> = {
  rest: ["M99 98q14 8 9 24", 108, 122],
  up: ["M99 98q22-2 32-26", 131, 72],
  desk: ["M99 98q24 12 36 6", 135, 104],
  head: ["M99 98q28-14 2-46", 101, 52],
};

function Limb({ arm, held }: { arm: Arm; held?: ReactNode }) {
  const [path, x, y] = ARMS[arm.pose];
  return (
    <g className={`t-arm ${arm.move ? `t-${arm.move}` : ""}`}>
      {held && <g transform={`translate(${x} ${y})`}>{held}</g>}
      <path className="t-limb" d={path} />
      <circle className="t-body" cx={x} cy={y} r="7.5" />
    </g>
  );
}

const Glasses = () => (
  <>
    <circle className="t-glass" cx="45" cy="72" r="12.5" />
    <circle className="t-glass" cx="75" cy="72" r="12.5" />
  </>
);

const FACES: Record<AgentId, Record<Mood, ReactNode>> = {
  "claude-cli": {
    awake: (
      <>
        <g className="t-blink">
          <circle fill="#fff" cx="45" cy="72" r="10" />
          <circle fill="#fff" cx="75" cy="72" r="10" />
          <g className="t-look">
            <circle className="t-pupil" cx="45" cy="73" r="4.6" />
            <circle className="t-pupil" cx="75" cy="73" r="4.6" />
          </g>
        </g>
        <Glasses />
        <path className="t-glass" d="M57.5 70q2.500-2 5 0" />
        <path className="t-mouth" d="M54 94q6 5 12 0" />
      </>
    ),
    asleep: (
      <>
        <path className="t-mouth" d="M38 74q7 6 14 0M68 74q7 6 14 0" />
        <circle className="t-mouth" cx="60" cy="95" r="3" />
      </>
    ),
    puzzled: (
      <>
        <circle fill="#fff" cx="45" cy="72" r="10" />
        <circle fill="#fff" cx="75" cy="72" r="7.5" />
        <circle className="t-pupil" cx="47" cy="69" r="4.6" />
        <circle className="t-pupil" cx="76" cy="70" r="3.6" />
        <Glasses />
        <path className="t-mouth" d="M53 96q4-5 7 0t7 0" />
      </>
    ),
  },
  "codex-cli": {
    awake: (
      <g className="t-look">
        <path className="t-led" d="M43 63l9 8-9 8" />
        <path className="t-led t-caret" d="M62 80h14" />
      </g>
    ),
    asleep: <path className="t-led" opacity=".55" d="M40 73h14M66 73h14" />,
    puzzled: (
      <>
        <path className="t-led" d="M42 66l10 10m0-10l-10 10" />
        <path className="t-led" d="M66 66q0-6 7-6t7 6q0 5-7 8m0 7v.5" />
      </>
    ),
  },
};

const BODIES: Record<AgentId, ReactNode> = {
  "claude-cli": (
    <>
      <path
        className="t-leaf t-dark"
        d="M60 38C52 20 64 6 84 4c0 18-8 30-24 34z"
      />
      <path className="t-body" d="M18 130C10 78 24 34 60 34s50 44 42 96z" />
      <path
        className="t-light"
        opacity=".45"
        d="M36 130c-3-20 8-30 24-30s27 10 24 30z"
      />
      <circle className="t-dark" opacity=".35" cx="31" cy="90" r="5" />
      <circle className="t-dark" opacity=".35" cx="89" cy="90" r="5" />
    </>
  ),
  "codex-cli": (
    <>
      <path className="t-limb" style={{ strokeWidth: 4 }} d="M60 42V22" />
      <circle className="t-light" cx="60" cy="18" r="6.5" />
      <rect className="t-dark" x="10" y="62" width="100" height="22" rx="8" />
      <rect className="t-body" x="18" y="40" width="84" height="90" rx="20" />
      <rect fill="#10181c" x="28" y="51" width="64" height="42" rx="11" />
      <circle className="t-light" cx="50" cy="110" r="4" />
      <circle className="t-dark" cx="64" cy="110" r="4" />
    </>
  ),
};

export function Character({
  agent,
  mood = "awake",
  left = REST,
  right = REST,
  held,
}: {
  agent: AgentId;
  mood?: Mood;
  left?: Arm;
  right?: Arm;
  /** In its right hand. */
  held?: ReactNode;
}) {
  return (
    <g className={`${CLASS[agent]} t-${mood}`}>
      <ellipse fill="rgb(0 0 0 / .22)" cx="60" cy="131" rx="46" ry="5" />
      <g className="t-bob">
        <g transform="matrix(-1 0 0 1 120 0)">
          <Limb arm={left} />
        </g>
        {BODIES[agent]}
        {FACES[agent][mood]}
        <Limb arm={right} held={held} />
      </g>
    </g>
  );
}

/** Its face alone, small, for a list. */
export function AgentFace({ agent, mood }: { agent: AgentId; mood: Mood }) {
  return (
    <svg
      viewBox="8 0 104 104"
      className={`toon toon-face ${CLASS[agent]}`}
      data-mood={mood}
      aria-hidden="true"
    >
      <Character agent={agent} mood={mood} />
    </svg>
  );
}
