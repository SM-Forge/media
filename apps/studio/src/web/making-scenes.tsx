import type { AgentId, JobPhase, StepKind } from "@media/schema";
import { useId, type ReactNode } from "react";
import { Character, delay } from "./characters.js";
import { AGENT_LABELS } from "./labels.js";

// What a step's page shows while the step is being made (V12-14, FR-PL-10):
// drawings of 520 × 260 of what really happens. They only move with
// `transform` and `opacity`, and stand still for who asks for less motion.

const lines = (
  x: number,
  y: number,
  widths: number[],
  gap = 14,
  tone = "t-ln",
) =>
  widths.map((w, i) => (
    <path key={y + i * gap} className={tone} d={`M${x} ${y + i * gap}h${w}`} />
  ));
const times = (n: number, draw: (i: number) => ReactNode) =>
  Array.from({ length: n }, (_, i) => draw(i));
const Floor = () => <path className="t-floor" d="M30 242h460" />;

/** The six small scenes on a storyboard card, and on the frames of the film. */
const MINI: ReactNode[] = [
  <>
    {lines(6, 14, [22, 14], 9)}
    <text className="t-text" x="8" y="45" fontSize="19">
      3×
    </text>
  </>,
  <rect className="t-fill" x="6" y="22" width="24" height="16" rx="3" />,
  lines(6, 18, [20, 12, 17], 9, "t-lnc"),
  <circle className="t-fill" cx="18" cy="30" r="9" />,
  <>
    {lines(6, 24, [24], 9)}
    <rect className="t-fill" x="6" y="34" width="14" height="7" rx="3" />
  </>,
  <path
    key="bars"
    className="t-fill"
    d="M7 42V30h6v12zm9 0V22h6v20zm9 0V12h6v30z"
  />,
];

/** It scrolls a page and pins what it finds on a board. */
function Research({ agent }: { agent: AgentId }) {
  const clip = useId();
  const notes = [
    [368, 54],
    [430, 62],
    [370, 126],
    [432, 134],
  ] as const;
  return (
    <>
      <clipPath id={clip}>
        <rect x="38" y="84" width="150" height="112" />
      </clipPath>
      <rect className="t-card" x="30" y="56" width="166" height="148" rx="10" />
      <circle className="t-soft" cx="44" cy="70" r="3.5" />
      <circle className="t-soft" cx="55" cy="70" r="3.5" />
      <rect className="t-soft" x="68" y="64" width="112" height="12" rx="6" />
      <g clipPath={`url(#${clip})`}>
        <g className="t-scroll">
          {[0, 84].map((y) => (
            <g key={y} transform={`translate(0 ${y})`}>
              {lines(48, 98, [100, 128, 116])}
              <rect
                className="t-soft"
                x="48"
                y="132"
                width="60"
                height="34"
                rx="5"
              />
              {lines(118, 140, [50, 36])}
            </g>
          ))}
        </g>
      </g>
      <rect
        className="t-card"
        x="356"
        y="40"
        width="142"
        height="172"
        rx="10"
      />
      {notes.map(([x, y], i) => (
        <g key={x} className="t-pop" style={delay(i * 2 - 1)}>
          <rect className="t-paper" x={x} y={y} width="54" height="58" rx="5" />
          {lines(x + 9, y + 24, [34, 24, 30], 11, i % 2 ? "t-ln" : "t-lnc")}
          <circle className="t-fill" cx={x + 27} cy={y + 7} r="4" />
        </g>
      ))}
      <g transform="translate(212 111)">
        <Character
          agent={agent}
          left={{ pose: "up" }}
          right={{ pose: "up", move: "pin" }}
          held={
            <g transform="translate(2 -14)">
              <rect
                className="t-card"
                x="-11"
                y="-14"
                width="26"
                height="28"
                rx="4"
              />
              <circle className="t-fill" cx="2" cy="-9" r="3" />
            </g>
          }
        />
      </g>
    </>
  );
}

