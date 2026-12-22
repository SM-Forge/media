import type { CSSProperties, ReactNode } from "react";
import {
  AbsoluteFill,
  interpolate,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { fade, useBrand } from "../brand.js";

/** 0 → 1 spring, starting `delay` frames into the scene. */
export function useEnter(delay = 0): number {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return spring({
    frame: frame - delay,
    fps,
    config: { damping: 14, mass: 0.7 },
  });
}

/** 0 → 1 between two frames, clamped. */
export function ramp(frame: number, from: number, to: number): number {
  return interpolate(frame, [from, to], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
}

/**
 * Background with a slowly drifting grid. The padding keeps content inside
 * the safe zone of the platforms' UI (top bar, captions, buttons; TRD §8).
 */
export function Stage({ children }: { children: ReactNode }) {
  const b = useBrand();
  const frame = useCurrentFrame();
  const shift = (frame * 0.4) % 60;
  return (
    <AbsoluteFill
      style={{
        background: b.palette.bg,
        fontFamily: b.font,
        color: b.palette.fg,
      }}
    >
      <AbsoluteFill
        style={{
          backgroundImage: `linear-gradient(${b.palette.grid} 2px, transparent 2px), linear-gradient(90deg, ${b.palette.grid} 2px, transparent 2px)`,
          backgroundSize: "60px 60px",
          backgroundPosition: `${shift}px ${shift}px`,
        }}
      />
      <AbsoluteFill
        style={{
          padding: "260px 90px 520px",
          justifyContent: "center",
          alignItems: "center",
        }}
      >
        {children}
      </AbsoluteFill>
    </AbsoluteFill>
  );
}

export function Card({
  children,
  style,
}: {
  children: ReactNode;
  style?: CSSProperties;
}) {
  const b = useBrand();
  const e = useEnter();
  return (
    <div
      style={{
        background: b.palette.card,
        borderRadius: b.radius,
        boxShadow: `0 24px 60px ${fade(b.palette.fg, 12)}`,
        padding: 56,
        width: "100%",
        boxSizing: "border-box",
        transform: `translateY(${interpolate(e, [0, 1], [80, 0])}px) scale(${interpolate(e, [0, 1], [0.94, 1])})`,
        opacity: e,
        ...style,
      }}
    >
      {children}
    </div>
  );
}

export function Highlight({ children }: { children: ReactNode }) {
  const b = useBrand();
  return (
    <span
      style={{
        background: b.palette.accentSoft,
        color: b.palette.accent,
        padding: "0 12px",
        borderRadius: 10,
      }}
    >
      {children}
    </span>
  );
}
