import {
  captionStyle,
  levelOver,
  type AvatarLook,
  type BrandKit,
  type HeardSound,
  type SafeZone,
  type Storyboard,
} from "@media/schema";
import { useMemo, type FC, type ReactNode } from "react";
import { PlaceProvider } from "./clear.js";
import { AbsoluteFill, Html5Audio, Sequence, useCurrentFrame } from "remotion";
import { Avatar, AvatarProvider, SceneStart } from "./avatar/avatar.js";
import { cuesFromWords } from "./avatar/mouth.js";
import { BrandProvider, fade } from "./brand.js";
import { Captions } from "./captions.js";
import { sceneByRef } from "./catalogue.js";
import { Ground } from "./finish.js";
import {
  LayoutProvider,
  PRESENTER_CAPTION_BOTTOM,
  PRESENTER_HEIGHT,
  PRESENTER_WINDOW,
} from "./layout.js";
import { LookCaptions } from "./look-captions.js";
import { LookProvider, useLook } from "./look.js";
import { cueTime, SceneTimeProvider } from "./time.js";
import { Entrance, OVERLAP_MS, transitions } from "./transitions.js";
import { VisualsProvider, type SceneVisual } from "./visuals.js";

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
  /** The research's pictures, clips and pages, with where they play from (V12-25). */
  visuals?: readonly SceneVisual[];
  /** The video's sound effects, with where they play from (FR-SD-3). */
  sounds?: readonly (HeardSound & { url: string })[];
}

const NO_VISUALS: readonly SceneVisual[] = [];