/** It writes at a desk, and the page fills up. */
function Script({ agent }: { agent: AgentId }) {
  const text = [
    [74, 112],
    [91, 92],
    [108, 104],
    [134, 114],
    [151, 70],
    [177, 100],
  ] as const;
  return (
    <>
      <rect
        className="t-card"
        x="332"
        y="28"
        width="146"
        height="180"
        rx="10"
      />
      <rect className="t-fill" x="348" y="44" width="54" height="9" rx="4.5" />
      {text.map(([y, w], i) => (
        <path
          key={y}
          className={`${i === 0 ? "t-lnc" : "t-ln"} t-draw`}
          pathLength="1"
          style={delay(i * 0.95 - 1)}
          d={`M348 ${y}h${w}`}
        />
      ))}
      <g transform="translate(127 80)">
        <Character
          agent={agent}
          left={{ pose: "desk" }}
          right={{ pose: "desk", move: "write" }}
          held={
            <g transform="rotate(28)">
              <rect
                fill="var(--accent)"
                x="-3.5"
                y="-34"
                width="7"
                height="38"
                rx="2"
              />
              <path fill="var(--fg-2)" d="M-3.500 4h7l-3.500 9z" />
            </g>
          }
        />
      </g>
      <path className="t-desk" fill="var(--bg-2)" d="M76 208h222v34H76z" />
      <rect
        className="t-desk"
        fill="var(--bg-4)"
        x="62"
        y="196"
        width="250"
        height="12"
        rx="5"
      />
      <path fill="var(--fg-2)" opacity=".55" d="M226 194h58l-8-8h-46z" />
    </>
  );
}

/** It puts the scenes on a board, one after the other. */
function Storyboard({ agent }: { agent: AgentId }) {
  return (
    <>
      <rect
        className="t-card"
        x="270"
        y="22"
        width="226"
        height="196"
        rx="10"
      />
      {MINI.map((mini, i) => {
        const x = 292 + (i % 3) * 66;
        const y = 36 + Math.floor(i / 3) * 88;
        return (
          <g key={`${x} ${y}`} transform={`translate(${x} ${y})`}>
            <rect className="t-slot" width="48" height="78" rx="6" />
            <g className="t-pop" style={delay(i * 1.33 - 1.4)}>
              <rect className="t-paper t-edge" width="48" height="78" rx="6" />
              <g transform="translate(5 10)">{mini}</g>
            </g>
          </g>
        );
      })}
      <g transform="translate(108 111)">
        <Character
          agent={agent}
          right={{ pose: "up", move: "put" }}
          held={
            <rect
              className="t-card"
              x="-6"
              y="-34"
              width="24"
              height="38"
              rx="4"
            />
          }
        />
      </g>
    </>
  );
}

/** It drops the posts, the cover and the hashtags in a box. */
function PublishPack({ agent }: { agent: AgentId }) {
  const things = [
    <>
      <rect className="t-fill" x="366" y="96" width="38" height="58" rx="5" />
      <path fill="#fff" d="M380 116l12 8-12 8z" />
    </>,
    <>
      <rect className="t-card" x="356" y="100" width="58" height="50" rx="5" />
      {lines(365, 114, [40, 30, 36], 11)}
    </>,
    <>
      <rect className="t-card" x="350" y="108" width="70" height="32" rx="16" />
      <text className="t-text" x="385" y="129" textAnchor="middle">
        #tag
      </text>
    </>,
  ];
  return (
    <>
      <path
        fill="var(--bg-2)"
        d="M318 158h136v78a6 6 0 0 1-6 6H324a6 6 0 0 1-6-6z"
      />
      {things.map((thing, i) => (
        <g
          key={`thing-${i + 1}`}
          className="t-drop"
          style={delay(i * 1.5 - 1.2)}
        >
          {thing}
        </g>
      ))}
      <path
        className="t-desk"
        fill="var(--bg-4)"
        d="M318 172h136v64a6 6 0 0 1-6 6H324a6 6 0 0 1-6-6z"
      />
      <path className="t-flap" d="M318 172l-34-18M454 172l34-18" />
      <rect
        fill="var(--accent)"
        opacity=".28"
        x="370"
        y="172"
        width="32"
        height="70"
      />
      <g transform="translate(140 111)">
        <Character agent={agent} right={{ pose: "up", move: "put" }} />
      </g>
    </>
  );
}

const BARS = [58, 84, 40, 96, 64, 78, 34, 60, 44, 26, 16];

