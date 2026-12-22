import React from "react";
import {
  AbsoluteFill,
  interpolate,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";

// P0-01 hello render: 3 s, 1080×1920, 30 fps (TRD §8 frame format).
export const Hello = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const scale = spring({ frame, fps, config: { damping: 12 } });
  const opacity = interpolate(frame, [60, 90], [1, 0], {
    extrapolateLeft: "clamp",
  });
  return (
    <AbsoluteFill
      style={{
        background: "#101418",
        justifyContent: "center",
        alignItems: "center",
      }}
    >
      <div
        style={{
          color: "#f5f5f5",
          fontSize: 140,
          fontFamily: "sans-serif",
          transform: `scale(${scale})`,
          opacity,
        }}
      >
        hello
      </div>
    </AbsoluteFill>
  );
};
