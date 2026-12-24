import {
  DEFAULT_BRAND_KIT,
  refOf,
  SCENES,
  StoryboardVideo,
  type SceneDefinition,
} from "@media/scenes";
import {
  safeZoneFor,
  type AvatarLook,
  type BrandKit,
  type ChannelAvatar,
} from "@media/schema";
import { Thumbnail } from "@remotion/player";
import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { useApi } from "./api.js";
import { loadSceneFonts } from "./fonts.js";
import { QueryState } from "./status.js";

// Loaded only on the Library's Scenes: Remotion and the scenes are the
// heaviest code of the Studio.

const FPS = 30;

/** The latest version of each scene: what a new video can use. */
const LATEST = SCENES.filter(
  (s) => !SCENES.some((o) => o.key === s.key && o.version > s.version),
);

/** A scene with its example text, once its entrance is over. */
function Still({
  scene,
  brandKit = DEFAULT_BRAND_KIT,
  look = null,
  presenter = false,
  caption = "",
}: {
  scene: SceneDefinition;
  brandKit?: BrandKit | undefined;
  look?: AvatarLook | null | undefined;
  /** On screen for the whole video, below the scene. */
  presenter?: boolean;
  /** Words shown as a video's captions. */
  caption?: string;
}) {
  const frames = Math.round((scene.minMs / 1_000) * FPS);
  return (
    <Thumbnail
      component={StoryboardVideo}
      inputProps={{
        storyboard: {
          schemaVersion: 1,
          channelId: "library",
          language: "en",
          width: 1080,
          height: 1920,
          fps: FPS,
          audio: { assetId: "library", durationMs: scene.minMs },
          captions: {
            style: brandKit.captionStyle,
            words: caption
              .split(" ")
              .filter(Boolean)
              .map((text, i) => ({
                text,
                startMs: 0,
                endMs: scene.minMs,
                highlight: i === 0,
              })),
          },
          scenes: [
            {
              id: "s1",
              scene: refOf(scene),
              startMs: 0,
              endMs: scene.minMs,
              props: scene.defaultProps as Record<string, unknown>,
            },
          ],
        },
        brandKit,
        avatar: look,
        presenter,
        audioSrc: null,
        // The captions, as high as the apps leave room for them.
        zone: caption
          ? safeZoneFor([])
          : { top: 0, bottom: 0, left: 0, right: 0 },
      }}
      frameToDisplay={frames - 1}
      durationInFrames={frames}
      compositionWidth={1080}
      compositionHeight={1920}
      fps={FPS}
      style={{ width: "100%" }}
    />
  );
}

const latest = (key: string) => LATEST.find((s) => s.key === key)!;

/** How a video of the channel looks: with its presenter if it has one. */
export function BrandStill({
  brandKit,
  avatar,
}: {
  brandKit: BrandKit;
  avatar: ChannelAvatar | null;
}) {
  const presenter = avatar?.presence === "always";
  useEffect(loadSceneFonts, []);
  return (
    <Still
      scene={latest(avatar && !presenter ? "avatar-talk" : "title-card")}
      brandKit={brandKit}
      look={avatar?.look}
      presenter={presenter}
      caption="Your words here"
    />
  );
}

/** The scenes an agent can choose from (PRD FR-LIB-4), in a channel's colours. */
export function SceneCatalogue({
  channelId,
}: {
  channelId: string | undefined;
}) {
  const api = useApi();
  const channel = useQuery({
    queryKey: ["channel", channelId],
    queryFn: () => api.channel(channelId!),
    enabled: channelId !== undefined,
  });
  useEffect(loadSceneFonts, []);
  if (channelId && !channel.data)
    return (
      <QueryState
        pending={channel.isPending}
        shape="scenes"
        error={channel.error}
        retry={channel.refetch}
      />
    );
  return (
    <>
      <ul className="scenes">
        {LATEST.map((s) => {
          const missing = s.requires === "avatar" && !channel.data?.avatar;
          return (
            <li key={s.key} className="scene-card">
              <div className="scene-still">
                {missing ? (
                  <p className="muted">Shown for a channel with an avatar</p>
                ) : (
                  <Still
                    scene={s}
                    brandKit={channel.data?.brandKit}
                    look={channel.data?.avatar?.look}
                  />
                )}
              </div>
              <div className="scene-text">
                <b className="mono">{refOf(s)}</b>
                <p>{s.description}</p>
                <small className="mono muted">
                  {s.minMs / 1_000} to {s.maxMs / 1_000} s
                  {s.requires === "avatar" && ", with the avatar"}
                </small>
              </div>
            </li>
          );
        })}
      </ul>
      <p className="muted">
        Scenes come with the Studio. The agent that plans a storyboard picks
        from them; the text shown here is an example.
      </p>
    </>
  );
}
