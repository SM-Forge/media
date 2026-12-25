import type { CSSProperties, ReactNode } from "react";
import {
  AbsoluteFill,
  interpolate,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { fade, useBrand } from "../brand.js";
import { Camera, Grain, Ground, Vignette } from "../finish.js";
import { FULL_BOX, useLayout } from "../layout.js";
import { useMaybeLook } from "../look.js";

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
  const layout = useLayout();
  const look = useMaybeLook();
  const content = (
    <AbsoluteFill
      style={{
        padding: `${layout.top}px 90px ${layout.bottom}px`,
        justifyContent: "center",
        alignItems: "center",
      }}
    >
      {children}
    </AbsoluteFill>
  );
  return (
    <AbsoluteFill
      style={{
        background: b.palette.bg,
        fontFamily: b.font,
        color: b.palette.fg,
      }}
    >
      {look ? (
        // V12-25: a video with a look has its ground under every scene.
        <>
          <Ground />
          <Vignette />
          <Grain />
        </>
      ) : (
        <AbsoluteFill
          style={{
            backgroundImage: `linear-gradient(${b.palette.grid} 2px, transparent 2px), linear-gradient(90deg, ${b.palette.grid} 2px, transparent 2px)`,
            backgroundSize: "60px 60px",
            backgroundPosition: `${shift}px ${shift}px`,
          }}
        />
      )}
      {layout.scale === 1 ? (
        // As large as the scenes made for the looks, under the same camera.
        look ? (
          <Camera from={1.12} to={1.17}>
            {content}
          </Camera>
        ) : (
          content
        )
      ) : (
        // With a presenter (V11-02e): the same content box, as wide as the
        // frame allows once scaled, scaled into the area above the captions.
        <AbsoluteFill
          style={{
            padding: `${layout.top}px 0 ${layout.bottom}px`,
            justifyContent: "center",
            alignItems: "center",
          }}
        >
          <div
            data-content-box=""
            style={{
              flexShrink: 0,
              width: FULL_BOX.width / layout.scale,
              height: FULL_BOX.height,
              transform: `scale(${layout.scale})`,
              display: "flex",
              flexDirection: "column",
              justifyContent: "center",
              alignItems: "center",
            }}
          >
            {children}
          </div>
        </AbsoluteFill>
      )}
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
