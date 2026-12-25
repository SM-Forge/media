import type { FC } from "react";
import type { z } from "zod";

/** The scene contract (TRD §4.4). */
export interface SceneDefinition<S extends z.ZodType = z.ZodType> {
  key: string;
  version: number;
  propsSchema: S;
  /** What an agent fills in, when the worker adds the rest (V12-27). */
  agentProps?: z.ZodType;
  component: FC<z.infer<S>>;
  /** Shortest and longest time on screen, in ms. */
  minMs: number;
  maxMs: number;
  /** For the agent's catalogue: what the scene shows and when to use it. */
  description: string;
  /** Only for channels that have it: `avatar` scenes need the channel's avatar (FR-AV-2). */
  requires?: "avatar";
  /**
   * V12-28: no new video uses it, because a newer scene does its work better.
   * It stays for the videos that have it (ADR-M3).
   */
  retired?: true;
  /** It shows real things: a photo, a clip, a page. They come first, in every video (FR-SB-7). */
  real?: true;
  /** It moves by itself all the time, so it needs no word to change on (FR-SB-7). */
  moves?: true;
  /** Nothing is on screen until its first cue (FR-SB-7). */
  bare?: true;
  /** What valid props can still get wrong: the picture would not say what it means to (FR-SB-7). */
  untrue?(props: z.infer<S>): string | undefined;
  /**
   * V12-25: the words the scene writes large. The captions leave while they
   * would only say the same.
   */
  shows?(props: z.infer<S>): string[];
  /**
   * V12-26: whether the captions are over the other side of the look at `t`
   * seconds, for a scene that holds both. `when` gives a cue's moment.
   */
  captionsOnOther?(
    props: z.infer<S>,
    t: number,
    when: (cue: string | null, fallback: number) => number,
  ): boolean;
  /** Valid props used by previews, contract and snapshot tests (TS-2, TS-3). */
  defaultProps: z.infer<S>;
}

/** Keeps the component's props tied to the schema. */
export function defineScene<S extends z.ZodType>(
  scene: SceneDefinition<S>,
): SceneDefinition<S> {
  return scene;
}
