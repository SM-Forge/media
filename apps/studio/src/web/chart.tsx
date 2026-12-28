import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";

// The line chart of the statistics (PRD FR-ST-2): one scale, a line for each
// platform that differs in colour and in its strokes, and what each point says
// for a mouse, a finger, the arrow keys and a screen reader. The page puts the
// same numbers in a table under it.

export interface Line {
  id: string;
  name: string;
  /** Null: not known; the line stops there. */
  values: readonly (number | null)[];
}

const LEFT = 42;
const RIGHT = 10;
const TOP = 10;
const BOTTOM = 24;

const short = (n: number) =>
  n >= 10_000
    ? `${(n / 1000).toLocaleString("en-GB", { maximumFractionDigits: 1 })}K`
    : n.toLocaleString("en-GB");

/** Round steps from 0 to at least `top`, five at most. */
export function scale(top: number): number[] {
  const rough = Math.max(top, 4) / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10]
    .map((s) => s * power)
    .find((s) => s >= rough && Number.isInteger(s))!;
  return Array.from(
    { length: Math.max(1, Math.ceil(top / step)) + 1 },
    (_, i) => i * step,
  );
}

/** The parts of a line without what is not known. */
function pieces(values: readonly (number | null)[]) {
  const found: { i: number; v: number }[][] = [];
  values.forEach((v, i) => {
    if (v === null) return;
    if (i > 0 && values[i - 1] !== null) found.at(-1)!.push({ i, v });
    else found.push([{ i, v }]);
  });
  return found;
}

function useWidth() {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  useEffect(() => {
    const el = box.current!;
    const fit = () => setWidth(el.clientWidth || 640);
    fit();
    if (typeof ResizeObserver === "undefined") return;
    const seen = new ResizeObserver(fit);
    seen.observe(el);
    return () => seen.disconnect();
  }, []);
  return [box, width] as const;
}

export function LineChart({
  label,
  lines,
  ticks,
  at,
  onAt,
  title,
  value = (v) => v.toLocaleString("en-GB"),
  band,
  children,
}: {
  label: string;
  lines: readonly Line[];
  /** What stands under some of the points. */
  ticks: readonly (readonly [index: number, text: string])[];
  /** The chosen point. */
  at: number;
  onAt: (index: number) => void;
  title: (index: number) => string;
  value?: (v: number) => string;
  /** From one point to another: the chosen part. */
  band?: readonly [from: number, to: number] | undefined;
  /** Under the plot, at its width. */
  children?: ReactNode;
}) {
  const [box, width] = useWidth();
  const [open, setOpen] = useState(false);
  const last = Math.max(0, ...lines.map((l) => l.values.length - 1));
  const steps = scale(
    Math.max(0, ...lines.flatMap((l) => l.values.map((v) => v ?? 0))),
  );
  const height = 230;
  const w = Math.max(1, width - LEFT - RIGHT);
  const h = height - TOP - BOTTOM;
  const x = (i: number) => LEFT + (last ? i / last : 0.5) * w;
  const y = (v: number) => TOP + h - (v / steps.at(-1)!) * h;
  const said = (l: Line) => {
    const v = l.values[at] ?? null;
    return v === null ? "not known" : value(v);
  };
  const go = (i: number) => onAt(Math.min(last, Math.max(0, i)));
  const point = (e: PointerEvent) => {
    const { left } = box.current!.getBoundingClientRect();
    go(Math.round(((e.clientX - left - LEFT) / w) * last));
    setOpen(true);
  };
  const key = (e: KeyboardEvent) => {
    const to = {
      ArrowRight: at + 1,
      ArrowUp: at + 1,
      ArrowLeft: at - 1,
      ArrowDown: at - 1,
      Home: 0,
      End: last,
    }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    go(to);
    setOpen(true);
  };
  const right = x(at) > width / 2;
  return (
    <div className="chart" ref={box}>
      <div
        className="chart-plot"
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={last}
        aria-valuenow={at}
        aria-valuetext={`${title(at)}: ${lines.map((l) => `${l.name} ${said(l)}`).join(", ")}`}
        onPointerDown={point}
        onPointerMove={(e) => {
          if (e.pointerType === "mouse" || e.buttons === 1) point(e);
        }}
        onPointerLeave={() => setOpen(false)}
        onBlur={() => setOpen(false)}
        onKeyDown={key}
      >
        <svg width={width} height={height} aria-hidden="true">
          {band && (
            <rect
              className="band"
              x={x(band[0])}
              y={TOP}
              width={Math.max(0, x(band[1]) - x(band[0]))}
              height={h}
            />
          )}
          {steps.map((v) => (
            <g key={v}>
              <path
                className={v ? "grid" : "grid base"}
                d={`M${LEFT} ${y(v)}h${w}`}
              />
              <text x={LEFT - 8} y={y(v) + 4} textAnchor="end">
                {short(v)}
              </text>
            </g>
          ))}
          {ticks.map(([i, text]) => (
            <text
              key={i}
              x={x(i)}
              y={height - 6}
              textAnchor={i === 0 ? "start" : i === last ? "end" : "middle"}
            >
              {text}
            </text>
          ))}
          {lines.map((l) =>
            pieces(l.values).map((piece) =>
              piece.length === 1 ? (
                <circle
                  key={piece[0]!.i}
                  className={`dot on-${l.id}`}
                  cx={x(piece[0]!.i)}
                  cy={y(piece[0]!.v)}
                  r={3}
                />
              ) : (
                <path
                  key={piece[0]!.i}
                  className={`line on-${l.id}`}
                  d={`M${piece.map((p) => `${x(p.i).toFixed(1)} ${y(p.v).toFixed(1)}`).join("L")}`}
                />
              ),
            ),
          )}
          <path className="cross" d={`M${x(at)} ${TOP}v${h}`} />
          {lines.map((l) => {
            const v = l.values[at] ?? null;
            return (
              v !== null && (
                <circle
                  key={l.id}
                  className={`dot on-${l.id}`}
                  cx={x(at)}
                  cy={y(v)}
                  r={4.5}
                />
              )
            );
          })}
        </svg>
        {open && (
          <div
            className="chart-tip"
            aria-hidden="true"
            style={
              right ? { right: width - x(at) + 12 } : { left: x(at) + 12 }
            }
          >
            <b>{title(at)}</b>
            {lines.map((l) => (
              <p key={l.id}>
                <Stroke id={l.id} />
                <b>{said(l)}</b> {l.name}
              </p>
            ))}
          </div>
        )}
      </div>
      {children && (
        <div style={{ margin: `0 ${RIGHT}px 0 ${LEFT}px` }}>{children}</div>
      )}
    </div>
  );
}

/** A piece of a line, as the chart draws it. */
export const Stroke = ({ id }: { id: string }) => (
  <svg className="stroke" width="20" height="8" aria-hidden="true">
    <path className={`line on-${id}`} d="M2 4h16" />
  </svg>
);
