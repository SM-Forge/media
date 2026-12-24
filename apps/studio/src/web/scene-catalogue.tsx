import {
  DEFAULT_BRAND_KIT,
  refOf,
  SCENES,
  StoryboardVideo,
  type SceneDefinition,
} from "@media/scenes";
import type { Channel } from "@media/schema";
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
  channel,
}: {
  scene: SceneDefinition;
  channel: Channel | undefined;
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
          captions: { style: "pop", words: [] },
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
        brandKit: channel?.brandKit ?? DEFAULT_BRAND_KIT,
        avatar: channel?.avatar?.look ?? null,
        audioSrc: null,
        zone: { top: 0, bottom: 0, left: 0, right: 0 },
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
                  <Still scene={s} channel={channel.data} />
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
