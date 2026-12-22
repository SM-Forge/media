import React from "react";
import { interpolate, useCurrentFrame, useVideoConfig } from "remotion";
import { useBrand } from "../brand.jsx";
import { Card, Highlight, Stage, useEnter } from "./common.jsx";

// The 8 prototype scenes of the T4/T5 catalogue (spikes/t5/catalogue.mjs).
const TitleCard = ({ title, subtitle }) => {
  const b = useBrand();
  const e = useEnter(4);
  return (
    <Stage>
      <div style={{ textAlign: "center" }}>
        <div
          style={{
            fontSize: 112,
            fontWeight: 800,
            lineHeight: 1.05,
            letterSpacing: -2,
            transform: `scale(${0.9 + 0.1 * useEnter()})`,
          }}
        >
          {title}
        </div>
        {subtitle && (
          <div
            style={{
              marginTop: 40,
              fontSize: 52,
              color: b.colors.muted,
              opacity: e,
            }}
          >
            {subtitle}
          </div>
        )}
      </div>
    </Stage>
  );
};

const KineticText = ({ words, emphasis }) => {
  const frame = useCurrentFrame();
  const list = words.split(/\s+/);
  return (
    <Stage>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 24,
          justifyContent: "center",
          fontSize: 104,
          fontWeight: 800,
        }}
      >
        {list.map((w, i) => {
          const t = interpolate(frame, [i * 5, i * 5 + 8], [0, 1], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
          });
          const word = (
            <span
              style={{
                opacity: t,
                transform: `translateY(${(1 - t) * 40}px)`,
                display: "inline-block",
              }}
            >
              {w}
            </span>
          );
          return (
            <React.Fragment key={i}>
              {emphasis &&
              w.replace(/\W/g, "") === emphasis.replace(/\W/g, "") ? (
                <Highlight>{word}</Highlight>
              ) : (
                word
              )}
            </React.Fragment>
          );
        })}
      </div>
    </Stage>
  );
};

const BigNumber = ({ value, label, sourceNote }) => {
  const b = useBrand();
  const e = useEnter(3);
  return (
    <Stage>
      <Card style={{ textAlign: "center" }}>
        <div
          style={{
            fontSize: 220,
            fontWeight: 900,
            color: b.colors.accent,
            transform: `scale(${0.7 + 0.3 * e})`,
          }}
        >
          {value}
        </div>
        <div style={{ fontSize: 56, fontWeight: 600 }}>{label}</div>
        <div style={{ marginTop: 24, fontSize: 30, color: b.colors.muted }}>
          {sourceNote}
        </div>
      </Card>
    </Stage>
  );
};

const BulletList = ({ heading, items }) => {
  const b = useBrand();
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return (
    <Stage>
      <Card>
        <div style={{ fontSize: 64, fontWeight: 800, marginBottom: 32 }}>
          {heading}
        </div>
        {items.map((it, i) => {
          const t = interpolate(
            frame,
            [fps * 0.4 + i * fps * 0.5, fps * 0.7 + i * fps * 0.5],
            [0, 1],
            { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
          );
          return (
            <div
              key={i}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 24,
                fontSize: 50,
                margin: "22px 0",
                opacity: t,
                transform: `translateX(${(1 - t) * -60}px)`,
              }}
            >
              <div
                style={{
                  width: 22,
                  height: 22,
                  borderRadius: 11,
                  background: b.colors.accent,
                }}
              />
              {it}
            </div>
          );
        })}
      </Card>
    </Stage>
  );
};

const CodeSnippet = ({ language, code, caption }) => {
  const b = useBrand();
  const frame = useCurrentFrame();
  const shown = code.slice(0, Math.floor(frame * 2.2));
  return (
    <Stage>
      <Card style={{ background: b.colors.fg, color: b.colors.card }}>
        <div style={{ display: "flex", gap: 14, marginBottom: 28 }}>
          {[b.colors.warn, "#F5A524", "#30A46C"].map((c) => (
            <div
              key={c}
              style={{ width: 22, height: 22, borderRadius: 11, background: c }}
            />
          ))}
          <div
            style={{ marginLeft: "auto", fontSize: 28, color: b.colors.muted }}
          >
            {language}
          </div>
        </div>
        <pre
          style={{
            fontFamily: b.mono,
            fontSize: 40,
            lineHeight: 1.45,
            margin: 0,
            whiteSpace: "pre-wrap",
            minHeight: 300,
          }}
        >
          {shown}
        </pre>
      </Card>
      {caption && (
        <div style={{ marginTop: 40, fontSize: 46, fontWeight: 600 }}>
          {caption}
        </div>
      )}
    </Stage>
  );
};

