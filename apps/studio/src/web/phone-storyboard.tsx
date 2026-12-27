import {
  isDrawing,
  shownBy,
  StoryboardInput,
  timecode,
  type PlannedScene,
  type StoryboardPlan,
  type Visual,
  wordsDuring,
} from "@media/schema";
import { Suspense } from "react";
import { useAssetUrl } from "./assets.js";
import { Icon } from "./icons.js";
import { lazyPart } from "./update.js";

// The storyboard on a phone (PRD FR-UI-12): a card per scene. A tap opens it:
// its pictures get large, and the words spoken during it are there to read.
// How it looks: phone/pack-storyboard.css.

// With Remotion and the scenes, in the chunk the preview uses.
const DrawingStill = lazyPart(() =>
  import("./scene-catalogue.js").then((m) => m.DrawingStill),
);

/** What is known of a scene besides its plan. */
export interface SceneCard {
  startMs: number;
  /** Its kind, as `Big words`. */
  label: string;
  /** What it shows in words. */
  text: string;
  /** The part of the script it belongs to. */
  section: string;
}

/** One picture of a scene; a clip, at the moment it starts from. */
function Shown({ visual, startMs }: { visual: Visual; startMs: number }) {
  const { data, error, renew } = useAssetUrl(visual.assetId);
  if (error)
    return (
      <span className="scene-gone">This file is not stored any more.</span>
    );
  if (!data) return null;
  return visual.kind === "video" ? (
    <video
      // An iPhone shows a first picture only of a video that starts past 0.
      src={`${data}#t=${Math.max(startMs / 1_000, 0.001)}`}
      aria-label={visual.shows}
      muted
      playsInline
      preload="metadata"
      onError={renew}
    />
  ) : (
    <img
      className={visual.kind === "logo" ? "logo" : undefined}
      src={data}
      alt={visual.shows}
      loading="lazy"
      onError={renew}
    />
  );
}

function Card({
  scene,
  card,
  at,
  plan,
  input,
}: {
  scene: PlannedScene;
  card: SceneCard;
  at: number;
  plan: StoryboardPlan;
  input: StoryboardInput | undefined;
}) {
  const props = scene.props as { drawing?: unknown; startMs?: unknown } | null;
  const drawn = isDrawing(scene.scene) && Boolean(props?.drawing);
  // What stands in for a drawing that failed is not on screen.
  const ids = new Set(isDrawing(scene.scene) ? [] : shownBy(scene.props));
  const pictures = (input?.visuals ?? []).filter((v) => ids.has(v.assetId));
  const said = input ? wordsDuring(plan, input.script, at).join(" ") : "";
  return (
    <li>
      <details>
        <summary>
          <span className="scene-shows">
            {drawn ? (
              <Suspense fallback={null}>
                <DrawingStill
                  scene={scene}
                  look={plan.look}
                  brandKit={input?.brandKit}
                />
              </Suspense>
            ) : (
              pictures.map((v) => (
                <Shown
                  key={v.assetId}
                  visual={v}
                  startMs={
                    typeof props?.startMs === "number" ? props.startMs : 0
                  }
                />
              ))
            )}
            <span className="mono scene-number">{at + 1}</span>
          </span>
          <span className="scene-what">
            <b>{card.label}</b>
            <span>{card.text || "No text on screen"}</span>
          </span>
          <span className="mono scene-time">
            {timecode(card.startMs)}
            <small>{(scene.durationMs / 1_000).toFixed(1)} s</small>
          </span>
          <Icon name="chevron" size={16} />
        </summary>
        <div className="scene-said">
          <h4>Said during it: {card.section}</h4>
          {said && <p>{said}</p>}
          {scene.presenter && (
            <p className="muted">
              Presenter: {scene.presenter.pose}, {scene.presenter.expression}
            </p>
          )}
        </div>
      </details>
    </li>
  );
}

export function PhoneScenes({
  plan,
  input,
  cards,
}: {
  plan: StoryboardPlan;
  input: unknown;
  /** One per scene, in the plan's order. */
  cards: readonly SceneCard[];
}) {
  const known = StoryboardInput.safeParse(input).data;
  const totalMs = plan.scenes.reduce((sum, s) => sum + s.durationMs, 0);
  return (
    <>
      <h3>
        Scenes{" "}
        <span className="muted">
          {plan.scenes.length}, about {(totalMs / 1_000).toFixed(1)} s; the
          voice sets the exact times
        </span>
      </h3>
      <div className="scene-line" aria-hidden="true">
        {plan.scenes.map((s) => (
          <i key={s.id} style={{ flexGrow: s.durationMs }} />
        ))}
      </div>
      <ol className="scene-cards">
        {plan.scenes.map((s, i) => (
          <Card
            key={s.id}
            scene={s}
            card={cards[i]!}
            at={i}
            plan={plan}
            input={known}
          />
        ))}
      </ol>
    </>
  );
}
