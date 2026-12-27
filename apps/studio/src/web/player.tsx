import { timecode } from "@media/schema";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type PointerEvent,
  type ReactNode,
  type SetStateAction,
} from "react";
import { Icon, type IconName } from "./icons.js";
import { useKeys } from "./keys.js";
import { RATES, usePlayback, type Playback } from "./playback.js";

/** A part of the timeline: a scene, a script section or a word. */
export interface Segment {
  startMs: number;
  endMs: number;
  label: string;
}

export function segmentAt(segments: readonly Segment[], ms: number): number {
  return segments.findLastIndex((s) => ms >= s.startMs);
}

/** Where a segment is on a line of `durationMs`. */
export const placed = (s: Segment, durationMs: number) => ({
  left: `${(s.startMs / durationMs) * 100}%`,
  width: `${((s.endMs - s.startMs) / durationMs) * 100}%`,
});

/** The timeline: its segments, the loop and the playhead; click or drag to move. */
export function Scrub({
  playback,
  segments,
  className = "",
}: {
  playback: Playback;
  segments: readonly Segment[];
  className?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const ms = usePlayback(playback, (s) => s.ms);
  const duration = usePlayback(playback, (s) => s.durationMs);
  const loopStart = usePlayback(playback, (s) => s.loop?.startMs ?? null);
  const loopEnd = usePlayback(playback, (s) => s.loop?.endMs ?? null);
  const at = segmentAt(segments, ms);
  const move = (e: PointerEvent) => {
    const { left, width } = box.current!.getBoundingClientRect();
    if (width > 0) playback.seek(((e.clientX - left) / width) * duration);
  };
  const percent = (value: number) =>
    `${duration > 0 ? (value / duration) * 100 : 0}%`;
  return (
    <div
      ref={box}
      className={`scrub ${className}`}
      role="slider"
      tabIndex={0}
      aria-label="Playhead"
      aria-valuemin={0}
      aria-valuemax={Math.round(duration / 1000)}
      aria-valuenow={Math.round(ms / 1000)}
      aria-valuetext={`${timecode(ms)}${segments[at] ? `, ${segments[at].label}` : ""}`}
      onPointerDown={(e) => {
        box.current!.setPointerCapture?.(e.pointerId);
        move(e);
      }}
      onPointerMove={(e) => {
        if (e.buttons === 1) move(e);
      }}
    >
      {duration > 0 &&
        segments.map((s, i) => (
          <span
            key={i}
            className={i === at ? "seg on" : "seg"}
            title={s.label}
            style={placed(s, duration)}
          />
        ))}
      {loopStart !== null && (
        <span
          className="loop"
          style={{
            left: percent(loopStart),
            width: loopEnd === null ? 2 : percent(loopEnd - loopStart),
          }}
        />
      )}
      <span className="playhead" style={{ left: percent(ms) }} />
    </div>
  );
}

function Control({
  icon,
  label,
  keys,
  on,
  onClick,
}: {
  icon: IconName;
  label: string;
  /** Its shortcut, for the tooltip. */
  keys?: string;
  on?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="btn ghost sm icon-only"
      aria-label={label}
      aria-pressed={on}
      title={keys ? `${label} (${keys})` : label}
      onClick={onClick}
    >
      <Icon name={icon} size={14} />
    </button>
  );
}

const LOOP_LABELS = {
  none: "Loop: start here",
  open: "Loop: end here",
  set: "Stop the loop",
} as const;

/** The shortcuts of everything that plays. */
export function usePlayerKeys(
  playback: Playback,
  {
    captions,
    fullscreen,
  }: {
    captions?: { toggle: () => void } | undefined;
    fullscreen?: (() => void) | undefined;
  },
) {
  useKeys({
    space: () => playback.toggle(),
    arrowleft: () => playback.nudge(-1_000),
    arrowright: () => playback.nudge(1_000),
    "shift+arrowleft": () => playback.nudge(-5_000),
    "shift+arrowright": () => playback.nudge(5_000),
    ",": () => playback.stepFrames(-1),
    ".": () => playback.stepFrames(1),
    l: playback.pressLoop,
    m: playback.toggleMute,
    ...(captions ? { "shift+c": captions.toggle } : {}),
    ...(fullscreen ? { "shift+f": fullscreen } : {}),
  });
}

/** Play, time, loop, speed, sound and full screen, with their shortcuts. */
export function Transport({
  playback,
  captions,
  fullscreen,
  children,
}: {
  playback: Playback;
  captions?: { on: boolean; toggle: () => void };
  fullscreen?: () => void;
  children?: ReactNode;
}) {
  const playing = usePlayback(playback, (s) => s.playing);
  const ms = usePlayback(playback, (s) => s.ms);
  const duration = usePlayback(playback, (s) => s.durationMs);
  const rate = usePlayback(playback, (s) => s.rate);
  const volume = usePlayback(playback, (s) => s.volume);
  const muted = usePlayback(playback, (s) => s.muted);
  const loop = usePlayback(playback, (s) =>
    !s.loop ? "none" : s.loop.endMs === null ? "open" : "set",
  );
  usePlayerKeys(playback, { captions, fullscreen });
  return (
    <div className="transport">
      <button
        type="button"
        className="play"
        aria-label={playing ? "Pause" : "Play"}
        title={`${playing ? "Pause" : "Play"} (Space)`}
        onClick={playback.toggle}
      >
        <Icon name={playing ? "pause" : "play"} size={14} />
      </button>
      <span className="mono">
        {timecode(ms)} <span className="muted">/ {timecode(duration)}</span>
      </span>
      <div className="actions">
        {children}
        {captions && (
          <Control
            icon="captions"
            label="Captions"
            keys="⇧C"
            on={captions.on}
            onClick={captions.toggle}
          />
        )}
        <Control
          icon="loop"
          label={LOOP_LABELS[loop]}
          keys="L"
          on={loop !== "none"}
          onClick={playback.pressLoop}
        />
        <select
          className="input"
          aria-label="Speed"
          title="Speed"
          value={rate}
          onChange={(e) => playback.setRate(Number(e.target.value))}
        >
          {RATES.map((r) => (
            <option key={r} value={r}>
              {r}×
            </option>
          ))}
        </select>
        <Control
          icon={muted ? "mute" : "volume"}
          label={muted ? "Turn the sound on" : "Mute"}
          keys="M"
          onClick={playback.toggleMute}
        />
        <input
          type="range"
          aria-label="Volume"
          title="Volume"
          min={0}
          max={1}
          step={0.05}
          value={muted ? 0 : volume}
          onChange={(e) => {
            const v = Number(e.target.value);
            playback.setSound(v, v === 0);
          }}
        />
        {fullscreen && (
          <Control
            icon="maximize"
            label="Full screen"
            keys="⇧F"
            onClick={fullscreen}
          />
        )}
      </div>
    </div>
  );
}

/** Where the open comments are, on a phone: to see, too small for a finger. */
export function CommentDots({
  at,
  playback,
}: {
  at: readonly number[];
  playback: Playback;
}) {
  const duration = usePlayback(playback, (s) => s.durationMs);
  if (duration <= 0) return null;
  return at.map((ms, i) => (
    <i
      key={i}
      className="comment-mark"
      aria-hidden="true"
      style={{ left: `${Math.min(1, ms / duration) * 100}%` }}
    />
  ));
}

/** Scenes as a list that follows the playhead; a click jumps there. */
export function SegmentList({
  playback,
  segments,
}: {
  playback: Playback;
  segments: readonly Segment[];
}) {
  const at = usePlayback(playback, (s) => segmentAt(segments, s.ms));
  return (
    <ol className="segments">
      {segments.map((s, i) => (
        <li key={i}>
          <button
            type="button"
            aria-current={i === at ? "true" : undefined}
            onClick={() => playback.seek(s.startMs)}
          >
            <span className="mono">{String(i + 1).padStart(2, "0")}</span>
            <span>{s.label}</span>
            <span className="mono">{timecode(s.startMs)}</span>
          </button>
        </li>
      ))}
    </ol>
  );
}

/** The spoken words: said ones are bright, the current one is marked, a click jumps. */
export function Words({
  playback,
  words,
}: {
  playback: Playback;
  words: readonly Segment[];
}) {
  const at = usePlayback(playback, (s) =>
    s.ms > 0 ? segmentAt(words, s.ms) : -1,
  );
  return (
    <p className="words">
      {words.map((w, i) => (
        <button
          key={i}
          type="button"
          className={i < at ? "said" : undefined}
          aria-current={i === at ? "true" : undefined}
          title={timecode(w.startMs)}
          onClick={() => playback.seek(w.startMs)}
        >
          {w.label}
        </button>
      ))}
    </p>
  );
}

/** A choice that is still there the next time the page is open. */
export function useKept(
  key: string,
  initial: string,
): [string, Dispatch<SetStateAction<string>>] {
  const [kept, keep] = useState(() => localStorage.getItem(key) ?? initial);
  useEffect(() => localStorage.setItem(key, kept), [key, kept]);
  return [kept, keep];
}

/** Remembers a panel or a layer as open or closed, for every video. */
export function useRemembered(
  key: string,
  initial: boolean,
): [boolean, () => void] {
  const [kept, keep] = useKept(key, initial ? "1" : "0");
  const toggle = useCallback(
    () => keep((was) => (was === "1" ? "0" : "1")),
    [keep],
  );
  return [kept === "1", toggle];
}
