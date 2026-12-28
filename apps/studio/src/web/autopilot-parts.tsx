import {
  AUTOPILOT_MODE_LABELS,
  type AutopilotMode,
  type AutopilotOverview,
  type ChannelAutopilot,
} from "@media/schema";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useApi } from "./api.js";
import { Icon, type IconName } from "./icons.js";
import "./autopilot-parts.css";

// What the pages of the Autopilot share (PRD FR-AP-*).

const KEY = ["autopilot", "overview"] as const;

export function useAutopilot() {
  const api = useApi();
  const cache = useQueryClient();
  const overview = useQuery({
    queryKey: KEY,
    queryFn: () => api.autopilot(),
    refetchInterval: 60_000,
  });
  return {
    overview,
    of: (channelId: string): ChannelAutopilot | undefined =>
      overview.data?.channels.find((c) => c.channelId === channelId),
    /** The answer to every change is the whole. */
    saved: (now: AutopilotOverview) => {
      cache.setQueryData(KEY, now);
      // The menu's count, the daily view, the week, and what waits for a yes.
      for (const key of ["autopilot", "one-yes", "posting"])
        void cache.invalidateQueries({ queryKey: [key] });
    },
  };
}

export const modeName = (mode: AutopilotMode) => AUTOPILOT_MODE_LABELS[mode];
export const count = (n: number, word: string) =>
  `${n} ${word}${n === 1 ? "" : "s"}`;

export function Card({
  title,
  actions,
  className = "",
  bare = false,
  children,
}: {
  title: string;
  actions?: ReactNode;
  className?: string;
  /** Its rows go to the edge. */
  bare?: boolean;
  children: ReactNode;
}) {
  return (
    <section className={`card ${className}`} aria-label={title}>
      <div className="card-head">
        <h2>{title}</h2>
        {actions && <div className="actions">{actions}</div>}
      </div>
      {bare ? children : <div className="card-body">{children}</div>}
    </section>
  );
}

export function Note({
  tone = "",
  icon,
  title,
  actions,
  children,
}: {
  tone?: "" | "warn" | "bad";
  icon: IconName;
  title: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className={`post-note ap-note ${tone}`} role="note">
      <Icon name={icon} size={16} />
      <div>
        <b>{title}</b>
        <span>{children}</span>
        {actions && <div className="actions">{actions}</div>}
      </div>
    </div>
  );
}

/** A number with a button on each side. At an end the button stays, so the focus does. */
export function Stepper({
  label,
  value,
  text,
  range: [min, max],
  step = 1,
  disabled = false,
  onChange,
}: {
  label: string;
  value: number;
  text: string;
  range: readonly [number, number];
  step?: number;
  disabled?: boolean;
  onChange: (value: number) => void;
}) {
  const button = (name: string, icon: IconName, to: number) => {
    const off = disabled || to < min || to > max;
    return (
      <button
        type="button"
        className="btn ghost sm icon-only"
        aria-label={`${name}: ${label}`}
        aria-disabled={off}
        onClick={() => {
          if (!off) onChange(to);
        }}
      >
        <Icon name={icon} size={13} />
      </button>
    );
  };
  return (
    <div className="ap-step" role="group" aria-label={label}>
      {button("Less", "chevronLeft", value - step)}
      <output>{text}</output>
      {button("More", "chevron", value + step)}
    </div>
  );
}

/** How full an AI's week is, what comes on top, and the owner's line. */
export function WeekBar({
  label,
  used,
  add = 0,
  line,
}: {
  label: string;
  used: number;
  add?: number;
  /** None: it is not the week, and has no line. */
  line?: number;
}) {
  const width = (n: number) => `${Math.min(100, Math.max(0, n))}%`;
  return (
    <div className="ap-bar" role="img" aria-label={label}>
      <i
        className={used >= (line ?? 100) ? "over" : ""}
        style={{ width: width(used) }}
      />
      {add > 0 && (
        <i
          className="add"
          style={{ left: width(used), width: width(Math.min(add, 100 - used)) }}
        />
      )}
      {line !== undefined && <u style={{ left: width(line) }} />}
    </div>
  );
}
