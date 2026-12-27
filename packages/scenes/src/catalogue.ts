import type { SceneBounds, SceneResolver } from "@media/schema";
import type { SceneDefinition } from "./scene.js";
import { avatarTalk, avatarTalk2 } from "./scenes/avatar-talk.js";
import {
  bigNumber2,
  bigNumber3,
  bigNumber4,
  bigNumber5,
} from "./scenes/big-number-2.js";
import { bigNumber } from "./scenes/big-number.js";
import { bigWords, bigWords2, bigWords3 } from "./scenes/big-words.js";
import { bulletList } from "./scenes/bullet-list.js";
import { clip, clip2 } from "./scenes/clip.js";
import { codeSnippet, codeSnippet2 } from "./scenes/code-snippet.js";
import { compareSplit } from "./scenes/compare-split.js";
import { ctaEnd } from "./scenes/cta-end.js";
import { date, date2, date3 } from "./scenes/date.js";
import { iconCallout } from "./scenes/icon-callout.js";
import { kineticText } from "./scenes/kinetic-text.js";
import { logoCallout, logoCallout2 } from "./scenes/logo-callout.js";
import { page, page2, page3 } from "./scenes/page.js";
import { photoCards, photoCards2 } from "./scenes/photo-cards.js";
import { photo, photo2, photo3 } from "./scenes/photo.js";
import { silence, silence2 } from "./scenes/silence.js";
import { terminal, terminal2 } from "./scenes/terminal.js";
import { titleCard } from "./scenes/title-card.js";
import { appScreen, appScreen2 } from "./scenes/app-screen.js";
import { beforeAfter, beforeAfter2 } from "./scenes/before-after.js";
import { drawing, drawing2 } from "./scenes/drawing.js";
import { chain, chain2, chain3 } from "./scenes/chain.js";
import { conversation, conversation2 } from "./scenes/conversation.js";
import { crowd, crowd2, crowd3 } from "./scenes/crowd.js";
import { ending, ending2, ending3 } from "./scenes/ending.js";
import { grid, grid2 } from "./scenes/grid.js";
import { journey, journey2, journey3 } from "./scenes/journey.js";
import { labels, labels2, labels3, labels4 } from "./scenes/labels.js";
import { map, map2 } from "./scenes/map.js";
import { presenter, presenter2, presenter3 } from "./scenes/presenter.js";
import { quote, quote2, quote3 } from "./scenes/quote.js";
import {
  sizeComparison,
  sizeComparison2,
  sizeComparison3,
  sizeComparison4,
} from "./scenes/size-comparison.js";
import { steps, steps2, steps3 } from "./scenes/steps.js";
import { timeline, timeline2 } from "./scenes/timeline.js";
import { versus, versus2, versus3 } from "./scenes/versus.js";
import { sceneRef, type SceneRef } from "./ref.js";
import { signatureOf, withNulls } from "./signature.js";

/**
 * The global scene library (PRD FR-LIB-4): code, versioned `key@version`.
 * A new version is a new entry; old versions stay so old videos still render.
 */
export const SCENES: readonly SceneDefinition[] = [
  titleCard,
  kineticText,
  bigNumber,
  bulletList,
  codeSnippet,
  compareSplit,
  iconCallout,
  ctaEnd,
  avatarTalk,
  terminal,
  logoCallout,
  avatarTalk2,
  photo,
  clip,
  page,
  photoCards,
  bigNumber2,
  bigWords,
  date,
  silence,
  sizeComparison,
  crowd,
  timeline,
  journey,
  map,
  chain,
  grid,
  beforeAfter,
  drawing,
  versus,
  steps,
  labels,
  conversation,
  appScreen,
  quote,
  presenter,
  ending,
  photo2,
  page2,
  labels2,
  journey2,
  chain2,
  steps2,
  sizeComparison2,
  bigNumber3,
  bigWords2,
  date2,
  quote2,
  ending2,
  presenter2,
  versus2,
  bigNumber4,
  crowd2,
  sizeComparison3,
  labels3,
  // V12-98: every scene a new video can use, with its words clear.
  appScreen2,
  beforeAfter2,
  bigNumber5,
  bigWords3,
  chain3,
  clip2,
  codeSnippet2,
  conversation2,
  crowd3,
  date3,
  drawing2,
  ending3,
  grid2,
  journey3,
  labels4,
  logoCallout2,
  map2,
  page3,
  photoCards2,
  photo3,
  presenter3,
  quote3,
  silence2,
  sizeComparison4,
  steps3,
  terminal2,
  timeline2,
  versus3,
] as SceneDefinition[];

export const refOf = (s: SceneDefinition): SceneRef =>
  sceneRef(s.key, s.version);

const BY_REF = new Map<string, SceneDefinition>(
  SCENES.map((s) => [refOf(s), s]),
);

export function sceneByRef(ref: string): SceneDefinition | undefined {
  return BY_REF.get(ref);
}

/** For storyboard validation (TRD §4.3): bounds and props schema of a scene. */
export const resolveScene: SceneResolver = (ref): SceneBounds | undefined =>
  sceneByRef(ref);

/**
 * The latest version of each scene a new video can use. Older versions and
 * retired scenes stay for the videos that use them.
 */
export function currentScenes(
  scenes: readonly SceneDefinition[] = SCENES,
): SceneDefinition[] {
  return scenes.filter(
    (s) =>
      !s.retired &&
      !scenes.some((o) => o.key === s.key && o.version > s.version),
  );
}

/** What an agent fills in for a scene. */
const asked = (s: SceneDefinition) => s.agentProps ?? s.propsSchema;

/** One catalogue entry, as an agent sees it: never the code (TRD §4.4). */
export interface CatalogueEntry {
  scene: SceneRef;
  description: string;
  minMs: number;
  maxMs: number;
  /** It needs no word to change on (FR-SB-7). */
  moves: boolean;
  /** Its props in short, see `signatureOf`. */
  props: string;
}

/**
 * The scenes an agent may use: the latest version of each. Avatar scenes
 * only when the channel has an avatar (FR-AV-2): without one they are left out.
 */
export function catalogueForAgent(
  scenes: readonly SceneDefinition[] = SCENES,
  {
    avatar = false,
    presenter = false,
  }: { avatar?: boolean; presenter?: boolean } = {},
): CatalogueEntry[] {
  return (
    currentScenes(scenes)
      // A presenter on screen for the whole video (V11-02e) replaces the avatar scenes.
      .filter((s) => s.requires !== "avatar" || (avatar && !presenter))
      .map((s) => ({
        scene: refOf(s),
        description: s.description,
        minMs: s.minMs,
        maxMs: s.maxMs,
        moves: s.moves ?? false,
        props: signatureOf(asked(s)),
      }))
  );
}

/** An agent's props for a scene with `null` for all it left out, also in the scene a drawing falls back on. */
export function completeProps(ref: string, props: unknown): unknown {
  const scene = sceneByRef(ref);
  if (!scene) return props;
  const full = withNulls(asked(scene), props);
  const { instead } = (full ?? {}) as { instead?: unknown };
  if (typeof instead !== "object" || instead === null) return full;
  const other = instead as { scene?: unknown; props?: unknown };
  return {
    ...(full as object),
    instead: {
      ...other,
      props: completeProps(String(other.scene), other.props),
    },
  };
}
