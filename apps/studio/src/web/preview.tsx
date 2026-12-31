import {
  cuesFromWords,
  resolveScene,
  StoryboardVideo,
  storyboardFrames,
} from "@media/scenes";
import {
  composeStoryboard,
  heardSounds,
  NO_SOUNDS,
  FINAL_SPEC,
  FinalInput,
  FinalOutput,
  isBroken,
  PreviewOutput,
  safeZoneFor,
  StoryboardInput,
  StoryboardOutput,
  visualsShown,
  VoiceOutput,
  type Channel,
  type Composition,
  type HeardSound,
  type Platform,
  type SafeZone,
  type Step,
  type Storyboard,
  type VideoDetail,
  type Visual,
  sceneName,
  sceneText,
} from "@media/schema";
import { Player, type PlayerRef } from "@remotion/player";
import { useQuery } from "@tanstack/react-query";
import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useApi } from "./api.js";
import { CAPTION_STYLE_LABELS, Problems } from "./channel-form.js";
import { CommentMarks, Comments, openComments } from "./comments.js";
import { BrokenFilm, FilmChecks } from "./film-checks.js";
import { Icon } from "./icons.js";
import { usePhone } from "./phone.js";
import { PhoneFilm, type Panel } from "./phone-film.js";
import { OverFilmControl, OverFilmLayer, useOverFilm } from "./platform-ui.js";
import {
  Scrub,
  SegmentList,
  segmentAt,
  Transport,
  useRemembered,
  type Segment,
} from "./player.js";
import {
  FPS,
  frameAt,
  useMedia,
  usePlayback,
  type Playback,
} from "./playback.js";
import { downloadName } from "./publish-pack.js";
import { Skeleton } from "./skeleton.js";
import { SoundList, type Sounds } from "./sounds.js";
import { Facts } from "./step-views.js";
import { useAssetUrl, useAssetUrls } from "./assets.js";

// Loaded only at the preview and the final, in their own chunk: Remotion and
// the scenes are the heaviest code of the Studio.

/**
 * ADR-M10: the Storyboard of a preview gate, composed in the browser from
 * the storyboard and voice versions the preview names. The storyboard
 * step's input holds the script it was planned against.
 */
export function composeFor(
  video: VideoDetail,
  step: Step,
):
  | (Composition & {
      visuals: Visual[];
      sounds: HeardSound[];
      noSounds?: string;
    })
  | { problem: string } {
  const versions = PreviewOutput.safeParse(step.output).data;
  const find = (kind: Step["kind"], version: number | undefined) =>
    video.steps.find((s) => s.kind === kind && s.version === version);
  const planned = find("storyboard", versions?.storyboardStepVersion);
  const voiced = find("voice", versions?.voiceStepVersion);
  const plan = StoryboardOutput.safeParse(planned?.output).data?.plan;
  const input = StoryboardInput.safeParse(planned?.input).data;
  const script = input?.script;
  const voice = VoiceOutput.safeParse(voiced?.output).data;
  if (!plan || !script || !voice)
    return {
      problem:
        "The approved storyboard or voice this preview names is missing.",
    };
  const shown = visualsShown(plan.scenes);
  return {
    ...composeStoryboard(plan, script, voice, resolveScene),
    visuals: input!.visuals.filter((v) => shown.includes(v.assetId)),
    sounds: heardSounds(versions!.sounds),
    ...(versions!.noSounds && { noSounds: NO_SOUNDS[versions!.noSounds] }),
  };
}

const NO_PLATFORMS: Platform[] = [];
const NO_VISUALS: Visual[] = [];
const NO_EFFECTS: HeardSound[] = [];
/** The voice, and the sounds that are loaded ahead or still ring (FR-SD-3). */
const AUDIO_TAGS = 12;

/** The same video without its words on screen; the lips still follow them. */
function withoutCaptions(sb: Storyboard): Storyboard {
  return {
    ...sb,
    captions: { style: sb.captions.style, words: [] },
    mouthCues: sb.mouthCues ?? cuesFromWords(sb.captions.words),
  };
}

const sceneSegments = (sb: Storyboard): Segment[] =>
  sb.scenes.map((s) => ({
    startMs: s.startMs,
    endMs: s.endMs,
    label: sceneName(s.scene),
  }));

