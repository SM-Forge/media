import interUrl from "@fontsource-variable/inter/files/inter-latin-wght-normal.woff2";
import monoUrl from "@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2";
import serifItalicUrl from "@fontsource/instrument-serif/files/instrument-serif-latin-400-italic.woff2";
import serifUrl from "@fontsource/instrument-serif/files/instrument-serif-latin-400-normal.woff2";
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
  ReportedVideo,
  STORYBOARD_COMPOSITION_ID,
  storyboardMetadata,
  THUMBNAIL_COMPOSITION_ID,
  THUMBNAIL_PLAYER,
  ThumbnailImage,
  UPRIGHT_SERIF,
  type ReportedVideoProps,
  type ThumbnailImageProps,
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
      new FontFace(UPRIGHT_SERIF, `url(${serifUrl})`, { weight: "400" }),
    ];
    // Include these loads in document.fonts.ready for the first text sample.
    for (const face of faces) document.fonts.add(face);
    Promise.all(faces.map((f) => f.load()))
      .then(() => continueRender(handle))
      .catch((error: unknown) => cancelRender(error));
    return null;
  });
}

/** Never rendered: the job always passes its storyboard. */
const PLACEHOLDER: ReportedVideoProps = {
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

const { compositionWidth, compositionHeight, fps, durationInFrames } =
  THUMBNAIL_PLAYER;
/** Never rendered either: a thumbnail always comes with its design. */
const NO_THUMBNAIL: ThumbnailImageProps = {
  design: {
    idea: "Placeholder",
    why: "Placeholder",
    layout: "plain-card",
    settings: {},
    pictures: [],
    words: ["Placeholder"],
    credit: null,
    uses: { facts: [], lines: [], scenes: [] },
  },
  plan: {
    schemaVersion: 1,
    channelId: "placeholder",
    language: "en",
    captions: { style: "pop" },
    scenes: [],
  },
  visuals: [],
  brandKit: DEFAULT_BRAND_KIT,
};

function Root() {
  useFonts();
  return (
    <>
      <Composition
        id={STORYBOARD_COMPOSITION_ID}
        component={ReportedVideo}
        width={1080}
        height={1920}
        fps={30}
        durationInFrames={30}
        defaultProps={PLACEHOLDER}
        calculateMetadata={({ props }) => storyboardMetadata(props.storyboard)}
      />
      <Composition
        id={THUMBNAIL_COMPOSITION_ID}
        component={ThumbnailImage}
        width={compositionWidth}
        height={compositionHeight}
        fps={fps}
        durationInFrames={durationInFrames}
        defaultProps={NO_THUMBNAIL}
      />
    </>
  );
}

registerRoot(Root);