export const frameAt = (ms: number, fps: number) =>
  Math.round((ms / 1000) * fps);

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
  visuals = NO_VISUALS,
  sounds,
}) => {
  // A presenter needs the channel's look; without one there is none to draw.
  const withPresenter = presenter && !!avatar;
  // Headline captions take the top band (V11-02g).
  const headline =
    !storyboard.look &&
    captionStyle(storyboard.captions.style).position === "top";
  const { fps, look, sober = false } = storyboard;
  const words = storyboard.captions.words;
  const into = useMemo(
    () => transitions(storyboard.scenes, sober),
    [storyboard.scenes, sober],
  );
  const captionZone =
    withPresenter && !headline
      ? { ...zone, bottom: Math.max(zone.bottom, PRESENTER_CAPTION_BOTTOM) }
      : zone;
  const scenes = (
    // With a look, a presenter stands in front of the shots' own window.
    <LayoutProvider presenter={withPresenter && !look} headline={headline}>
      {storyboard.scenes.map((s, i) => {
        const scene = sceneByRef(s.scene);
        if (!scene) return null; // refused before it gets here (storyboardIssues)
        const Scene = scene.component as FC<unknown>;
        const from = frameAt(s.startMs, fps);
        const frames = Math.max(1, frameAt(s.endMs, fps) - from);
        const last = i === storyboard.scenes.length - 1;
        const shot = (
          <SceneTimeProvider
            id={s.id}
            startMs={(from / fps) * 1000}
            endMs={((from + frames) / fps) * 1000}
            words={words}
          >
            <SceneStart ms={(from / fps) * 1000}>
              <Scene {...(s.props as object)} />
            </SceneStart>
          </SceneTimeProvider>
        );
        return (
          <Sequence
            key={s.id}
            name={`${s.id} ${s.scene}`}
            from={from}
            // With a look, a shot stays under the next one as it comes in.
            durationInFrames={
              frames + (look && !last ? frameAt(OVERLAP_MS, fps) : 0)
            }
          >
            {look ? (
              <LookProvider
                name={look}
                side={s.side ?? "dark"}
                sober={sober}
                kit={brandKit}
              >
                {withPresenter ? (
                  <PresenterWindow zone={zone}>
                    <Entrance into={into[i]!} way={i % 2 ? 1 : -1}>
                      {shot}
                    </Entrance>
                  </PresenterWindow>
                ) : (
                  <Entrance into={into[i]!} way={i % 2 ? 1 : -1}>
                    {shot}
                  </Entrance>
                )}
              </LookProvider>
            ) : (
              shot
            )}
          </Sequence>
        );
      })}
    </LayoutProvider>
  );
  return (
    <BrandProvider kit={brandKit}>
      <VisualsProvider visuals={visuals}>
        <PlaceProvider zone={zone}>
          <AbsoluteFill style={{ background: brandKit.palette.bg }}>
            {avatar ? (
              // Rhubarb's cues when the take has them (V11-02b); else the words.
              <AvatarProvider
                look={avatar}
                cues={
                  storyboard.mouthCues ??
                  cuesFromWords(storyboard.captions.words)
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
            {look ? (
              <CaptionsOnLook
                storyboard={storyboard}
                brandKit={brandKit}
                zone={captionZone}
              />
            ) : (
              <Captions
                words={words}
                style={storyboard.captions.style}
                sections={storyboard.captions.sections}
                language={storyboard.language}
                zone={captionZone}
              />
            )}
            {audioSrc && <Html5Audio src={audioSrc} />}
            {sounds && <Effects sounds={sounds} words={words} fps={fps} />}
          </AbsoluteFill>
        </PlaceProvider>
      </VisualsProvider>
    </BrandProvider>
  );
};

/** Loaded this long ahead, so that a sound starts on its frame. */
const AHEAD_S = 3;

/** The sound effects, each at its moment and level, lower while the voice speaks (FR-SD-3). */
function Effects({
  sounds,
  words,
  fps,
}: {
  sounds: NonNullable<StoryboardVideoProps["sounds"]>;
  words: Storyboard["captions"]["words"];
  fps: number;
}) {
  const levelOf = useMemo(() => levelOver(words), [words]);
  return sounds.map((s, i) => {
    const from = frameAt(s.startMs, fps);
    const cut = Math.max(0, -from);
    return (
      <Sequence
        key={`${i}-${s.assetId}`}
        name={`sound ${i + 1}`}
        from={from + cut}
        durationInFrames={Math.max(1, frameAt(s.durationMs, fps) - cut)}
        premountFor={AHEAD_S * fps}
      >
        <Html5Audio
          src={s.url}
          trimBefore={cut}
          volume={(frame) => levelOf(s, ((from + cut + frame) / fps) * 1000)}
        />
      </Sequence>
    );
  });
}

/**
 * V12-28: with a presenter on screen for the whole video, a scene that fills
 * the frame plays in a window above it, whole but for its empty edges, on the
 * ground of its own side.
 */
function PresenterWindow({
  zone,
  children,
}: Pick<StoryboardVideoProps, "zone"> & { children: ReactNode }) {
  const { ink } = useLook();
  const { left, top, width, height, from } = PRESENTER_WINDOW;
  const scale = width / 1080;
  return (
    <AbsoluteFill>
      <Ground />
      <div
        data-presenter-window=""
        style={{
          position: "absolute",
          left,
          top,
          width,
          height,
          overflow: "hidden",
          borderRadius: 44,
          boxShadow: `0 40px 90px ${fade("black", 45)}, 0 0 0 6px ${fade(ink, 22)}`,
        }}
      >
        <div
          style={{
            position: "absolute",
            top: -from * scale,
            width: 1080,
            height: 1920,
            transform: `scale(${scale})`,
            transformOrigin: "0 0",
          }}
        >
          <PlaceProvider
            zone={zone}
            x={left}
            y={top - from * scale}
            scale={scale}
          >
            {children}
          </PlaceProvider>
        </div>
      </div>
    </AbsoluteFill>
  );
}

/** Captions in the tone of the scene under them, silent while it says the same in large. */
function CaptionsOnLook({
  storyboard: { captions, scenes, look, sober = false, fps },
  brandKit,
  zone,
}: Pick<StoryboardVideoProps, "storyboard" | "brandKit" | "zone">) {
  const ms = (useCurrentFrame() / fps) * 1000;
  const current = scenes.findLast((s) => s.startMs <= ms) ?? scenes[0]!;
  const cuts = useMemo(() => scenes.map((s) => s.startMs), [scenes]);
  const shown = useMemo(
    () =>
      (sceneByRef(current.scene)?.shows?.(current.props) ?? []).map((w) => {
        if (typeof w === "string") return { text: w, fromMs: 0 };
        const at =
          w.on === null
            ? null
            : cueTime(captions.words, w.on, current.startMs, current.endMs);
        return {
          text: w.text,
          fromMs: at === null ? 0 : current.startMs + at * 1000,
        };
      }),
    [captions, current],
  );
  const side = current.side ?? "dark";
  const flipped = sceneByRef(current.scene)?.captionsOnOther?.(
    current.props,
    (ms - current.startMs) / 1000,
    (cue, fallback) =>
      (cue
        ? cueTime(captions.words, cue, current.startMs, current.endMs)
        : null) ?? fallback,
    side,
  );
  return (
    <LookProvider
      name={look!}
      side={flipped ? (side === "dark" ? "light" : "dark") : side}
      sober={sober}
      kit={brandKit}
    >
      <LookCaptions
        words={captions.words}
        style={captions.style}
        zone={zone}
        cuts={cuts}
        shown={shown}
      />
    </LookProvider>
  );
}