/** The screen, its timeline and its controls, with what goes beside them. */
function Monitor({
  video,
  channel,
  playback,
  segments,
  zone,
  captions,
  file = false,
  screen,
  parts,
}: {
  video: VideoDetail;
  channel: Channel | undefined;
  playback: Playback;
  segments: readonly Segment[];
  zone: SafeZone;
  captions?: { on: boolean; toggle: () => void };
  /** It plays a file, not the scenes. */
  file?: boolean;
  screen: ReactNode;
  /** What goes beside it, in order; on a phone, each in its sheet. */
  parts: readonly (readonly [Panel, ReactNode])[];
}) {
  const over = useOverFilm(channel?.platforms ?? NO_PLATFORMS);
  // The open ones are marked on the timeline (FR-PL-9).
  const comments = openComments(video);
  const frame = useRef<HTMLDivElement>(null);
  // What lies over the film goes with it into full screen; the film alone would leave it behind.
  const fullscreen = () => {
    if (over.shown && frame.current?.requestFullscreen)
      frame.current.requestFullscreen().catch(playback.fullscreen);
    else playback.fullscreen();
  };
  const film = (
    <>
      {screen}
      <OverFilmLayer
        shown={over.shown}
        zone={zone}
        account={channel?.name ?? ""}
        video={video}
      />
    </>
  );
  if (usePhone())
    return (
      <PhoneFilm
        playback={playback}
        segments={segments}
        marks={comments.map((c) => c.atMs)}
        over={over}
        captions={captions}
        // The phone's own full screen has the file alone.
        nativeFullscreen={file && !over.shown}
        screen={film}
        parts={parts.filter(([, part]) => Boolean(part))}
      />
    );
  return (
    <div className="player-wrap">
      <div className="monitor still">
        <div ref={frame} className="screen">
          {film}
        </div>
        <div className="timeline">
          <Scrub playback={playback} segments={segments} />
          <CommentMarks comments={comments} playback={playback} />
        </div>
        <Transport
          playback={playback}
          fullscreen={fullscreen}
          {...(captions ? { captions } : {})}
        >
          <OverFilmControl over={over} />
        </Transport>
      </div>
      <div>
        {parts.map(([, part], i) => (
          <Fragment key={i}>{part}</Fragment>
        ))}
      </div>
    </div>
  );
}

function NowPlaying({
  playback,
  storyboard,
}: {
  playback: Playback;
  storyboard: Storyboard;
}) {
  const at = usePlayback(playback, (s) =>
    Math.max(0, segmentAt(sceneSegments(storyboard), s.ms)),
  );
  const scene = storyboard.scenes[at]!;
  return (
    <div className="now-playing">
      <span className="mono">{scene.scene}</span>
      <b>{sceneName(scene.scene)}</b>
      <p>{sceneText(scene.props) || "No text on screen"}</p>
    </div>
  );
}

function Scenes({
  playback,
  storyboard,
}: {
  playback: Playback;
  storyboard: Storyboard;
}) {
  return (
    <>
      <section className="sub">
        <h3>Now playing</h3>
        <NowPlaying playback={playback} storyboard={storyboard} />
      </section>
      <section className="sub">
        <h3>
          Scenes <span className="muted">{storyboard.scenes.length}</span>
        </h3>
        <SegmentList playback={playback} segments={sceneSegments(storyboard)} />
      </section>
    </>
  );
}

/**
 * PRD FR-RD-1: the preview plays in the browser with Remotion Player,
 * never rendered on the server; captions word by word (FR-RD-3).
 */
