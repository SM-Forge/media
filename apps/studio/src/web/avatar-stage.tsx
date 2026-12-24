import {
  Avatar,
  AvatarProvider,
  BrandProvider,
  cuesFromWords,
  DEFAULT_BRAND_KIT,
} from "@media/scenes";
import type { AvatarLook, PresenterBeat } from "@media/schema";
import { Player, Thumbnail, type PlayerRef } from "@remotion/player";
import { memo, useMemo, type Ref } from "react";
import { AbsoluteFill, useCurrentFrame } from "remotion";
import type { Act } from "./avatar-draft.js";
import { FPS } from "./playback.js";

// The presenter of the avatar designer (PRD FR-AV-3), drawn by the code that
// draws it in the videos. Remotion makes this heavy: it has its own chunk.

/** Long enough that nobody sees it start again. */
const SECONDS = 600;
/** Past the first blink and the first move, for a stage that does not play. */
const SETTLED = 1.5 * FPS;
const HEIGHT = 560;
/** One presenter with its arms out; two stand a little closer. */
const WIDTH = 640;
const widthOf = (presenters: number) =>
  presenters === 1 ? WIDTH : presenters * 500;

const SENTENCE_MS = 5_000;
const LINE =
  "Every video on this channel shows the same person, so people know it is you".split(
    " ",
  );
/** The mouth of someone who keeps saying the same sentence. */
const TALKING = cuesFromWords(
  Array.from({ length: (SECONDS * 1_000) / SENTENCE_MS }, (_, turn) =>
    LINE.map((text, i) => {
      const startMs = turn * SENTENCE_MS + i * 290;
      return { text, startMs, endMs: startMs + 250 };
    }),
  ).flat(),
);

type StageProps = {
  looks: readonly AvatarLook[];
  beats: readonly PresenterBeat[];
  talking: boolean;
};
function Stage({ looks, beats, talking }: StageProps) {
  const ms = (useCurrentFrame() * 1_000) / FPS;
  const last = beats.at(-1)!;
  // The stage started again: the last pose is an old one.
  const now = ms < last.startMs ? [{ ...last, startMs: 0 }] : beats;
  return (
    <BrandProvider kit={DEFAULT_BRAND_KIT}>
      <AbsoluteFill style={{ flexDirection: "row" }}>
        {looks.map((look, i) => (
          <div
            key={i}
            style={{
              display: "flex",
              flex: 1,
              alignItems: look.framing === "bust" ? "flex-end" : "center",
              justifyContent: "center",
            }}
          >
            <AvatarProvider
              look={look}
              cues={talking ? TALKING : []}
              beats={now}
            >
              <Avatar height={look.framing === "bust" ? 500 : 460} />
            </AvatarProvider>
          </div>
        ))}
      </AbsoluteFill>
    </BrandProvider>
  );
}

/** The presenter moving; two looks side by side do the same on one clock. */
export function LiveAvatar({
  looks,
  beats,
  talking,
  autoPlay,
  ref,
}: StageProps & { autoPlay: boolean; ref: Ref<PlayerRef> }) {
  const inputProps = useMemo(
    () => ({ looks, beats, talking }),
    [looks, beats, talking],
  );
  return (
    <Player
      ref={ref}
      component={Stage}
      inputProps={inputProps}
      durationInFrames={SECONDS * FPS}
      initialFrame={SETTLED}
      compositionWidth={widthOf(looks.length)}
      compositionHeight={HEIGHT}
      fps={FPS}
      autoPlay={autoPlay}
      loop
      initiallyMuted
      numberOfSharedAudioTags={0}
      acknowledgeRemotionLicense
      // On the floor of the screen, however wide it is.
      style={{
        position: "absolute",
        bottom: 0,
        width: "100%",
        maxHeight: "100%",
        aspectRatio: `${widthOf(looks.length)} / ${HEIGHT}`,
      }}
    />
  );
}

/** The presenter standing still: in the lists and on the buttons. */
export const StillAvatar = memo(function StillAvatar({
  look,
  pose = "idle",
  expression = "neutral",
}: { look: AvatarLook } & Partial<Act>) {
  const head = look.framing === "head";
  const inputProps = useMemo(
    () => ({
      looks: [look],
      beats: [{ startMs: 0, pose, expression }],
      talking: false,
    }),
    [look, pose, expression],
  );
  return (
    <Thumbnail
      component={Stage}
      inputProps={inputProps}
      frameToDisplay={SETTLED}
      durationInFrames={SETTLED + 1}
      compositionWidth={head ? 500 : WIDTH}
      compositionHeight={head ? 500 : HEIGHT}
      fps={FPS}
      style={{ width: "100%" }}
    />
  );
});
