import interUrl from "@fontsource-variable/inter/files/inter-latin-wght-normal.woff2";
import monoUrl from "@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2";
import { useState, type FC } from "react";
import {
  cancelRender,
  Composition,
  continueRender,
  delayRender,
  registerRoot,
} from "remotion";
import { generateLook } from "@media/schema";
import { AbsoluteFill } from "remotion";
import { Avatar, AvatarProvider } from "../../src/avatar/avatar.js";
import {
  BrandProvider,
  DEFAULT_BRAND_KIT,
  LayoutProvider,
  PRESENTER_HEIGHT,
  SCENES,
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
    </>
  );
}

registerRoot(Root);
