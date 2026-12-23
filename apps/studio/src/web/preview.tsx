import { resolveScene, StoryboardVideo, storyboardFrames } from "@media/scenes";
import {
  composeStoryboard,
  PreviewOutput,
  safeZoneFor,
  StoryboardInput,
  StoryboardOutput,
  VoiceOutput,
  type Composition,
  type Step,
  type VideoDetail,
} from "@media/schema";
import { Player } from "@remotion/player";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useApi } from "./api.js";
import { Problems } from "./channel-form.js";

/**
 * ADR-M10: the Storyboard of a preview gate, composed in the browser from
 * the storyboard and voice versions the preview names. The storyboard
 * step's input holds the script it was planned against.
 */
export function composeFor(
  video: VideoDetail,
  step: Step,
): Composition | { problem: string } {
  const versions = PreviewOutput.safeParse(step.output).data;
  const find = (kind: Step["kind"], version: number | undefined) =>
    video.steps.find((s) => s.kind === kind && s.version === version);
  const planned = find("storyboard", versions?.storyboardStepVersion);
  const voiced = find("voice", versions?.voiceStepVersion);
  const plan = StoryboardOutput.safeParse(planned?.output).data?.plan;
  const script = StoryboardInput.safeParse(planned?.input).data?.script;
  const voice = VoiceOutput.safeParse(voiced?.output).data;
  if (!plan || !script || !voice)
    return {
      problem:
        "The approved storyboard or voice this preview names is missing.",
    };
  return composeStoryboard(plan, script, voice, resolveScene);
}

/**
 * PRD FR-RD-1: the preview plays in the browser with Remotion Player,
 * never rendered on the server; captions word by word (FR-RD-3).
 */
export function Preview({ video, step }: { video: VideoDetail; step: Step }) {
  const api = useApi();
  const composed = useMemo(() => composeFor(video, step), [video, step]);
  const storyboard = "storyboard" in composed ? composed.storyboard : null;
  const channel = useQuery({
    queryKey: ["channel", video.channelId],
    queryFn: () => api.channel(video.channelId),
  });
  const audio = useQuery({
    queryKey: ["asset-url", storyboard?.audio.assetId],
    queryFn: () => api.assetUrl(storyboard!.audio.assetId),
    enabled: storyboard !== null,
    staleTime: 5 * 60_000,
  });

  if ("problem" in composed)
    return (
      <>
        <h3>Preview</h3>
        <p role="alert">{composed.problem}</p>
      </>
    );
  const { issues } = composed;
  const sb = composed.storyboard;
  return (
    <>
      <h3>Preview</h3>
      <p className="muted">
        {sb.scenes.length} scenes · {(sb.audio.durationMs / 1000).toFixed(1)} s
        · captions: {sb.captions.style} · plays in your browser
      </p>
      {issues.length > 0 ? (
        <div role="alert">
          <p>
            The storyboard does not fit this take; regenerate the storyboard or
            the voice:
          </p>
          <ul>
            {issues.map((i, n) => (
              <li key={n}>{i.message}</li>
            ))}
          </ul>
        </div>
      ) : (
        channel.data &&
        audio.data && (
          <div className="player">
            <Player
              component={StoryboardVideo}
              inputProps={{
                storyboard: sb,
                brandKit: channel.data.brandKit,
                avatar: channel.data.avatar?.look ?? null,
                presenter: channel.data.avatar?.presence === "always",
                audioSrc: audio.data,
                zone: safeZoneFor(channel.data.platforms),
              }}
              durationInFrames={storyboardFrames(sb)}
              compositionWidth={sb.width}
              compositionHeight={sb.height}
              fps={sb.fps}
              controls
              acknowledgeRemotionLicense
              style={{ width: "100%" }}
            />
          </div>
        )
      )}
      <Problems error={channel.error ?? audio.error} />
    </>
  );
}
