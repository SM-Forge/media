import React from "react";
import { AbsoluteFill, Audio, Sequence, staticFile } from "remotion";
import { BrandProvider, SANDBOX_BRAND } from "./brand.jsx";
import { Captions } from "./Captions.jsx";
import { SCENE_COMPONENTS } from "./scenes/index.jsx";

const f = (ms, fps) => Math.round((ms / 1000) * fps);

export const Storyboard = ({ storyboard }) => {
  const { fps } = storyboard;
  return (
    <BrandProvider brand={SANDBOX_BRAND}>
      <AbsoluteFill>
        {storyboard.scenes.map((s) => {
          const Scene = SCENE_COMPONENTS[s.scene];
          return (
            <Sequence
              key={s.id}
              from={f(s.startMs, fps)}
              durationInFrames={f(s.endMs, fps) - f(s.startMs, fps)}
            >
              <Scene {...s.props} />
            </Sequence>
          );
        })}
        <Captions words={storyboard.captions.words} maxWords={3} />
        <Audio src={staticFile(storyboard.audio.assetId)} />
      </AbsoluteFill>
    </BrandProvider>
  );
};