export function Preview({
  video,
  step,
  channel,
  playback,
  chosen,
}: {
  video: VideoDetail;
  step: Step;
  channel: Channel;
  playback: Playback;
  /** Its sounds with the owner's choices (FR-SD-4). */
  chosen: Sounds | null;
}) {
  const composed = useMemo(() => composeFor(video, step), [video, step]);
  const [captions, toggleCaptions] = useRemembered("captions", true);
  const [player, setPlayer] = useState<PlayerRef | null>(null);
  const rate = usePlayback(playback, (s) => s.rate);
  const sb = "storyboard" in composed ? composed.storyboard : null;
  const audio = useAssetUrl(sb?.audio.assetId);
  // V12-25: the real pictures, clips and pages its scenes show.
  const visuals = "visuals" in composed ? composed.visuals : NO_VISUALS;
  const made = "sounds" in composed ? composed.sounds : NO_EFFECTS;
  const urls = useAssetUrls([
    ...new Set([...visuals, ...made].map((file) => file.assetId)),
  ]);
  // What a sound may be swapped for is loaded beside it: the video does not wait for it.
  const placed = chosen?.placed;
  const others = useAssetUrls(
    useMemo(
      () => [
        ...new Set(placed?.flatMap((s) => s.choices.map((c) => c.assetId))),
      ],
      [placed],
    ),
  );
  const sounds = useMemo(
    () => (placed ? heardSounds(placed) : made),
    [placed, made],
  );
  const durationMs = sb?.audio.durationMs ?? 0;
  const zone = useMemo(
    () => safeZoneFor(channel.platforms),
    [channel.platforms],
  );
  const inputProps = useMemo(
    () =>
      sb && {
        storyboard: captions ? sb : withoutCaptions(sb),
        brandKit: channel.brandKit,
        avatar: channel.avatar?.look ?? null,
        presenter: channel.avatar?.presence === "always",
        audioSrc: audio.data ?? null,
        zone,
        visuals: visuals.flatMap((v) => {
          const url = urls.data?.[v.assetId];
          return url ? [{ ...v, url }] : [];
        }),
        sounds: sounds.flatMap((s) => {
          const url = urls.data?.[s.assetId] ?? others.data?.[s.assetId];
          return url ? [{ ...s, url }] : [];
        }),
      },
    [
      sb,
      captions,
      channel,
      audio.data,
      zone,
      visuals,
      sounds,
      urls.data,
      others.data,
    ],
  );

  useEffect(() => {
    if (!player) return;
    const detach = playback.attach({
      durationMs,
      now: () => (player.getCurrentFrame() * 1000) / FPS,
      play: (tap) => player.play(tap),
      pause: () => player.pause(),
      seek: (ms) => player.seekTo(frameAt(ms)),
      sound: (volume, muted) => {
        player.setVolume(volume);
        if (muted) player.mute();
        else player.unmute();
      },
      // The player takes its speed as a prop.
      rate: () => undefined,
      fullscreen: () => player.requestFullscreen(),
    });
    player.addEventListener("play", playback.started);
    player.addEventListener("pause", playback.stopped);
    player.addEventListener("ended", playback.stopped);
    return () => {
      player.removeEventListener("play", playback.started);
      player.removeEventListener("pause", playback.stopped);
      player.removeEventListener("ended", playback.stopped);
      detach();
    };
  }, [player, playback, durationMs]);

  if ("problem" in composed)
    return (
      <p role="alert" className="error stage-pad">
        {composed.problem}
      </p>
    );
  if (composed.issues.length > 0)
    return (
      <div role="alert" className="error stage-pad">
        <p>
          The storyboard does not fit this take. Regenerate the storyboard or
          the voice:
        </p>
        <ul>
          {composed.issues.map((i, n) => (
            <li key={n}>{i.message}</li>
          ))}
        </ul>
      </div>
    );
  const missing = audio.error ?? urls.error;
  if (missing)
    return (
      <div className="stage-pad">
        <Problems error={missing} />
      </div>
    );
  if (!audio.data || !urls.data || !inputProps)
    return <Skeleton shape="player" />;
  const { storyboard } = composed;
  return (
    <Monitor
      video={video}
      channel={channel}
      playback={playback}
      segments={sceneSegments(storyboard)}
      zone={zone}
      captions={{ on: captions, toggle: toggleCaptions }}
      screen={
        <Player
          ref={setPlayer}
          component={StoryboardVideo}
          inputProps={inputProps}
          durationInFrames={storyboardFrames(storyboard)}
          compositionWidth={storyboard.width}
          compositionHeight={storyboard.height}
          fps={storyboard.fps}
          playbackRate={rate}
          numberOfSharedAudioTags={AUDIO_TAGS}
          allowFullscreen
          acknowledgeRemotionLicense
          style={{ width: "100%", height: "100%" }}
        />
      }
      parts={[
        [
          "comments",
          <Comments
            video={video}
            step={step}
            playback={playback}
            storyboard={storyboard}
          />,
        ],
        ["sounds", chosen && <SoundList sounds={chosen} playback={playback} />],
        ["sounds", others.error && <Problems error={others.error} />],
        ["scenes", <Scenes playback={playback} storyboard={storyboard} />],
        [
          "sounds",
          composed.noSounds && <p className="muted">{composed.noSounds}</p>,
        ],
        [
          "scenes",
          composed.leftOut.length > 0 && (
            <p className="muted">
              The voice is faster than planned: {composed.leftOut.length} of the
              storyboard’s scenes had no time left, and the ones around them
              take their place.
            </p>
          ),
        ],
        [
          "scenes",
          <p className="muted">
            Caption style:{" "}
            {CAPTION_STYLE_LABELS[storyboard.captions.style]?.split(":")[0] ??
              storyboard.captions.style}
            . This plays in your browser; the MP4 is rendered once you approve.
          </p>,
        ],
      ]}
    />
  );
}

