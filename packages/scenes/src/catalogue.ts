import type { SceneBounds, SceneResolver } from "@media/schema";
import { z } from "zod";
import type { SceneDefinition } from "./scene.js";
import { avatarTalk, avatarTalk2 } from "./scenes/avatar-talk.js";
import { bigNumber } from "./scenes/big-number.js";
import { bulletList } from "./scenes/bullet-list.js";
import { codeSnippet } from "./scenes/code-snippet.js";
import { compareSplit } from "./scenes/compare-split.js";
import { ctaEnd } from "./scenes/cta-end.js";
import { iconCallout } from "./scenes/icon-callout.js";
import { kineticText } from "./scenes/kinetic-text.js";
import { logoCallout } from "./scenes/logo-callout.js";
import { terminal } from "./scenes/terminal.js";
import { titleCard } from "./scenes/title-card.js";
import { sceneRef, type SceneRef } from "./ref.js";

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

/** One catalogue entry, as an agent sees it: never the code (TRD §4.4). */
export interface CatalogueEntry {
  scene: SceneRef;
  description: string;
  minMs: number;
  maxMs: number;
  props: unknown;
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
  // Older versions stay for the videos that use them; agents get the latest.
  const latest = new Map<string, number>();
  for (const s of scenes)
    latest.set(s.key, Math.max(s.version, latest.get(s.key) ?? 0));
  return (
    scenes
      .filter((s) => s.version === latest.get(s.key))
      // A presenter on screen for the whole video (V11-02e) replaces the avatar scenes.
      .filter((s) => s.requires !== "avatar" || (avatar && !presenter))
      .map((s) => ({
        scene: refOf(s),
        description: s.description,
        minMs: s.minMs,
        maxMs: s.maxMs,
        props: z.toJSONSchema(s.propsSchema, {
          io: "input",
          unrepresentable: "any",
        }),
      }))
  );
}
