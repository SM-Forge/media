import React from "react";
import {
  AbsoluteFill,
  interpolate,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { useBrand } from "../brand.jsx";

export const useEnter = (delay = 0) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return spring({
    frame: frame - delay,
    fps,
    config: { damping: 14, mass: 0.7 },
  });
};

// Off-white background with a slowly drifting grid.
export const Stage = ({ children }) => {
  const b = useBrand();
  const frame = useCurrentFrame();
  const shift = (frame * 0.4) % 60;
  return (
    <AbsoluteFill
      style={{
        background: b.colors.bg,
        fontFamily: b.font,
        color: b.colors.fg,
      }}
    >
      <AbsoluteFill
        style={{
          backgroundImage: `linear-gradient(${b.colors.grid} 2px, transparent 2px), linear-gradient(90deg, ${b.colors.grid} 2px, transparent 2px)`,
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
};

export const Card = ({ children, style }) => {
  const b = useBrand();
  const e = useEnter();
  return (
    <div
      style={{
        background: b.colors.card,
        borderRadius: b.radius,
        boxShadow: "0 24px 60px rgba(20,24,40,0.12)",
        padding: 56,
        width: "100%",
        transform: `translateY(${interpolate(e, [0, 1], [80, 0])}px) scale(${interpolate(e, [0, 1], [0.94, 1])})`,
        opacity: e,
        ...style,
      }}
    >
      {children}
    </div>
  );
};

export const Highlight = ({ children }) => {
  const b = useBrand();
  return (
    <span
      style={{
        background: b.colors.accentSoft,
        color: b.colors.accent,
        padding: "0 12px",
        borderRadius: 10,
      }}
    >
      {children}
    </span>
  );
};