/** The microphone, and the sound on both sides of it. */
function Microphone({ polishing }: { polishing: boolean }) {
  return (
    <>
      {[-1, 1].flatMap((side) =>
        BARS.map((bar, n) => {
          const h = polishing ? bar * 0.7 : bar;
          const x = (side < 0 ? 200 : 316) + side * n * 14;
          return (
            <rect
              key={x}
              className="t-wave"
              style={delay(-(n * 0.17 + (n % 3) * 0.2))}
              x={x}
              y={98 - h / 2}
              width="6"
              height={h}
              rx="3"
              fill={polishing ? "var(--green)" : "var(--accent)"}
            />
          );
        }),
      )}
      <g transform="translate(260 0)">
        <path className="t-floor" strokeWidth="5" d="M0 168v66M-34 240h68" />
        <path className="t-stand" d="M-32 112v18a32 32 0 0 0 64 0v-18" />
        <rect className="t-mic" x="-21" y="52" width="42" height="92" rx="21" />
        <path
          className="t-stand"
          style={{ strokeWidth: 3 }}
          d="M-12 78h24M-12 92h24M-12 106h24"
        />
        <circle fill="var(--red)" cx="0" cy="128" r="4" />
      </g>
      {polishing && (
        <g className="t-sweep" fill="var(--green)">
          <rect opacity=".13" x="60" y="40" width="54" height="118" rx="10" />
          <rect x="113" y="40" width="2" height="118" />
        </g>
      )}
    </>
  );
}

/** Each word finds its place in the sound. */
function Timing() {
  const words = [
    ["Every", 38, 76],
    ["word", 124, 56],
    ["finds", 190, 58],
    ["its", 258, 40],
    ["place", 308, 62],
    ["here", 380, 56],
  ] as const;
  return (
    <>
      {words.map(([word, x, w], i) => (
        <g key={word} className="t-word" style={delay(i * 0.5 - 3)}>
          <rect className="t-chip" x={x} y="76" width={w} height="34" rx="8" />
          <text
            className="t-text t-strong"
            x={x + w / 2}
            y="98"
            fontSize="14"
            textAnchor="middle"
          >
            {word}
          </text>
        </g>
      ))}
      {times(60, (i) => {
        const h = (i * 37) % 23;
        return (
          <rect
            key={i}
            className="t-soft"
            x={40 + i * 7.5}
            y={160 - h}
            width="3.5"
            height={2 * h + 5}
            rx="1.7"
          />
        );
      })}
      <path
        className="t-sweep"
        stroke="var(--accent)"
        strokeWidth="2.5"
        d="M40 124v72"
      />
    </>
  );
}

/** The mouth takes the shape of each sound. */
function Mouth() {
  const shapes: [string, ReactNode][] = [
    ["AH", <ellipse cx="260" cy="156" rx="24" ry="17" />],
    ["MM", <rect x="232" y="152" width="56" height="8" rx="4" />],
    ["OO", <circle cx="260" cy="156" r="11" />],
    ["EH", <path d="M230 148h60q-6 26-30 26t-30-26z" />],
  ];
  return (
    <>
      <circle className="t-chip t-edge" cx="260" cy="126" r="86" />
      <circle fill="var(--fg-2)" cx="230" cy="100" r="7" />
      <circle fill="var(--fg-2)" cx="290" cy="100" r="7" />
      {shapes.map(([sound, shape], i) => (
        <g
          key={sound}
          className="t-lip"
          style={delay(i * 0.4 - 1.6)}
          fill="var(--accent)"
        >
          {shape}
          <text className="t-text" x="386" y="130" fontSize="20">
            {sound}
          </text>
        </g>
      ))}
    </>
  );
}

const FILM = { x: 60, width: 400 };

function Strip({ exposed }: { exposed: boolean }) {
  const { x, width } = FILM;
  return (
    <>
      <rect
        x={x}
        y="62"
        width={width}
        height="112"
        rx="8"
        fill={exposed ? "var(--accent)" : "var(--bg-4)"}
        opacity={exposed ? 0.9 : 1}
      />
      {times(20, (i) => (
        <path
          key={i}
          fill="var(--bg)"
          d={`M${x + 7 + i * 20} 67h9v7h-9zm0 95h9v7h-9z`}
        />
      ))}
      {times(8, (i) => (
        <g key={i} transform={`translate(${x + 6 + i * 49} 80)`}>
          <rect
            width="45"
            height="76"
            rx="4"
            fill={exposed ? "#17120a" : "var(--bg-2)"}
          />
          {exposed && (
            <g transform="translate(4 10)">{MINI[i % MINI.length]}</g>
          )}
        </g>
      ))}
    </>
  );
}

