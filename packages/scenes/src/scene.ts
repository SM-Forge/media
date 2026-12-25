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
  /** Not offered to agents yet, nor shown in the Library: it can only be named by hand. */
  draft?: true;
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
