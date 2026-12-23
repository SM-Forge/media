import {
  captionStyle,
  type AvatarLook,
  type BrandKit,
  type SafeZone,
  type Storyboard,
} from "@media/schema";
import type { FC } from "react";
import { AbsoluteFill, Html5Audio, Sequence } from "remotion";
import { Avatar, AvatarProvider, SceneStart } from "./avatar/avatar.js";
import { cuesFromWords } from "./avatar/mouth.js";
import { BrandProvider } from "./brand.js";
import { Captions } from "./captions.js";
import { sceneByRef } from "./catalogue.js";
import {
  LayoutProvider,
  PRESENTER_CAPTION_BOTTOM,
  PRESENTER_HEIGHT,
} from "./layout.js";

export interface StoryboardVideoProps extends Record<string, unknown> {
  storyboard: Storyboard;
  brandKit: BrandKit;
  /** Where the take plays from (a presigned URL in the preview); none for a silent check. */
  audioSrc: string | null;
  /** The intersection of the channel's platform safe zones (TRD §8). */
  zone: SafeZone;
  /** The channel's avatar (FR-AV-1), for avatar scenes; none draws one from the brand. */
  avatar?: AvatarLook | null;
  /** V11-02e: the avatar on screen for the whole video, the scenes above it. */
  presenter?: boolean;
}

const frameAt = (ms: number, fps: number) => Math.round((ms / 1000) * fps);

/** How many frames a storyboard lasts: the length of its take. */
export function storyboardFrames(storyboard: Storyboard): number {
  return frameAt(storyboard.audio.durationMs, storyboard.fps);
}

/**
 * A Storyboard as a video (TRD §4.3, §4.4): its library scenes in
 * sequence, the take, and word-by-word captions on top. The same component
 * plays in the Studio's preview (Remotion Player, FR-RD-1) and renders the
 * final video (V1-20).
 */
export const StoryboardVideo: FC<StoryboardVideoProps> = ({
  storyboard,
  brandKit,
  audioSrc,
  zone,
  avatar,
  presenter = false,
}) => {
  // A presenter needs the channel's look; without one there is none to draw.
  const withPresenter = presenter && !!avatar;
  // Headline captions take the top band (V11-02g).
  const headline = captionStyle(storyboard.captions.style).position === "top";
  const { fps } = storyboard;
  const scenes = (
    <LayoutProvider presenter={withPresenter} headline={headline}>
      {storyboard.scenes.map((s) => {
        const scene = sceneByRef(s.scene);
        if (!scene) return null; // refused before it gets here (storyboardIssues)
        const Scene = scene.component as FC<unknown>;
        const from = frameAt(s.startMs, fps);
        return (
          <Sequence
            key={s.id}
            name={`${s.id} ${s.scene}`}
            from={from}
            durationInFrames={Math.max(1, frameAt(s.endMs, fps) - from)}
          >
            <SceneStart ms={(from / fps) * 1000}>
              <Scene {...(s.props as object)} />
            </SceneStart>
          </Sequence>
        );
      })}
    </LayoutProvider>
  );
  return (
    <BrandProvider kit={brandKit}>
      <AbsoluteFill style={{ background: brandKit.palette.bg }}>
        {avatar ? (
          // Rhubarb's cues when the take has them (V11-02b); else the words.
          <AvatarProvider
            look={avatar}
            cues={
              storyboard.mouthCues ?? cuesFromWords(storyboard.captions.words)
            }
            // V11-02f: poses and expressions, for the presenter only.
            {...(withPresenter && storyboard.presenterBeats
              ? { beats: storyboard.presenterBeats }
              : {})}
          >
            {scenes}
            {withPresenter && (
              <AbsoluteFill
                data-presenter=""
                style={{ justifyContent: "flex-end", alignItems: "center" }}
              >
                <Avatar height={PRESENTER_HEIGHT} />
              </AbsoluteFill>
            )}
          </AvatarProvider>
        ) : (
          scenes
        )}
        <Captions
          words={storyboard.captions.words}
          style={storyboard.captions.style}
          sections={storyboard.captions.sections}
          language={storyboard.language}
          zone={
            withPresenter && !headline
              ? {
                  ...zone,
                  bottom: Math.max(zone.bottom, PRESENTER_CAPTION_BOTTOM),
                }
              : zone
          }
        />
        {audioSrc && <Html5Audio src={audioSrc} />}
      </AbsoluteFill>
    </BrandProvider>
  );
};