/** The film is exposed as far as the render really is. */
function Film({
  phase,
  percent,
}: {
  phase: JobPhase | null;
  percent: number | null;
}) {
  const clip = useId();
  const rendered = phase === "checking" || phase === "uploading";
  const done = (FILM.width * (rendered ? 100 : (percent ?? 0))) / 100;
  return (
    <>
      <Strip exposed={false} />
      <clipPath id={clip}>
        <rect
          className="t-exposed"
          x={FILM.x}
          y="50"
          width={done}
          height="140"
        />
      </clipPath>
      <g clipPath={`url(#${clip})`} className="t-on-film">
        <Strip exposed />
      </g>
      <path
        className="t-head"
        style={{ transform: `translateX(${done}px)` }}
        d={`M${FILM.x} 50v136`}
      />
      {[62, 458].map((cx) => (
        <g key={cx} className="t-reel">
          <circle className="t-chip t-edge" cx={cx} cy="214" r="25" />
          {times(5, (i) => (
            <circle
              key={i}
              fill="var(--bg)"
              cx={cx + 14 * Math.cos((i * 2 * Math.PI) / 5)}
              cy={214 + 14 * Math.sin((i * 2 * Math.PI) / 5)}
              r="4.5"
            />
          ))}
        </g>
      ))}
      <text
        className="t-text t-strong"
        x="260"
        y="222"
        fontSize="26"
        textAnchor="middle"
      >
        {rendered ? "✓" : percent !== null && `${percent} %`}
      </text>
    </>
  );
}

function Voice({ phase }: { phase: JobPhase | null }) {
  if (phase === "timing") return <Timing />;
  if (phase === "mouth") return <Mouth />;
  return <Microphone polishing={phase === "polishing"} />;
}

/** The film above, the voice under it, and the sounds it lays on their moments. */
function Sounds({ agent }: { agent: AgentId }) {
  return (
    <>
      <rect
        className="t-card"
        x="230"
        y="46"
        width="266"
        height="158"
        rx="10"
      />
      {times(5, (i) => (
        <g key={i} transform={`translate(${244 + i * 49} 58)`}>
          <rect className="t-paper t-edge" width="42" height="56" rx="5" />
          <g transform="translate(3 2)">{MINI[i]}</g>
        </g>
      ))}
      {times(24, (i) => {
        const h = 8 + BARS[i % BARS.length]! / 5;
        return (
          <rect
            key={i}
            className="t-fill t-wave"
            style={delay(-i * 0.13)}
            x={246 + i * 10}
            y={136 - h / 2}
            width="4"
            height={h}
            rx="2"
          />
        );
      })}
      <path className="t-ln" d="M244 178h238" />
      {[250, 322, 398, 452].map((x, i) => (
        <g key={x} className="t-pop" style={delay(i * 1.33 - 1.4)}>
          <rect
            className="t-fill"
            x={x}
            y="166"
            width={[42, 58, 34, 26][i]}
            height="24"
            rx="6"
          />
        </g>
      ))}
      <g transform="translate(108 111)">
        <Character agent={agent} right={{ pose: "up", move: "put" }} />
      </g>
    </>
  );
}

const Snore = () => (
  <>
    {times(3, (i) => (
      <text
        key={i}
        className="t-text t-snore"
        style={delay(i * 1.3)}
        fontSize={15 + i * 3}
        x={272 + i * 7}
        y={122 - i * 5}
      >
        z
      </text>
    ))}
  </>
);

/** It sleeps next to the parcel that is next, to a clock at night, or alone. */
function Asleep({ agent, state }: { agent: AgentId; state: SceneState }) {
  return (
    <>
      {state === "queued" && (
        <>
          <rect
            className="t-card"
            x="308"
            y="150"
            width="120"
            height="62"
            rx="8"
          />
          <path className="t-slot" d="M340 150v62" />
          <text className="t-text" x="384" y="177" textAnchor="middle">
            Next up
          </text>
          {lines(358, 194, [50])}
        </>
      )}
      {state === "limit" && (
        <>
          <path
            fill="var(--accent)"
            opacity=".85"
            d="M424 50a30 30 0 1 0 22 46 25 25 0 0 1-22-46z"
          />
          <circle className="t-card" cx="360" cy="178" r="34" />
          <path
            className="t-stand"
            style={{ strokeWidth: 4 }}
            d="M360 178v-21M360 178l14 9"
          />
        </>
      )}
      <g transform="translate(170 111)">
        <Character agent={agent} mood="asleep" />
      </g>
      <Snore />
    </>
  );
}

