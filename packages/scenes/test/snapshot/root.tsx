import interUrl from "@fontsource-variable/inter/files/inter-latin-wght-normal.woff2";
import monoUrl from "@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2";
import serifItalicUrl from "@fontsource/instrument-serif/files/instrument-serif-latin-400-italic.woff2";
import serifUrl from "@fontsource/instrument-serif/files/instrument-serif-latin-400-normal.woff2";
import { useState, type FC } from "react";
import {
  cancelRender,
  Composition,
  continueRender,
  delayRender,
  registerRoot,
} from "remotion";
import {
  generateLook,
  safeZoneFor,
  type AvatarLook,
  type Storyboard,
} from "@media/schema";
import { beatsOf, OUTFIT_IDS, outfitOf, POSE_IDS, RICH_IDS } from "./poses.js";
import { LOOK_IDS, lookOf, WIDE_IDS } from "./looks.js";
import { THUMBNAILS } from "./thumbnails.js";
import { AbsoluteFill } from "remotion";
import { Avatar, AvatarProvider } from "../../src/avatar/avatar.js";
import {
  BrandProvider,
  ACCENT_SERIF,
  DEFAULT_BRAND_KIT,
  LayoutProvider,
  PRESENTER_HEIGHT,
  SCENES,
  sceneByRef,
  StoryboardVideo,
  THUMBNAIL_PLAYER,
  ThumbnailImage,
  UPRIGHT_SERIF,
  type StoryboardVideoProps,
} from "../../src/index.js";

// Test-only Remotion root for the snapshot tests (TRD TS-3): one composition
// per scene, rendered with the placeholder kit and fonts bundled from npm
// (OFL), so every machine draws the same glyphs.

export const compositionId = (key: string, version: number) =>
  `${key}-v${version}`;
/** The same scene with a presenter on screen for the whole video (V11-02e). */
export const presenterId = (key: string, version: number) =>
  `${compositionId(key, version)}-presenter`;
const LOOK = generateLook("snapshot", {
  accent: DEFAULT_BRAND_KIT.palette.accent,
  fg: DEFAULT_BRAND_KIT.palette.fg,
});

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
    Promise.all(faces.map((f) => f.load()))
      .then((loaded) => {
        for (const f of loaded) document.fonts.add(f);
        continueRender(handle);
      })
      .catch((error: unknown) => cancelRender(error));
    return null;
  });
}

function Root() {
  useFonts();
  return (
    <>
      {SCENES.map((s) => {
        const Scene = s.component as FC<Record<string, unknown>>;
        const Branded: FC<Record<string, unknown>> = (p) => (
          <BrandProvider kit={DEFAULT_BRAND_KIT}>
            <Scene {...p} />
          </BrandProvider>
        );
        const WithPresenter: FC<Record<string, unknown>> = (p) => (
          <BrandProvider kit={DEFAULT_BRAND_KIT}>
            <AvatarProvider look={LOOK} cues={[]}>
              <LayoutProvider presenter>
                <Scene {...p} />
              </LayoutProvider>
              <AbsoluteFill
                style={{ justifyContent: "flex-end", alignItems: "center" }}
              >
                <Avatar height={PRESENTER_HEIGHT} />
              </AbsoluteFill>
            </AvatarProvider>
          </BrandProvider>
        );
        const common = {
          width: 1080,
          height: 1920,
          fps: 30,
          durationInFrames: Math.round((s.maxMs / 1000) * 30),
          defaultProps: s.defaultProps as Record<string, unknown>,
        };
        return [
          <Composition
            key={compositionId(s.key, s.version)}
            id={compositionId(s.key, s.version)}
            component={Branded}
            {...common}
          />,
          s.requires === "avatar" ? null : (
            <Composition
              key={presenterId(s.key, s.version)}
              id={presenterId(s.key, s.version)}
              component={WithPresenter}
              {...common}
            />
          ),
        ];
      })}
      <Headlines />
      <Looks />
      <WideCaptions />
      <Poses />
      <Thumbnails />
    </>
  );
}

/** The largest margins of all platforms. */
const ZONE = safeZoneFor([]);

/** V11-02g: a whole frame with headline captions, with and without a presenter. */
export const HEADLINE_IDS = ["headline-v1", "headline-v1-presenter"] as const;
const w = (
  text: string,
  startMs: number,
  endMs: number,
  highlight = false,
) => ({
  text,
  startMs,
  endMs,
  highlight,
});
const HEADLINE_STORYBOARD: Storyboard = {
  schemaVersion: 1,
  channelId: "6f1c1b7e-0000-4000-8000-0000000000c1",
  language: "en",
  width: 1080,
  height: 1920,
  fps: 30,
  audio: { assetId: "6f1c1b7e-0000-4000-8000-0000000000a1", durationMs: 6000 },
  captions: {
    style: "headline",
    words: [
      w("Two", 0, 300),
      w("letters", 300, 700),
      w("instead", 700, 1100),
      w("of", 1100, 1250),
      w("six:", 1250, 1700, true),
      w("make", 1900, 2200),
      w("an", 2200, 2300),
      w("alias.", 2300, 2900, true),
    ],
    sections: [{ kind: "hook", startMs: 0 }],
  },
  scenes: [
    {
      id: "s1",
      scene: "terminal@1",
      startMs: 0,
      endMs: 6000,
      props: sceneByRef("terminal@1")!.defaultProps,
    },
  ],
};

