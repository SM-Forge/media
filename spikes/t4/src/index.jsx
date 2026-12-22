import React from "react";
import { Composition, registerRoot } from "remotion";
import { Storyboard } from "./Storyboard.jsx";

const Root = () => (
  <Composition
    id="Storyboard"
    component={Storyboard}
    width={1080}
    height={1920}
    fps={30}
    durationInFrames={1}
    defaultProps={{ storyboard: null }}
    calculateMetadata={({ props }) => ({
      durationInFrames: Math.round(
        (props.storyboard.audio.durationMs / 1000) * props.storyboard.fps,
      ),
      fps: props.storyboard.fps,
    })}
  />
);
registerRoot(Root);