/** The cable is out, and it wonders why. */
function Unplugged({ agent }: { agent: AgentId }) {
  return (
    <>
      <path
        className="t-stand"
        d="M64 236h70q18 0 18-14v-8M456 236h-88q-18 0-18-14v-8"
      />
      <path
        className="t-stand"
        style={{ strokeWidth: 3.5 }}
        d="M147 194v-9M157 194v-9"
      />
      <rect fill="var(--red)" x="142" y="194" width="20" height="22" rx="4" />
      <rect fill="var(--red)" x="338" y="192" width="24" height="24" rx="5" />
      <g transform="translate(192 111)">
        <Character
          agent={agent}
          mood="puzzled"
          right={{ pose: "head", move: "scratch" }}
        />
      </g>
      <text className="t-text t-question" x="312" y="104" fontSize="42">
        ?
      </text>
    </>
  );
}

/** One goes to sleep, the other comes in: played once. */
function Swap({ agent, from }: { agent: AgentId; from: AgentId }) {
  return (
    <>
      <g className="t-out">
        <g transform="translate(200 111)">
          <Character agent={from} mood="asleep" />
        </g>
      </g>
      <g className="t-bubble">
        <rect
          className="t-card"
          x="318"
          y="84"
          width="150"
          height="40"
          rx="12"
        />
        <text className="t-text" x="393" y="109" textAnchor="middle">
          Your turn, {AGENT_LABELS[agent]}
        </text>
      </g>
      <g className="t-in">
        <g transform="translate(200 111)">
          <Character agent={agent} right={{ pose: "up", move: "put" }} />
        </g>
      </g>
    </>
  );
}

/** It draws three upright pictures, one after the other. */
function Thumbnails({ agent }: { agent: AgentId }) {
  return (
    <>
      {times(3, (i) => (
        <g key={i} transform={`translate(${214 + i * 98} 52)`}>
          <rect className="t-card" width="86" height="153" rx="9" />
          <g className="t-pop" style={delay(i * 2 - 1)}>
            <rect
              className="t-soft"
              x="8"
              y={i === 1 ? 62 : 8}
              width="70"
              height="82"
              rx="5"
            />
            <circle
              className="t-fill"
              cx={i === 2 ? 58 : 34}
              cy={i === 1 ? 104 : 50}
              r="15"
            />
            <path
              className="t-ln"
              d={i === 1 ? "M10 22h64M10 40h40" : "M10 112h64M10 130h40"}
            />
          </g>
        </g>
      ))}
      <g transform="translate(72 111)">
        <Character
          agent={agent}
          left={{ pose: "up" }}
          right={{ pose: "up", move: "put" }}
        />
      </g>
    </>
  );
}

export type SceneState =
  "running" | "queued" | "limit" | "stopped" | "failed" | "swap";

const AT_WORK: Partial<
  Record<StepKind, (props: { agent: AgentId }) => ReactNode>
> = {
  research: Research,
  script: Script,
  storyboard: Storyboard,
  preview: Sounds,
  thumbnail: Thumbnails,
  publish_pack: PublishPack,
};
/** The steps an agent makes; the voice and the render are made by tools. */
export const isAgents = (kind: string) => kind in AT_WORK;

export function MakingScene({
  kind,
  state,
  agent,
  from,
  phase,
  percent,
}: {
  kind: StepKind;
  state: SceneState;
  agent: AgentId;
  /** Who `agent` takes over from. */
  from: AgentId | null;
  phase: JobPhase | null;
  percent: number | null;
}) {
  const AtWork = AT_WORK[kind];
  let scene: ReactNode;
  if (!AtWork)
    scene =
      kind === "voice" ? (
        <Voice phase={phase} />
      ) : (
        <Film phase={phase} percent={percent} />
      );
  else if (state === "running") scene = <AtWork agent={agent} />;
  else if (state === "failed") scene = <Unplugged agent={agent} />;
  else if (state === "swap" && from) scene = <Swap agent={agent} from={from} />;
  else scene = <Asleep agent={agent} state={state} />;
  // Without a character to sleep, the scene itself stands still.
  const still = !AtWork && state !== "running" ? " toon-still" : "";
  return (
    <svg
      viewBox="0 0 520 260"
      className={`toon${still}`}
      data-scene={state}
      aria-hidden="true"
    >
      <Floor />
      {scene}
    </svg>
  );
}
