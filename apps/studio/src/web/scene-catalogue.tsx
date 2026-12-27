import {
  currentScenes,
  DEFAULT_BRAND_KIT,
  refOf,
  sceneByRef,
  StoryboardVideo,
  type SceneDefinition,
} from "@media/scenes";
import {
  safeZoneFor,
  type AvatarLook,
  type BrandKit,
  type ChannelAvatar,
  type LibraryItem,
  type LookName,
  type PlannedScene,
  type Side,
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
const LATEST = currentScenes();

/** A scene with its example text, once its entrance is over. */
function Still({
  scene,
  brandKit = DEFAULT_BRAND_KIT,
  look = null,
  presenter = false,
  caption = "",
  props = scene.defaultProps,
  on,
  atMs = scene.minMs,
}: {
  scene: SceneDefinition;
  brandKit?: BrandKit | undefined;
  look?: AvatarLook | null | undefined;
  /** On screen for the whole video, below the scene. */
  presenter?: boolean;
  /** Words shown as a video's captions. */
  caption?: string;
  /** What is in it, instead of its example. */
  props?: unknown;
  /** The look it is seen in; the channel's own colours without one. */
  on?: { look: LookName; side: Side } | undefined;
  /** The moment shown, in ms. */
  atMs?: number;
}) {
  const frames = Math.round((atMs / 1_000) * FPS);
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
          audio: { assetId: "library", durationMs: atMs },
          captions: {
            style: brandKit.captionStyle,
            words: caption
              .split(" ")
              .filter(Boolean)
              .map((text, i) => ({
                text,
                startMs: 0,
                endMs: atMs,
                highlight: i === 0,
              })),
          },
          scenes: [
            {
              id: "s1",
              scene: refOf(scene),
              startMs: 0,
              endMs: atMs,
              props,
              ...(on && { side: on.side }),
            },
          ],
          ...(on && { look: on.look }),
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

/** How a video of the channel looks: with its presenter if it has one. */
export function BrandStill({
  brandKit,
  avatar,
  side,
}: {
  brandKit: BrandKit;
  avatar: ChannelAvatar | null;
  side: Side;
}) {
  const presenter = avatar?.presence === "always";
  useEffect(loadSceneFonts, []);
  return (
    <Still
      scene={sceneByRef(avatar && !presenter ? "presenter@2" : "big-words@2")!}
      on={{ look: "night", side }}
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

/** A storyboard's drawing as it ends, in its video's colours. */
export function DrawingStill({
  scene,
  look,
  brandKit,
}: {
  scene: PlannedScene;
  look: LookName | undefined;
  brandKit: BrandKit | undefined;
}) {
  useEffect(loadSceneFonts, []);
  const drawn = sceneByRef(scene.scene);
  return (
    drawn && (
      <Still
        scene={drawn}
        props={scene.props}
        brandKit={brandKit}
        on={look && { look, side: scene.side ?? "dark" }}
        atMs={scene.durationMs}
      />
    )
  );
}

/** What an approved video's drawing kept of itself (see the pipeline's `keepDrawings`). */
interface DrawingMeta {
  video?: string;
  scene?: string;
  props?: { brief?: string };
  durationMs?: number;
  look?: LookName;
  side?: Side;
}

/** The drawings agents made for the videos the owner approved (FR-SB-6), as they end. */
export function Drawings({
  items,
  onDelete,
}: {
  items: readonly LibraryItem[];
  onDelete: (item: LibraryItem) => void;
}) {
  useEffect(loadSceneFonts, []);
  return (
    <ul className="scenes">
      {items.map((i) => {
        const { video, props, scene, durationMs, look, side } =
          i.meta as DrawingMeta;
        const drawn = sceneByRef(scene ?? "");
        return (
          <li key={i.id} className="scene-card">
            <div className="scene-still">
              {drawn && (
                <Still
                  scene={drawn}
                  props={props}
                  on={look && { look, side: side ?? "dark" }}
                  atMs={durationMs ?? drawn.maxMs}
                />
              )}
            </div>
            <div className="scene-text">
              <b>{video}</b>
              <p>{props?.brief}</p>
              <button
                type="button"
                className="btn ghost sm"
                aria-label={`Delete ${i.key}, version ${i.version}`}
                onClick={() => onDelete(i)}
              >
                Delete
              </button>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
