import interUrl from "@fontsource-variable/inter/files/inter-latin-wght-normal.woff2";
import monoUrl from "@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2";
import serifItalicUrl from "@fontsource/instrument-serif/files/instrument-serif-latin-400-italic.woff2";
import { useState } from "react";
import {
  cancelRender,
  Composition,
  continueRender,
  delayRender,
  registerRoot,
} from "remotion";
import {
  ACCENT_SERIF,
  DEFAULT_BRAND_KIT,
  STORYBOARD_COMPOSITION_ID,
  StoryboardVideo,
  storyboardFrames,
  type StoryboardVideoProps,
} from "../src/index.js";

// The final render's Remotion root (TRD §7 `final`, PRD FR-RD-2): one
// composition, the same StoryboardVideo the preview plays, sized by the
// storyboard it is given. Fonts are bundled from npm (OFL) under the
// default brand kit's names, as in the preview and the snapshots.

function useFonts(): void {
  const [handle] = useState(() => delayRender("fonts"));
  useState(() => {
    const faces = [
      new FontFace(DEFAULT_BRAND_KIT.font, `url(${interUrl})`, {
        weight: "100 900",
      }),
      new FontFace(DEFAULT_BRAND_KIT.mono, `url(${monoUrl})`, {
        weight: "100 800",
      }),
      new FontFace(ACCENT_SERIF, `url(${serifItalicUrl})`, {
        style: "italic",
        weight: "400",
      }),
    ];
    Promise.all(faces.map((f) => f.load()))
      .then((loaded) => {
        for (const f of loaded) document.fonts.add(f);
        continueRender(handle);
      })
      .catch((error: unknown) => cancelRender(error));
    return null;
  });
}

/** Never rendered: the job always passes its storyboard. */
const PLACEHOLDER: StoryboardVideoProps = {
  storyboard: {
    schemaVersion: 1,
    channelId: "placeholder",
    language: "en",
    width: 1080,
    height: 1920,
    fps: 30,
    audio: { assetId: "placeholder", durationMs: 1000 },
    captions: { style: "pop", words: [] },
    scenes: [
      {
        id: "s1",
        scene: "title-card@1",
        startMs: 0,
        endMs: 1000,
        props: { title: "Placeholder", subtitle: null },
      },
    ],
  },
  brandKit: DEFAULT_BRAND_KIT,
  audioSrc: null,
  zone: { top: 0, bottom: 0, left: 0, right: 0 },
};

function Root() {
  useFonts();
  return (
    <Composition
      id={STORYBOARD_COMPOSITION_ID}
      component={StoryboardVideo}
      width={1080}
      height={1920}
      fps={30}
      durationInFrames={30}
      defaultProps={PLACEHOLDER}
      calculateMetadata={({ props }) => ({
        durationInFrames: storyboardFrames(props.storyboard),
        fps: props.storyboard.fps,
        width: props.storyboard.width,
        height: props.storyboard.height,
      })}
    />
  );
}

registerRoot(Root);
