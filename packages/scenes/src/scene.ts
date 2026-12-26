import type { Side, Visual } from "@media/schema";
import type { FC } from "react";
import type { z } from "zod";

/** Words a scene writes large; with `on`, only once that cue is spoken (V12-36). */
export type Written = string | { text: string; on: string | null };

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
  /**
   * V12-36: what it shows is the thing itself, without a picture: a terminal,
   * code, a map, a screen, somebody. Never counted as a plain card (FR-SB-7).
   */
  itself?: true;
  /** V12-36: its `visual` is a small part of the frame, so a small picture stays sharp there. */
  insets?: true;
  /** It moves by itself all the time, so it needs no word to change on (FR-SB-7). */
  moves?: true;
  /** Nothing is on screen until its first cue (FR-SB-7). */
  bare?: true;
  /** What valid props can still get wrong: the picture would not say what it means to (FR-SB-7). */
  untrue?(props: z.infer<S>): string | undefined;
  /** V12-44: what the viewer would not see on these pictures: told with a correction that runs anyway, never a reason for one. */
  unclear?(props: z.infer<S>, visuals: readonly Visual[]): string | undefined;
  /**
   * V12-25: the words the scene writes large. The captions leave while they
   * would only say the same.
   */
  shows?(props: z.infer<S>): Written[];
  /**
   * V12-26: whether the captions are over the other side of the look at `t`
   * seconds, for a scene that holds both. `when` gives a cue's moment.
   */
  captionsOnOther?(
    props: z.infer<S>,
    t: number,
    when: (cue: string | null, fallback: number) => number,
    side: Side,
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