function Headlines() {
  return HEADLINE_IDS.map((id) => (
    <Composition
      key={id}
      id={id}
      component={StoryboardVideo as FC<StoryboardVideoProps>}
      width={1080}
      height={1920}
      fps={30}
      durationInFrames={180}
      defaultProps={{
        storyboard: HEADLINE_STORYBOARD,
        brandKit: DEFAULT_BRAND_KIT,
        audioSrc: null,
        zone: ZONE,
        avatar: LOOK,
        presenter: id.endsWith("-presenter"),
      }}
    />
  ));
}

/** V12-25: each side of each look, with the new captions and big type. */
function Looks() {
  return LOOK_IDS.map((id) => {
    const { look, side, presenter } = lookOf(id);
    return (
      <Composition
        key={id}
        id={id}
        component={StoryboardVideo as FC<StoryboardVideoProps>}
        width={1080}
        height={1920}
        fps={30}
        durationInFrames={180}
        defaultProps={{
          storyboard: {
            ...HEADLINE_STORYBOARD,
            captions: { ...HEADLINE_STORYBOARD.captions, style: "pop" },
            look,
            scenes: [
              {
                id: "s1",
                scene: "big-words@1",
                startMs: 0,
                endMs: 6000,
                side,
                props: {
                  lines: [
                    { text: "Six keys", on: null, accent: false },
                    { text: "or two", on: null, accent: true },
                  ],
                  style: "slam",
                  backdrop: null,
                  label: { text: "every day", on: null },
                  stamp: null,
                },
              },
            ],
          },
          brandKit: DEFAULT_BRAND_KIT,
          ...(presenter && { presenter, avatar: LOOK }),
          audioSrc: null,
          zone: ZONE,
        }}
      />
    );
  });
}

/** V12-96: captions too wide for the platforms' buttons, with a look and without. */
function WideCaptions() {
  return WIDE_IDS.map((id) => {
    const withLook = id.endsWith("-look");
    return (
      <Composition
        key={id}
        id={id}
        component={StoryboardVideo as FC<StoryboardVideoProps>}
        width={1080}
        height={1920}
        fps={30}
        durationInFrames={180}
        defaultProps={{
          storyboard: {
            ...HEADLINE_STORYBOARD,
            captions: {
              style: "pop",
              words: withLook
                ? [
                    w("Everything", 0, 700),
                    w("changes", 700, 1200),
                    w("today.", 1200, 1600),
                  ]
                : [
                    w("Kubernetes", 0, 700),
                    w("restarts", 700, 1200),
                    w("everything", 1200, 1600),
                  ],
            },
            ...(withLook && { look: "night" as const }),
          },
          brandKit: DEFAULT_BRAND_KIT,
          audioSrc: null,
          zone: ZONE,
        }}
      />
    );
  });
}

/** V11-02f: the rich style, with glasses and a beard so every part shows. */
const RICH: AvatarLook = { ...LOOK, style: "rich", glasses: true, beard: true };

function Poses() {
  return [...POSE_IDS, ...RICH_IDS, ...OUTFIT_IDS].map((id) => {
    const outfit = outfitOf(id);
    const look: AvatarLook = {
      ...(id.startsWith("rich-") ? RICH : LOOK),
      framing: id === "rich-head" ? "head" : "bust",
      ...(outfit && { outfit }),
    };
    const Posed: FC = () => (
      <BrandProvider kit={DEFAULT_BRAND_KIT}>
        <AbsoluteFill
          style={{
            background: DEFAULT_BRAND_KIT.palette.bg,
            justifyContent: "flex-end",
            alignItems: "center",
          }}
        >
          <AvatarProvider look={look} cues={[]} beats={beatsOf(id)}>
            <Avatar height={760} />
          </AvatarProvider>
        </AbsoluteFill>
      </BrandProvider>
    );
    return (
      <Composition
        key={id}
        id={id}
        component={Posed}
        width={1080}
        height={1080}
        fps={30}
        durationInFrames={30}
      />
    );
  });
}

/** V12-100: the thumbnails, each one still. */
function Thumbnails() {
  const { compositionWidth, compositionHeight, fps, durationInFrames } =
    THUMBNAIL_PLAYER;
  return Object.entries(THUMBNAILS).map(([id, props]) => (
    <Composition
      key={id}
      id={id}
      component={ThumbnailImage}
      width={compositionWidth}
      height={compositionHeight}
      fps={fps}
      durationInFrames={durationInFrames}
      defaultProps={props}
    />
  ));
}

registerRoot(Root);
