import React from "react";
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";
import { useBrand } from "./brand.jsx";

// Word-by-word captions, current word highlighted, at most `maxWords` on
// screen, inside the safe zone (PRD FR-RD-3; prototype margins).
export const Captions = ({ words, maxWords = 3 }) => {
  const b = useBrand();
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const ms = (frame / fps) * 1000;
  const current = words.findIndex((w) => ms >= w.startMs && ms < w.endMs);
  const idx =
    current >= 0 ? current : words.findLastIndex((w) => w.endMs <= ms);
  if (idx < 0) return null;
  const start = Math.floor(idx / maxWords) * maxWords;
  const chunk = words.slice(start, start + maxWords);
  return (
    <AbsoluteFill
      style={{
        justifyContent: "flex-end",
        alignItems: "center",
        paddingBottom: 420,
      }}
    >
      <div
        style={{
          display: "flex",
          gap: 18,
          fontFamily: b.font,
          fontSize: 72,
          fontWeight: 800,
        }}
      >
        {chunk.map((w, i) => {
          const on = start + i === current;
          return (
            <span
              key={i}
              style={{
                padding: "4px 16px",
                borderRadius: 14,
                background: on ? b.colors.accent : "rgba(255,255,255,0.85)",
                color: on ? b.colors.card : b.colors.fg,
              }}
            >
              {w.text}
            </span>
          );
        })}
      </div>
    </AbsoluteFill>
  );
};
