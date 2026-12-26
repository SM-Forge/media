import type {
  AgentChoices,
  ClaimedJob,
  CompleteRequest,
  FailCause,
  JobKind,
  JobProgress,
} from "@media/schema";
import type { WorkerRuntime } from "./config.js";
import type { StudioClient } from "./studio-client.js";

export interface JobContext {
  /** The job's private temporary folder (mode 0700), deleted when the job ends. */
  workdir: string;
  runtime: WorkerRuntime;
  /** Aborted when the Studio refuses a heartbeat: the job was taken back, or the owner cancelled it. */
  signal: AbortSignal;
  /** Says what the job is doing now (FR-PL-10). A percentage only where it is measured. */
  report: (progress: JobProgress) => void;
  /** The model and the effort of each kind of work, from the Studio; without them, the recommended ones. */
  agents?: AgentChoices | undefined;
  studio: StudioClient;
}

/** The same job, whose every progress is one phase: what matters to the owner is not which tool is at work. */
export const inPhase = (
  ctx: JobContext,
  phase: JobProgress["phase"],
): JobContext => ({
  ...ctx,
  report: (progress) => ctx.report({ ...progress, phase }),
});

export type JobHandler = (
  job: ClaimedJob,
  ctx: JobContext,
) => Promise<CompleteRequest>;
export type HandlerRegistry = Partial<Record<JobKind, JobHandler>>;

/** A failure the handler can name precisely (TRD §4.2 fail reasons). */
export class JobFailure extends Error {
  constructor(
    readonly reason: "usage_limit" | "invalid_output" | "timeout" | "error",
    message: string,
    readonly retryAt?: string,
  ) {
    super(message);
    this.name = "JobFailure";
  }
}

/** A failure that trying again cannot fix (TRD §6): the Studio does not queue the job again. */
export class LastingFailure extends JobFailure {
  constructor(
    readonly lasting: FailCause,
    message: string,
  ) {
    super("error", message);
    this.name = "LastingFailure";
  }
}

type Parsed<T> =
  | { success: true; data: T }
  | { success: false; error: { issues: { message: string }[] } };

/** The job's input, or a failure that says what is wrong with it. */
export function validInput<T>(parsed: Parsed<T>, name: string): T {
  if (!parsed.success)
    throw new LastingFailure(
      "bad_input",
      `invalid ${name} input: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
    );
  return parsed.data;
}

/**
 * Smoke-test handlers: fixed, schema-valid outputs with no agent, no model
 * and no upload. They prove the claim → heartbeat → complete path on a
 * runtime (V1-09) and are never used in production.
 */
export const noopHandlers: HandlerRegistry = {
  research: async () => ({
    output: {
      topic: "smoke test",
      angle: "a fixed output from the no-op worker",
      facts: [
        { claim: "This output is fixed.", source: "https://example.org/noop" },
      ],
      avoid: [],
    },
    assetIds: [],
  }),
  script: async () => ({
    output: {
      hooks: [
        { text: "No-op hook one.", why: "smoke test" },
        { text: "No-op hook two.", why: "smoke test" },
      ],
      chosenHook: 0,
      rationale: "Fixed output from the no-op worker.",
      sections: [{ kind: "hook", text: "No-op hook one." }],
    },
    assetIds: [],
  }),
};
