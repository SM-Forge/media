import {
  isDrawing,
  wordsDuring,
  type Drawing,
  type PictureBox,
  type ScriptOutput,
  type StoryboardPlan,
  type ThumbnailPicture,
} from "@media/schema";
import type { CSSProperties, FC, ReactNode } from "react";
import { AbsoluteFill, Freeze, Img, OffthreadVideo } from "remotion";
import { SceneStart } from "../avatar/avatar.js";
import { sceneByRef } from "../catalogue.js";
import { DrawingGroundView, DrawingView } from "../drawing-player.js";
import { Ground } from "../finish.js";
import { guessedWords } from "../guessed-words.js";
import { SceneTimeProvider } from "../time.js";
import type { SceneVisual } from "../visuals.js";
import type { ThumbnailSettings } from "./layouts.js";

// A picture of a thumbnail: one of the research, a drawing of the plan, or a
// frame of one of its scenes; and the part of it that is shown.

const FPS = 30;
/** A drawing has all its parts by then, and nothing has left yet. */
const DRAWN_BY = 0.85;
/** A clip's first frames are often black. */
const CLIP_AT = 0.4;

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface Sources {
  plan: StoryboardPlan;
  visuals: readonly SceneVisual[];
  script?: ScriptOutput | undefined;
}

interface Source {
  width: number;
  height: number;
  /** Pixels, that get coarse when enlarged; a drawing does not. */
  photo: boolean;
}

export const drawingOf = (
  plan: StoryboardPlan,
  id: string,
): Drawing | undefined => {
  const scene = plan.scenes.find((s) => s.id === id);
  return scene && isDrawing(scene.scene)
    ? ((scene.props as { drawing?: Drawing | null }).drawing ?? undefined)
    : undefined;
};

/** The size of what a picture is taken from; undefined when it is not there. */
export function sourceOf(
  { from }: ThumbnailPicture,
  plan: StoryboardPlan,
  visuals: readonly Pick<SceneVisual, "assetId" | "width" | "height">[],
): Source | undefined {
  if (from.type === "visual") {
    const v = visuals.find((x) => x.assetId === from.visual);
    return v && { width: v.width, height: v.height, photo: true };
  }
  const there =
    from.type === "drawing"
      ? drawingOf(plan, from.scene)
      : plan.scenes.find((s) => s.id === from.scene);
  return there && { width: 1080, height: 1920, photo: false };
}

/**
 * Where the whole source goes, so that its crop is as large as `area` allows
 * and in the middle of it, and the picture still covers all of `box`.
 */
export function placed(
  crop: PictureBox,
  source: Pick<Source, "width" | "height">,
  box: Pick<Box, "width" | "height">,
  area: Box = { x: 0, y: 0, width: box.width, height: box.height },
  tight = false,
): { left: number; top: number; scale: number } {
  // Tight, the crop is all there is: it covers the box by itself.
  const kept = tight ? crop : { x: 0, y: 0, width: 1, height: 1 };
  const cover = Math.max(
    box.width / (kept.width * source.width),
    box.height / (kept.height * source.height),
  );
  const scale = Math.max(
    cover,
    Math.min(
      area.width / (crop.width * source.width),
      area.height / (crop.height * source.height),
    ),
  );
  /** Around the middle of the area, as far as the picture still covers the box. */
  const at = (
    middle: number,
    from: number,
    part: number,
    whole: number,
    room: number,
    first: number,
    last: number,
  ): number =>
    Math.min(
      -first * whole,
      Math.max(room - last * whole, middle - (from + part / 2) * whole),
    );
  return {
    scale,
    left: at(
      area.x + area.width / 2,
      crop.x,
      crop.width,
      source.width * scale,
      box.width,
      kept.x,
      kept.x + kept.width,
    ),
    top: at(
      area.y + area.height / 2,
      crop.y,
      crop.height,
      source.height * scale,
      box.height,
      kept.y,
      kept.y + kept.height,
    ),
  };
}

/** A scene of the plan at one moment, with the words it waits for about where they are spoken. */
function Moment({
  sources: { plan, script },
  scene: id,
  at,
  children,
}: {
  sources: Sources;
  scene: string;
  at: number;
  children: ReactNode;
}) {
  const i = plan.scenes.findIndex((s) => s.id === id);
  const { durationMs } = plan.scenes[i]!;
  const words =
    script && script.sections[plan.scenes[i]!.section]
      ? guessedWords(wordsDuring(plan, script, i), durationMs)
      : [];
  const last = Math.floor((durationMs / 1000) * FPS) - 1;
  return (
    <SceneTimeProvider id={id} startMs={0} endMs={durationMs} words={words}>
      <Freeze frame={Math.max(0, Math.min(last, Math.round(at * last)))}>
        <SceneStart ms={0}>{children}</SceneStart>
      </Freeze>
    </SceneTimeProvider>
  );
}

function Content({
  picture: { from },
  sources,
  moment,
}: {
  picture: ThumbnailPicture;
  sources: Sources;
  moment: number | undefined;
}) {
  if (from.type === "visual") {
    const v = sources.visuals.find((x) => x.assetId === from.visual)!;
    const fill: CSSProperties = {
      display: "block",
      width: "100%",
      height: "100%",
      maxWidth: "none",
    };
    if (v.kind !== "video") return <Img src={v.url} style={fill} />;
    const frames = ((v.durationMs ?? 1000) / 1000) * FPS;
    return (
      <OffthreadVideo
        muted
        src={v.url}
        trimBefore={Math.min(
          Math.max(0, Math.floor(frames) - 2),
          Math.floor(frames * (moment ?? CLIP_AT)),
        )}
        style={fill}
      />
    );
  }
  if (from.type === "drawing") {
    const drawing = drawingOf(sources.plan, from.scene)!;
    return (
      <Moment sources={sources} scene={from.scene} at={moment ?? DRAWN_BY}>
        {drawing.ground === "look" ? (
          <Ground />
        ) : (
          <DrawingGroundView ground={drawing.ground} />
        )}
        <DrawingView drawing={drawing} />
      </Moment>
    );
  }
  const scene = sources.plan.scenes.find((s) => s.id === from.scene)!;
  const Scene = sceneByRef(scene.scene)?.component as FC<object> | undefined;
  return (
    <Moment sources={sources} scene={from.scene} at={from.at}>
      {Scene && <Scene {...(scene.props as object)} />}
    </Moment>
  );
}

/** A picture in its box, its crop in `area`; the bare ground where there is none. */
export function Picture({
  picture,
  sources,
  box,
  area,
  settings = {},
  filter,
  style,
}: {
  picture: ThumbnailPicture | undefined;
  sources: Sources;
  box: Box;
  /** In the px of the box. */
  area?: Box;
  settings?: ThumbnailSettings;
  filter?: string | undefined;
  style?: CSSProperties;
}) {
  const source = picture && sourceOf(picture, sources.plan, sources.visuals);
  if (!picture || !source) return null;
  const { left, top, scale } = placed(
    picture.crop,
    source,
    box,
    area,
    settings.tight,
  );
  return (
    <div
      style={{
        position: "absolute",
        left: box.x,
        top: box.y,
        width: box.width,
        height: box.height,
        overflow: "hidden",
        ...style,
      }}
    >
      <div
        style={{
          position: "absolute",
          left,
          top,
          width: source.width,
          height: source.height,
          transform: `scale(${scale})`,
          transformOrigin: "0 0",
          filter,
        }}
      >
        <AbsoluteFill>
          <Content
            picture={picture}
            sources={sources}
            moment={settings.moment}
          />
        </AbsoluteFill>
      </div>
    </div>
  );
}