const CompareSplit = ({ leftLabel, leftText, rightLabel, rightText }) => {
  const b = useBrand();
  const e2 = useEnter(10);
  const col = (label, text, accent, e) => (
    <div
      style={{
        flex: 1,
        background: b.colors.card,
        borderRadius: b.radius,
        padding: 40,
        opacity: e,
        transform: `translateY(${(1 - e) * 60}px)`,
        borderTop: `12px solid ${accent}`,
      }}
    >
      <div style={{ fontSize: 40, fontWeight: 800, color: accent }}>
        {label}
      </div>
      <div style={{ fontSize: 44, marginTop: 20, lineHeight: 1.25 }}>
        {text}
      </div>
    </div>
  );
  return (
    <Stage>
      <div style={{ display: "flex", gap: 32, width: "100%" }}>
        {col(leftLabel, leftText, b.colors.muted, useEnter())}
        {col(rightLabel, rightText, b.colors.accent, e2)}
      </div>
    </Stage>
  );
};

const ICON_PATHS = {
  bolt: "M13 2 3 14h7l-1 8 10-12h-7z",
  lock: "M6 10V7a6 6 0 0 1 12 0v3h1v12H5V10zm3 0h6V7a3 3 0 0 0-6 0z",
  warning: "M12 2 1 21h22zm-1 7h2v6h-2zm0 8h2v2h-2z",
  check: "M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z",
  clock:
    "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1 5v5.4l4 2.4-.8 1.3L11 13V7z",
  cpu: "M7 7h10v10H7zM9 1v4M15 1v4M9 19v4M15 19v4M1 9h4M1 15h4M19 9h4M19 15h4",
  git: "M21.6 11 13 2.4a1.4 1.4 0 0 0-2 0L9.2 4.2l2.3 2.3a1.7 1.7 0 0 1 2.1 2.1l2.2 2.2a1.7 1.7 0 1 1-1 1l-2.1-2v5.4a1.7 1.7 0 1 1-1.4 0V9.8a1.7 1.7 0 0 1-.9-2.2L8.2 5.3 2.4 11a1.4 1.4 0 0 0 0 2l8.6 8.6a1.4 1.4 0 0 0 2 0l8.6-8.6a1.4 1.4 0 0 0 0-2z",
  search:
    "M10 2a8 8 0 0 1 6.3 12.9l5.4 5.4-1.4 1.4-5.4-5.4A8 8 0 1 1 10 2zm0 2a6 6 0 1 0 0 12 6 6 0 0 0 0-12z",
};
const IconCallout = ({ icon, text }) => {
  const b = useBrand();
  const e = useEnter();
  return (
    <Stage>
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 48,
        }}
      >
        <div
          style={{
            width: 300,
            height: 300,
            borderRadius: 80,
            background: b.colors.accentSoft,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            transform: `rotate(${(1 - e) * -20}deg) scale(${e})`,
          }}
        >
          <svg viewBox="0 0 24 24" width="170" height="170">
            <path
              d={ICON_PATHS[icon]}
              fill={b.colors.accent}
              stroke={b.colors.accent}
              strokeWidth={icon === "cpu" ? 1.5 : 0}
            />
          </svg>
        </div>
        <div
          style={{
            fontSize: 66,
            fontWeight: 700,
            textAlign: "center",
            lineHeight: 1.15,
          }}
        >
          {text}
        </div>
      </div>
    </Stage>
  );
};

const CtaEnd = ({ keyword, line }) => {
  const b = useBrand();
  const frame = useCurrentFrame();
  const pulse = 1 + 0.04 * Math.sin(frame / 4);
  return (
    <Stage>
      <Card style={{ textAlign: "center" }}>
        <div style={{ fontSize: 44, color: b.colors.muted }}>Comment</div>
        <div
          style={{
            fontSize: 150,
            fontWeight: 900,
            color: b.colors.accent,
            transform: `scale(${pulse})`,
            margin: "20px 0",
          }}
        >
          {keyword}
        </div>
        <div style={{ fontSize: 50, fontWeight: 600 }}>{line}</div>
      </Card>
    </Stage>
  );
};

export const SCENE_COMPONENTS = {
  "title-card@1": TitleCard,
  "kinetic-text@1": KineticText,
  "big-number@1": BigNumber,
  "bullet-list@1": BulletList,
  "code-snippet@1": CodeSnippet,
  "compare-split@1": CompareSplit,
  "icon-callout@1": IconCallout,
  "cta-end@1": CtaEnd,
};