/** The final MP4 at its gate (FR-RD-2), with what TRD §8 measured. */
export function FinalVideo({
  video,
  step,
  channel,
  playback,
}: {
  video: VideoDetail;
  step: Step;
  channel: Channel | undefined;
  playback: Playback;
}) {
  const api = useApi();
  const final = FinalOutput.safeParse(step.output).data;
  const input = useMemo(() => FinalInput.safeParse(step.input).data, [step]);
  const storyboard = useMemo(
    () =>
      input &&
      composeStoryboard(input.plan, input.script, input.voice, resolveScene)
        .storyboard,
    [input],
  );
  const phone = usePhone();
  const media = useMedia(playback, final?.durationMs ?? 0);
  const url = useAssetUrl(final?.videoAssetId);
  const download = useQuery({
    queryKey: ["asset-url", final?.videoAssetId, "download"],
    queryFn: () =>
      api.assetUrl(final!.videoAssetId, downloadName(video.title, "final.mp4")),
    enabled: final !== undefined,
    staleTime: 5 * 60_000,
  });
  if (!final) return null;
  const problem = url.error ?? download.error;
  if (problem)
    return (
      <div className="stage-pad">
        <Problems error={problem} />
      </div>
    );
  return (
    <Monitor
      file
      video={video}
      channel={channel}
      playback={playback}
      segments={storyboard ? sceneSegments(storyboard) : []}
      zone={input?.zone ?? { top: 0, right: 0, bottom: 0, left: 0 }}
      screen={
        url.data && (
          <video
            ref={media}
            playsInline
            preload="metadata"
            // An iPhone shows a first picture only of a video that starts past 0.
            src={phone ? `${url.data}#t=0.001` : url.data}
            aria-label="Final video"
            onClick={playback.toggle}
            onError={url.renew}
          />
        )
      }
      parts={[
        [
          "comments",
          <Comments
            video={video}
            step={step}
            playback={playback}
            storyboard={storyboard}
          />,
        ],
        [
          "checks",
          isBroken(final) && (
            <BrokenFilm broken={final.broken!} playback={playback} />
          ),
        ],
        [
          "checks",
          final.checks && (
            <FilmChecks checks={final.checks} playback={playback} />
          ),
        ],
        [
          "checks",
          <section className="sub">
            <h3>The file</h3>
            <Facts
              rows={[
                ["Length", `${(final.durationMs / 1000).toFixed(1)} s`],
                ["Format", "1080×1920, 30 fps, MP4 (H.264)"],
                [
                  "Loudness",
                  `${final.integratedLufs} LUFS (target ${FINAL_SPEC.integratedLufs} ±${FINAL_SPEC.lufsTolerance})`,
                ],
                [
                  "Highest peak",
                  `${final.truePeakDb} dBTP (at most ${FINAL_SPEC.maxTruePeakDb})`,
                ],
              ]}
            />
            {download.data && (
              <a className="btn" href={download.data}>
                <Icon name="download" size={13} />
                Download the MP4
              </a>
            )}
          </section>,
        ],
        [
          "scenes",
          storyboard && <Scenes playback={playback} storyboard={storyboard} />,
        ],
      ]}
    />
  );
}
