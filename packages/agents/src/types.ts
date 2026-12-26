import type { AgentChoice, AgentId } from "@media/schema";
import type { z } from "zod";
import type { AgentActivity } from "./activity.js";

// TRD §4.1.
export interface AgentTask<T> {
  /** e.g. "script", "storyboard". */
  kind: string;
  prompt: string;
  /** Isolated temporary workdir of the job. */
  cwd: string;
  /** e.g. the app repo for promos (FR-TP-3); the agent may read them, never write. */
  readOnlyPaths?: string[];
  /** Absolute paths of images the agent looks at (e.g. contact sheets of reference frames, FR-CH-3). */
  images?: string[];
  /**
   * Live web access: fetch and search, nothing else (TRD §10.2, AR-2). Only
   * research asks for it; every other job runs offline.
   */
  web?: boolean;
  /** The output MUST validate or the run fails. */
  outputSchema: z.ZodType<T>;
  timeoutMs: number;
  /** For each agent, the model it runs and how hard it thinks (FR-PL-11). Without one, its CLI decides. */
  choices?: Partial<Record<AgentId, AgentChoice>> | undefined;
  /** Aborted: the CLI is killed (the owner cancelled the job, FR-PL-10). */
  signal?: AbortSignal | undefined;
  /**
   * Told which agent starts, so the Studio can show who is at work, and which
   * one it takes over from when that one reached its usage limit.
   */
  onAgent?: ((agent: AgentId, after?: AgentId) => void) | undefined;
  /** Told what the agent does, as far as its CLI says it. */
  onActivity?: ((activity: AgentActivity) => void) | undefined;
}

/** What a run took from the subscription's limits, as its CLI counts it. */
export interface AgentUsage {
  /** Tokens read, without those the CLI had cached. */
  input: number;
  cached: number;
  output: number;
}

export type AgentResult<T> =
  | {
      ok: true;
      output: T;
      agent: AgentId;
      durationMs: number;
      usage?: AgentUsage;
    }
  | { ok: false; reason: "usage_limit"; agent: AgentId; resetsAt?: string }
  | {
      ok: false;
      reason: "invalid_output" | "timeout" | "error";
      agent: AgentId;
      detail: string;
    };

export interface AgentRunner {
  id: AgentId;
  run<T>(task: AgentTask<T>): Promise<AgentResult<T>>;
}
