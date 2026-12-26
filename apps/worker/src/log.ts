import { AsyncLocalStorage } from "node:async_hooks";

// JSON logs on stdout (NFR-5). Never log tokens, prompts, presigned URLs or voice data.
export type Log = (
  level: "info" | "warn" | "error",
  msg: string,
  fields?: Record<string, unknown>,
) => void;

const LEVELS = { info: 30, warn: 40, error: 50 } as const;

/** The job whose handler is at work: jobs run side by side, and each line says which one it is about. */
const current = new AsyncLocalStorage<{ jobId: string }>();
export const inJob = <T>(jobId: string, work: () => T): T =>
  current.run({ jobId }, work);

export const jsonLog: Log = (level, msg, fields = {}) => {
  process.stdout.write(
    `${JSON.stringify({ level: LEVELS[level], time: Date.now(), msg, ...current.getStore(), ...fields })}\n`,
  );
};

export const silentLog: Log = () => {};
